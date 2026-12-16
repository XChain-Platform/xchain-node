/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 * XChain Node - CLI
 * `reset hub-checkpoints`: rebuild checkpoint (and, on request, capability)
 * lineage on every rail hub, its federation peers and their indexer mirrors
 ********************************************************************/
const { execFile, spawn } = require('child_process')
const { promisify } = require('util')
const readline = require('readline')
const fs = require('fs')
const path = require('path')
const config = require('../config')
const dockerService = require('../services/docker_service')
const { stopModuleContainer } = require('../services/stop_budget_service')
const { statusChanged } = require('../services/status_service')
const {
    askMariadbRootPassword,
    getExternalDbConfig,
    executeNativeMariaDbCommand
} = require('../services/database_service')
const { dockerMariadbArgs, mariadbEnv } = require('../utils/docker_mariadb')
const { tableExistsForNamesSql } = require('../db/information_schema')
const {
    VALIDATOR_STATE_TABLES,
    datedStamp,
    prepareHubStateStorage,
    prepareValidatorStateReset,
    finishValidatorStateReset,
    printValidatorStateSummary
} = require('./reset_hub_validator_state')

const HUB_CHECKPOINT_TABLES = Object.freeze([
    'state_checkpoints', 'snapshot_checkpoints', 'anchor_published_checkpoints'
])
const MIRROR_CHECKPOINT_TABLE = 'state_checkpoints'
// --with-capabilities: an indexer holds each mirrored capability row until a hub
// checkpoint proves it, so rows no checkpoint can prove wedge it for good.
const CAPABILITY_TABLE = 'capability_snapshots'
const execFileAsync = promisify(execFile)
const hubCheckpointDefaults = {
    execFileAsync,
    spawn,
    fs,
    path,
    now: () => new Date(),
    backupDir: path.join(config.dataDir, 'backups', 'hub-checkpoints'),
    readline,
    stopContainer: dockerService.stopContainer,
    startContainer: dockerService.startContainer,
    getContainerStopSettings: dockerService.getContainerStopSettings,
    stopModuleContainer,
    statusChanged,
    // The same resolver every other CLI database step uses (config, container, stored
    // credentials); a rail database container need not carry MYSQL_ROOT_PASSWORD.
    rootPassword: () => askMariadbRootPassword(),
    getExternalDbConfig,
    executeNativeMariaDbCommand,
    mariadbDumpPath: '/usr/bin/mariadb-dump',
    EXTERNAL_DB: config.EXTERNAL_DB,
    NODE_PREFIX: config.NODE_PREFIX,
    HUB_MODULE_NAME: config.HUB_MODULE_NAME,
    INDEXER_MODULE_NAME: config.XChainService.XCHAIN_INDEXER
}

function commandOutput(result) {
    return String(result && typeof result === 'object' && 'stdout' in result ? result.stdout || '' : result || '')
}
function dockerName(container) {
    return String(container.Names || container.Name || '').replace(/^\//, '')
}
const DOWN_STATES = new Set(['created', 'dead', 'exited'])
function live(container) {
    return !DOWN_STATES.has(String(container.State || '').toLowerCase())
}
function safeDatabaseName(value, label) {
    const name = String(value || '')
    if (!/^[A-Za-z0-9_$]+$/.test(name)) throw new Error(`${label} is not a safe database identifier`)
    return name
}
function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
function parseContainerList(result) {
    return commandOutput(result).split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line))
}
function parseMirrorChains(value) {
    if (value === undefined || value === null) return null
    const pairs = String(value).split(',').map(item => item.trim()).filter(Boolean)
    if (!pairs.length || pairs.some(pair => !/^(?:bitcoin|litecoin|dogecoin):(?:mainnet|testnet|regtest)$/.test(pair))) {
        throw new Error('reset hub-checkpoints: --mirror-chains must be comma-separated chain:network pairs')
    }
    return new Set(pairs)
}

function railStacks(containers, deps, mirrorChains) {
    const suffix = '-' + deps.HUB_MODULE_NAME
    // Default-deny: only the caller's own <NODE_PREFIX>-xchain-hub is a target. Other stacks on a
    // shared host (other prefixes) keep their hubs, indexers, explorers and tables untouched.
    const ownHub = deps.NODE_PREFIX + suffix
    const stacks = containers.filter(container => dockerName(container) === ownHub).map((hub) => {
        const prefix = deps.NODE_PREFIX
        const database = containers.find(container => dockerName(container) === prefix + '-database')
        if (!database && !deps.EXTERNAL_DB) {
            throw new Error(`reset hub-checkpoints: no database container found for ${dockerName(hub)}`)
        }
        const escaped = escapeRegExp(prefix)
        const indexer = new RegExp('^' + escaped
            + '-(bitcoin|litecoin|dogecoin)-(mainnet|testnet|regtest)-xchain-indexer$')
        const indexers = containers.filter((container) => {
            const match = dockerName(container).match(indexer)
            return match && (!mirrorChains || mirrorChains.has(`${match[1]}:${match[2]}`))
        })
        const explorer = containers.find(container => dockerName(container) === prefix + '-xchain-explorer')
        const mirrors = indexers.concat(explorer && (!mirrorChains || indexers.length) ? [explorer] : [])
        // Federation peers (<prefix>-xchain-hub-b, -c) move with the hub: one reset hub of a
        // quorum is a new fault. The one-letter suffix skips dated drill snapshots.
        const peer = new RegExp('^' + escaped + escapeRegExp(suffix) + '-[a-z]$')
        const peers = containers.filter(container => peer.test(dockerName(container)))
        return { hub, peers, database, mirrors }
    })
    if (!stacks.length) throw new Error(`reset hub-checkpoints: no rail hub container named ${ownHub} was found`)
    return stacks
}
async function containerEnvironment(container, deps) {
    const id = container.ID || dockerName(container)
    const result = await deps.execFileAsync('docker', [
        'inspect', '--type', 'container', '--format', '{{json .Config.Env}}', id
    ])
    const entries = JSON.parse(commandOutput(result).trim())
    if (!Array.isArray(entries)) throw new Error(`container ${id} returned no environment array`)
    return Object.fromEntries(entries.map((entry) => {
        const separator = String(entry).indexOf('=')
        return separator < 1 ? null : [String(entry).slice(0, separator), String(entry).slice(separator + 1)]
    }).filter(Boolean))
}
// The password rides MYSQL_PWD through docker exec -e, never argv (utils/docker_mariadb.js).
async function databaseTool(stack, script, database, table, deps, query, extraArgs = [], execOptions = {}) {
    if (deps.EXTERNAL_DB) {
        const external = { ...deps.externalDb, database }
        if (script === REBUILD_TABLE) {
            const createOutput = commandOutput(await deps.executeNativeMariaDbCommand(
                external, `SHOW CREATE TABLE \`${table}\``, '-B -N'))
            const separator = createOutput.indexOf('\t')
            if (separator < 0) {
                throw new Error(`reset hub-checkpoints: could not read the definition of ${database}.${table}`)
            }
            return deps.executeNativeMariaDbCommand(external, [
                'SET FOREIGN_KEY_CHECKS = 0',
                `DROP TABLE \`${database}\`.\`${table}\``,
                createOutput.slice(separator + 1).trim(),
                'SET FOREIGN_KEY_CHECKS = 1'
            ])
        }
        return deps.executeNativeMariaDbCommand(external, query, '-B -N')
    }
    const id = stack.database.ID || dockerName(stack.database)
    const command = ['sh', '-c', script, 'sh', database, table]
    if (query !== undefined) command.push(query)
    command.push(...extraArgs)
    return deps.execFileAsync('docker', dockerMariadbArgs(id, command),
        { ...execOptions, env: mariadbEnv(deps.mariadbPassword) })
}
const PROBE_TABLE = 'exec mariadb -u root -N -B -e "$3"'
// Pass the database as the client default because the count SQL names only a table.
const COUNT_TABLE = 'exec mariadb -u root -N -B -r "$1" -e "$3"'
const REBUILD_TABLE = 'f=$(mktemp) || exit 1; trap \'rm -f "$f"\' EXIT; '
    + 'mariadb-dump -u root --no-data "$1" "$2" >"$f" && mariadb -u root "$1" <"$f"'

async function tablePresent(stack, database, table, deps) {
    const checkedDatabase = safeDatabaseName(database, 'checkpoint database')
    const checkedTable = safeDatabaseName(table, 'checkpoint table')
    const target = `${checkedDatabase}.${checkedTable}`
    const query = tableExistsForNamesSql(checkedDatabase, checkedTable)
    let result
    try {
        result = await databaseTool(stack, PROBE_TABLE, checkedDatabase, checkedTable, deps, query)
    } catch (err) {
        const detail = String((err && (err.stderr || err.message)) || err).trim()
        if (/Access denied/i.test(detail)) throw new Error('reset hub-checkpoints: the database refused the root login')
        throw new Error(`reset hub-checkpoints: could not check ${target} (${detail || 'database command failed'}); nothing was stopped`)
    }
    const stderr = String((result && result.stderr) || '').trim()
    if (/Access denied/i.test(stderr)) throw new Error('reset hub-checkpoints: the database refused the root login')
    const answer = commandOutput(result).trim()
    if (answer === '1') return true
    if (answer === '0') return false
    const detail = stderr || `stdout ${JSON.stringify(answer)}`
    throw new Error(`reset hub-checkpoints: unexpected answer checking ${target} (${detail}); nothing was stopped`)
}

function resetTables(withCapabilities, withValidatorState = false) {
    const extra = withCapabilities ? [CAPABILITY_TABLE] : []
    const validatorState = withValidatorState ? VALIDATOR_STATE_TABLES : []
    return {
        hub: HUB_CHECKPOINT_TABLES.concat(extra, validatorState),
        mirror: [MIRROR_CHECKPOINT_TABLE].concat(extra),
        withValidatorState
    }
}

async function queryCount(stack, database, table, query, deps) {
    const result = await databaseTool(stack, COUNT_TABLE, database, table, deps, query)
    const answer = commandOutput(result).trim()
    if (!/^\d+$/.test(answer)) {
        throw new Error(`reset hub-checkpoints: invalid row count for ${database}.${table}: ${JSON.stringify(answer)}`)
    }
    return Number(answer)
}

// Every hub table must exist before anything stops, on the CLI's hub and each peer alike.
async function prepareHubDatabases(stack, tables, deps) {
    stack.hubDatabases = []
    stack.hubStateStorage = []
    for (const hub of [stack.hub].concat(stack.peers)) {
        const env = await containerEnvironment(hub, deps)
        const database = safeDatabaseName(env.HUB_DB_NAME, `${dockerName(hub)} HUB_DB_NAME`)
        for (const table of tables.hub) {
            if (!(await tablePresent(stack, database, table, deps))) {
                throw new Error(`reset hub-checkpoints: ${database}.${table} does not exist`)
            }
        }
        stack.hubDatabases.push(database)
        if (tables.withValidatorState) {
            stack.hubStateStorage.push(await prepareHubStateStorage(hub, env, deps))
        }
    }
}

async function prepareCheckpointTargets(stacks, tables, deps) {
    for (const stack of stacks) {
        await prepareHubDatabases(stack, tables, deps)
        const candidates = new Set()
        for (const mirror of stack.mirrors.filter(item => dockerName(item).endsWith('-xchain-indexer'))) {
            const env = await containerEnvironment(mirror, deps)
            const database = safeDatabaseName(env.INDEXER_DB_NAME, `${dockerName(mirror)} INDEXER_DB_NAME`)
            candidates.add(database)
            candidates.add(database + '_HubMirror')
        }
        stack.mirrorTables = []
        for (const database of candidates) {
            for (const table of tables.mirror) {
                if (await tablePresent(stack, database, table, deps)) stack.mirrorTables.push({ database, table })
            }
        }
    }
}

function serviceFor(container, deps) {
    if (dockerName(container).endsWith('-xchain-indexer')) return deps.INDEXER_MODULE_NAME
    if (dockerName(container).endsWith('-xchain-explorer')) return 'xchain-explorer'
    return deps.HUB_MODULE_NAME
}

async function stopContainers(containers, stopped, deps) {
    for (const container of containers.filter(live)) {
        const id = container.ID || dockerName(container)
        const state = String(container.State || 'unknown').toLowerCase()
        if (state !== 'running') console.log(`Stopping ${dockerName(container)} reported as ${state}`)
        try {
            await deps.stopModuleContainer(deps.stopContainer, serviceFor(container, deps), '', '', id,
                undefined, deps.getContainerStopSettings)
        } catch (err) {
            const detail = (err && err.message) || String(err)
            throw new Error(`${dockerName(container)}: ${detail}`)
        }
        stopped.push(container)
    }
}

async function startContainers(containers, failures, deps) {
    for (const container of containers) {
        try {
            await deps.startContainer(container.ID || dockerName(container))
        } catch (err) {
            failures.push(`${dockerName(container)} (${(err && err.message) || String(err)})`)
        }
    }
}

async function refreshStatus(deps) {
    try {
        await deps.statusChanged()
    } catch (err) {
        console.log(`  WARNING: could not refresh service status (${(err && err.message) || String(err)})`)
    }
}

function containerNames(containers) {
    return containers.map(dockerName)
}

async function leaveTargetsDown(err, stopped, targets, deps) {
    const stoppedServices = containerNames(stopped)
    const manualStart = containerNames(targets)
    const stoppedNames = new Set(stoppedServices)
    const alreadyDown = manualStart.filter(name => !stoppedNames.has(name))
    const detail = (err && err.message) || String(err)
    const message = [
        `Reset hub-checkpoints rebuild failed: ${detail}`,
        `  Services stopped by this run: ${stoppedServices.join(', ') || '(none)'}`,
        `  Target services already down: ${alreadyDown.join(', ') || '(none)'}`,
        'Start these by hand only after rerunning reset hub-checkpoints to completion'
    ].join('\n')
    const failure = err instanceof Error ? err : new Error(detail)
    failure.message = message
    failure.stoppedServices = stoppedServices
    failure.manualStart = manualStart
    console.log(message)
    await refreshStatus(deps)
    throw failure
}

async function abortBeforeAnyWipe(kind, err, stopped, deps) {
    const failures = []
    await startContainers(stopped, failures, deps)
    console.log(`Aborted: ${kind} failed to stop (${(err && err.message) || String(err)}). No data was touched.`)
    if (stopped.length > 0) {
        console.log(`  Restarted ${stopped.length - failures.length} of ${stopped.length} already-stopped service(s).`)
    }
    if (failures.length > 0) console.log(`  STILL DOWN, start by hand: ${failures.join(', ')}`)
    if (stopped.length > 0) await refreshStatus(deps)
    return false
}

async function restoreAfterPreWipeFailure(err, stopped, deps) {
    const failures = []
    await startContainers(stopped, failures, deps)
    if (stopped.length > 0) await refreshStatus(deps)
    if (failures.length > 0) {
        err.message += `. STILL DOWN, start by hand: ${failures.join(', ')}`
    }
    throw err
}

function stackHubs(stacks) {
    return stacks.flatMap(stack => [stack.hub].concat(stack.peers))
}

async function confirmHubCheckpointReset(stacks, tables, deps) {
    if (!process.stdin.isTTY) throw new Error('reset hub-checkpoints requires --yes on a non-interactive terminal')
    console.warn('\nWARNING: this will IRREVERSIBLY replace checkpoint lineage on every discovered rail hub.')
    console.warn(`  Rail hubs: ${stackHubs(stacks).map(dockerName).join(', ')}`)
    console.warn(`  Hub tables: ${tables.hub.join(', ')}`)
    console.warn(`  Mirror tables: ${tables.mirror.join(', ')}\n`)
    const prompt = deps.readline.createInterface({ input: process.stdin, output: process.stdout })
    const answer = await new Promise(resolve => prompt.question('Type "yes" to confirm: ', resolve))
    prompt.close()
    return answer.trim().toLowerCase() === 'yes'
}

function checkpointPlan(stacks, tables) {
    const plan = []
    for (const stack of stacks) {
        for (const database of stack.hubDatabases) {
            for (const table of tables.hub) plan.push({ stack, database, table })
        }
    }
    for (const stack of stacks) {
        for (const { database, table } of stack.mirrorTables) {
            plan.push({ stack, database, table })
        }
    }
    return plan
}

const DUMP_FLAGS = Object.freeze([
    '--single-transaction',
    '--skip-extended-insert',
    '--no-create-info=false',
    '--complete-insert',
    '--hex-blob',
    '--skip-comments',
    '--skip-dump-date'
])

function countDumpInserts(text, table) {
    const prefix = `INSERT INTO \`${table}\``
    return String(text).split(/\r?\n/).filter(line => line.startsWith(prefix)).length
}

function groupedCheckpointPlan(stacks, tables) {
    const groups = new Map()
    for (const target of checkpointPlan(stacks, tables)) {
        let group = groups.get(target.database)
        if (!group) {
            group = { stack: target.stack, database: target.database, tables: [] }
            groups.set(target.database, group)
        }
        if (!group.tables.includes(target.table)) group.tables.push(target.table)
    }
    return [...groups.values()]
}

function captureSpawn(command, args, options, deps) {
    return new Promise((resolve, reject) => {
        const child = deps.spawn(command, args, options)
        const stdout = []
        const stderr = []
        child.stdout.on('data', chunk => stdout.push(Buffer.from(chunk)))
        child.stderr.on('data', chunk => stderr.push(Buffer.from(chunk)))
        child.once('error', reject)
        child.once('close', (code, signal) => {
            const detail = Buffer.concat(stderr).toString('utf8').trim()
            if (code !== 0) {
                reject(new Error(`mariadb-dump exited with code ${code}` +
                    (signal ? ` (signal ${signal})` : '') + (detail ? `: ${detail}` : '')))
                return
            }
            resolve(Buffer.concat(stdout).toString('utf8'))
        })
    })
}

function optionFileValue(value) {
    return '"' + String(value).replace(/\\/g, '\\\\').replace(/\r/g, '\\r')
        .replace(/\n/g, '\\n').replace(/"/g, '\\"') + '"'
}

function externalDefaultsText(external) {
    return [
        '[client]',
        `host=${optionFileValue(external.host)}`,
        `port=${Number(external.port)}`,
        `user=${optionFileValue(external.root_user)}`,
        `password=${optionFileValue(external.root_password)}`,
        ''
    ].join('\n')
}

async function dumpCheckpointDatabase(group, defaultsPath, deps) {
    let command
    let args
    let options
    if (deps.EXTERNAL_DB) {
        command = deps.mariadbDumpPath
        args = [`--defaults-extra-file=${defaultsPath}`, ...DUMP_FLAGS,
            group.database, ...group.tables]
        options = { stdio: ['ignore', 'pipe', 'pipe'] }
    } else {
        const id = group.stack.database.ID || dockerName(group.stack.database)
        command = 'docker'
        args = dockerMariadbArgs(id, [
            'mariadb-dump', '-u', 'root', ...DUMP_FLAGS, group.database, ...group.tables
        ])
        options = { env: mariadbEnv(deps.mariadbPassword), stdio: ['ignore', 'pipe', 'pipe'] }
    }
    return captureSpawn(command, args, options, deps)
}

async function allocateBackupFile(deps) {
    await deps.fs.promises.mkdir(deps.backupDir, { recursive: true, mode: 0o700 })
    const base = `hub-checkpoints-${datedStamp(deps.now())}`
    for (let suffix = 0; suffix < 1000; suffix++) {
        const candidate = deps.path.join(deps.backupDir, base + (suffix ? `-${suffix}` : '') + '.sql')
        try {
            await deps.fs.promises.writeFile(candidate,
                '-- xchain-node hub-checkpoints backup v1\nSET FOREIGN_KEY_CHECKS = 0;\n',
                { flag: 'wx', mode: 0o600 })
            return candidate
        } catch (err) {
            if (!err || err.code !== 'EEXIST') throw err
        }
    }
    throw new Error('reset hub-checkpoints: could not allocate a fresh checkpoint backup path')
}

async function writeCheckpointBackup(stacks, tables, deps) {
    const groups = groupedCheckpointPlan(stacks, tables)
    const counts = []
    for (const group of groups) {
        for (const table of group.tables) {
            const query = `SELECT COUNT(*) FROM \`${table}\``
            counts.push({
                database: group.database,
                table,
                count: await queryCount(group.stack, group.database, table, query, deps)
            })
        }
    }

    const backupPath = await allocateBackupFile(deps)
    let defaultsPath = null
    let defaultsCreated = false
    try {
        if (deps.EXTERNAL_DB) {
            defaultsPath = backupPath + '.defaults-extra'
            deps.fs.writeFileSync(defaultsPath, externalDefaultsText(deps.externalDb), {
                flag: 'wx', mode: 0o600
            })
            defaultsCreated = true
            deps.fs.chmodSync(defaultsPath, 0o600)
            if ((deps.fs.statSync(defaultsPath).mode & 0o777) !== 0o600) {
                throw new Error('reset hub-checkpoints: external dump credential file is not mode 0600')
            }
        }

        for (const group of groups) {
            let dump
            try {
                dump = await dumpCheckpointDatabase(group, defaultsPath, deps)
            } catch (err) {
                const detail = (err && (err.stderr || err.message)) || String(err)
                throw new Error(`reset hub-checkpoints: backup dump failed for ${group.database} (${detail})`)
            }
            const sectionCounts = counts.filter(item => item.database === group.database)
            for (const item of sectionCounts) {
                const inserts = countDumpInserts(dump, item.table)
                if (inserts !== item.count) {
                    throw new Error(
                        `reset hub-checkpoints: backup row-count mismatch for ${item.database}.${item.table}: ` +
                        `COUNT(*)=${item.count}, INSERT rows=${inserts}`
                    )
                }
            }
            await deps.fs.promises.appendFile(backupPath, [
                `-- xchain-node database: ${group.database}`,
                `USE \`${group.database}\`;`,
                dump.trim(),
                `-- xchain-node end database: ${group.database}`,
                ''
            ].join('\n'))
        }
        await deps.fs.promises.appendFile(backupPath, 'SET FOREIGN_KEY_CHECKS = 1;\n')
    } finally {
        if (defaultsCreated) deps.fs.unlinkSync(defaultsPath)
    }

    await deps.fs.promises.chmod(backupPath, 0o600)
    const [saved, stat] = await Promise.all([
        deps.fs.promises.readFile(backupPath, 'utf8'), deps.fs.promises.stat(backupPath)
    ])
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || !saved.trim()) {
        throw new Error(`reset hub-checkpoints: checkpoint backup failed verification at ${backupPath}`)
    }
    for (const group of groups) {
        const start = `-- xchain-node database: ${group.database}\n`
        const end = `\n-- xchain-node end database: ${group.database}`
        const startAt = saved.indexOf(start)
        const endAt = startAt < 0 ? -1 : saved.indexOf(end, startAt + start.length)
        const section = endAt < 0 ? '' : saved.slice(startAt + start.length, endAt)
        if (startAt < 0 || endAt < 0) {
            throw new Error(`reset hub-checkpoints: checkpoint backup failed verification for ${group.database}`)
        }
        for (const item of counts.filter(value => value.database === group.database)) {
            if (countDumpInserts(section, item.table) !== item.count) {
                throw new Error(`reset hub-checkpoints: checkpoint backup failed verification for ` +
                    `${item.database}.${item.table}`)
            }
        }
    }
    console.log(`Checkpoint backup: ${backupPath}`)
    for (const item of counts) console.log(`  ${item.database}.${item.table}: ${item.count} row(s)`)
    return { path: backupPath, counts }
}

async function rebuildCheckpointTables(stacks, tables, deps) {
    const plan = checkpointPlan(stacks, tables)

    const rebuilt = []
    for (let index = 0; index < plan.length; index++) {
        const target = plan[index]
        const label = `${target.database}.${target.table}`
        try {
            await databaseTool(target.stack, REBUILD_TABLE, target.database, target.table, deps)
            rebuilt.push(label)
        } catch (err) {
            const detail = String((err && (err.stderr || err.message)) || err).trim()
            const notRebuilt = plan.slice(index + 1).map(item => `${item.database}.${item.table}`)
            throw new Error(
                `reset hub-checkpoints: rebuilding ${label} failed (${detail || 'database command failed'}); ` +
                `its state is unknown. Already rebuilt: ${rebuilt.join(', ') || 'none'}. ` +
                `Not rebuilt: ${notRebuilt.join(', ') || 'none'}`,
                { cause: err }
            )
        }
    }
}

async function printDryRun(stacks, tables, deps) {
    console.log('Hub checkpoint reset dry run:')
    console.log(`  Services: ${stackHubs(stacks).concat(stacks.flatMap(stack => stack.mirrors)).map(dockerName).join(', ')}`)
    for (const stack of stacks) {
        for (const database of stack.hubDatabases) {
            for (const table of tables.hub) {
                const count = await queryCount(stack, database, table, `SELECT COUNT(*) FROM \`${table}\``, deps)
                console.log(`  ${database}.${table}: ${count} row(s)`)
            }
        }
        for (const { database, table } of stack.mirrorTables) {
            const count = await queryCount(stack, database, table, `SELECT COUNT(*) FROM \`${table}\``, deps)
            console.log(`  ${database}.${table}: ${count} row(s)`)
        }
    }
    console.log('No services were stopped and no data was changed.')
}

async function resetHubCheckpoints(force, overrides = {}, options = {}) {
    const deps = { ...hubCheckpointDefaults, ...overrides }
    const tables = resetTables(!!options.withCapabilities, !!options.withValidatorState)
    const mirrorChains = parseMirrorChains(options.mirrorChains)
    if (deps.EXTERNAL_DB) deps.externalDb = await deps.getExternalDbConfig()
    else deps.mariadbPassword = await deps.rootPassword()
    const listed = await deps.execFileAsync('docker', ['ps', '-a', '--no-trunc', '--format', '{{json .}}'])
    const stacks = railStacks(parseContainerList(listed), deps, mirrorChains)
    await prepareCheckpointTargets(stacks, tables, deps)
    if (options.dryRun) {
        await printDryRun(stacks, tables, deps)
        return true
    }
    if (!force && !(await confirmHubCheckpointReset(stacks, tables, deps))) return false
    const hubs = [], mirrors = [], restartFailures = []
    try {
        await stopContainers(stackHubs(stacks), hubs, deps)
    } catch (err) {
        return abortBeforeAnyWipe('a rail hub', err, hubs, deps)
    }
    try {
        await stopContainers(stacks.flatMap(stack => stack.mirrors), mirrors, deps)
    } catch (err) {
        return abortBeforeAnyWipe('a checkpoint mirror', err, mirrors.concat(hubs), deps)
    }
    const targets = stackHubs(stacks).concat(stacks.flatMap(stack => stack.mirrors))
    let checkpointBackup
    try {
        const backup = deps.writeCheckpointBackup || writeCheckpointBackup
        checkpointBackup = await backup(stacks, tables, deps)
    } catch (err) {
        return restoreAfterPreWipeFailure(err, hubs.concat(mirrors), deps)
    }
    let validatorReport = null
    if (tables.withValidatorState) {
        try {
            validatorReport = await prepareValidatorStateReset(stacks, deps, queryCount, checkpointBackup.path)
        } catch (err) {
            return restoreAfterPreWipeFailure(err, hubs.concat(mirrors), deps)
        }
    }
    try {
        await rebuildCheckpointTables(stacks, tables, deps)
        if (tables.withValidatorState) {
            await finishValidatorStateReset(stacks, validatorReport, deps, queryCount)
        }
    } catch (err) {
        return leaveTargetsDown(err, hubs.concat(mirrors), targets, deps)
    }
    await startContainers(hubs.concat(mirrors), restartFailures, deps)
    if (restartFailures.length > 0) {
        console.log(`  STILL DOWN, start by hand: ${restartFailures.join(', ')}`)
    }
    await refreshStatus(deps)
    if (restartFailures.length) throw new Error('Services failed to restart: ' + restartFailures.join(', '))
    if (validatorReport) printValidatorStateSummary(validatorReport)
    return true
}

module.exports = { resetHubCheckpoints, writeCheckpointBackup }
