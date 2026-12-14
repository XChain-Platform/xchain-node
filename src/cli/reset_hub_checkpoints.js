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
const { execFile } = require('child_process')
const { promisify } = require('util')
const readline = require('readline')
const fs = require('fs')
const path = require('path')
const config = require('../config')
const dockerService = require('../services/docker_service')
const { stopModuleContainer } = require('../services/stop_budget_service')
const { statusChanged } = require('../services/status_service')
const { askMariadbRootPassword } = require('../services/database_service')
const { dockerMariadbArgs, mariadbEnv } = require('../utils/docker_mariadb')
const { tableExistsForNamesSql } = require('../db/information_schema')

const HUB_CHECKPOINT_TABLES = Object.freeze([
    'state_checkpoints', 'snapshot_checkpoints', 'anchor_published_checkpoints'
])
const MIRROR_CHECKPOINT_TABLE = 'state_checkpoints'
// --with-capabilities: an indexer holds each mirrored capability row until a hub
// checkpoint proves it, so rows no checkpoint can prove wedge it for good.
const CAPABILITY_TABLE = 'capability_snapshots'
const VALIDATOR_STATE_TABLES = Object.freeze([
    'validators', 'validator_capabilities', 'validator_rewards',
    'anchor_reward_attestations', 'anchor_published_archives', 'price_ingest_watermarks'
])
const execFileAsync = promisify(execFile)
const hubCheckpointDefaults = {
    execFileAsync,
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
function railStacks(containers, deps) {
    const suffix = '-' + deps.HUB_MODULE_NAME
    // Default-deny: only the caller's own <NODE_PREFIX>-xchain-hub is a target. Other stacks on a
    // shared host (other prefixes) keep their hubs, indexers, explorers and tables untouched.
    const ownHub = deps.NODE_PREFIX + suffix
    const stacks = containers.filter(container => dockerName(container) === ownHub).map((hub) => {
        const prefix = deps.NODE_PREFIX
        const database = containers.find(container => dockerName(container) === prefix + '-database')
        if (!database) throw new Error(`reset hub-checkpoints: no database container found for ${dockerName(hub)}`)
        const escaped = escapeRegExp(prefix)
        const indexer = new RegExp('^' + escaped
            + '-(?:bitcoin|litecoin|dogecoin)-(?:mainnet|testnet|regtest)-xchain-indexer$')
        const mirrors = containers.filter(container => indexer.test(dockerName(container))
            || dockerName(container) === prefix + '-xchain-explorer')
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
    const id = stack.database.ID || dockerName(stack.database)
    const command = ['sh', '-c', script, 'sh', database, table]
    if (query !== undefined) command.push(query)
    command.push(...extraArgs)
    return deps.execFileAsync('docker', dockerMariadbArgs(id, command),
        { ...execOptions, env: mariadbEnv(deps.mariadbPassword) })
}
const PROBE_TABLE = 'exec mariadb -u root -N -B -e "$3"'
const REBUILD_TABLE = 'f=$(mktemp) || exit 1; trap \'rm -f "$f"\' EXIT; '
    + 'mariadb-dump -u root --no-data "$1" "$2" >"$f" && mariadb -u root "$1" <"$f"'
const DUMP_VALIDATOR_STATE = 'exec mariadb-dump -u root --single-transaction --routines --triggers --hex-blob "$@"'
const COUNT_UNARCHIVED_REWARDS = 'SELECT COUNT(*) FROM validator_rewards AS rewards '
    + 'WHERE rewards.batch_seq IS NOT NULL AND NOT EXISTS '
    + '(SELECT 1 FROM anchor_published_archives AS archives WHERE archives.batch_seq = rewards.batch_seq)'
const MOVE_STATE_FILES = [
    'set -eu',
    'for source do',
    '  if [ -e "$source" ]; then',
    '    target="$source.pre-validator-reset-$RESET_STAMP"',
    '    suffix=0',
    '    while [ -e "$target" ]; do suffix=$((suffix + 1)); target="$source.pre-validator-reset-$RESET_STAMP.$suffix"; done',
    '    mv -- "$source" "$target"',
    '    printf "%s -> %s\\n" "$source" "$target"',
    '  fi',
    'done'
].join('\n')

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

function datedStamp(value) {
    return value.toISOString().replace(/[-:.]/g, '')
}

function resolvedHubStatePaths(env, deps) {
    const dataDir = env.HUB_DATA_DIR || '/XChainHub/data'
    return [
        env.ANCHOR_DEADLETTER_PATH || deps.path.posix.join(dataDir, 'anchor-publish.deadletter.jsonl'),
        env.ANCHOR_SPEND_STATE_PATH || deps.path.posix.join(dataDir, 'spend-state', 'StateAnchorPublisher.json')
    ].map(value => deps.path.posix.resolve(value))
}

async function prepareHubStateStorage(hub, env, deps) {
    const id = hub.ID || dockerName(hub)
    const mountResult = await deps.execFileAsync('docker', [
        'inspect', '--type', 'container', '--format', '{{json .Mounts}}', id
    ])
    const imageResult = await deps.execFileAsync('docker', [
        'inspect', '--type', 'container', '--format', '{{.Config.Image}}', id
    ])
    let mounts
    try { mounts = JSON.parse(commandOutput(mountResult).trim()) } catch { mounts = null }
    const image = commandOutput(imageResult).trim()
    if (!Array.isArray(mounts) || !image) {
        throw new Error(`reset hub-checkpoints: could not resolve persisted hub storage for ${dockerName(hub)}`)
    }
    const destinations = mounts.map(mount => deps.path.posix.resolve(String(mount && mount.Destination || '')))
    const paths = resolvedHubStatePaths(env, deps)
    for (const statePath of paths) {
        const covered = destinations.some(destination => destination !== '/' &&
            (statePath === destination || statePath.startsWith(destination + '/')))
        if (!covered) {
            throw new Error(`reset hub-checkpoints: ${statePath} is not on a mounted hub volume; nothing was stopped`)
        }
    }
    return { hub, image, paths }
}

function backupText(chunks) {
    const sections = chunks.map(({ database, dump }) => [
        `-- xchain-node database: ${database}`,
        `CREATE DATABASE IF NOT EXISTS \`${database}\`;`,
        `USE \`${database}\`;`,
        dump.trim(),
        `-- xchain-node end database: ${database}`
    ].join('\n'))
    return ['-- xchain-node validator-state backup v1', ...sections, ''].join('\n')
}

function verifyBackupText(text, databases) {
    if (!String(text).trim()) throw new Error('validator-state backup is empty')
    if (!String(text).startsWith('-- xchain-node validator-state backup v1\n')) {
        throw new Error('validator-state backup header is not parseable')
    }
    for (const database of databases) {
        if (!text.includes(`-- xchain-node database: ${database}\n`) ||
            !text.includes(`\n-- xchain-node end database: ${database}`)) {
            throw new Error(`validator-state backup is missing a complete ${database} section`)
        }
    }
    for (const table of VALIDATOR_STATE_TABLES) {
        if (!text.includes('`' + table + '`')) {
            throw new Error(`validator-state backup is missing table ${table}`)
        }
    }
}

async function dumpValidatorState(stack, database, deps) {
    const id = stack.database.ID || dockerName(stack.database)
    const command = ['sh', '-c', DUMP_VALIDATOR_STATE, 'sh', database, ...VALIDATOR_STATE_TABLES]
    const result = await deps.execFileAsync('docker', dockerMariadbArgs(id, command), {
        env: mariadbEnv(deps.mariadbPassword), maxBuffer: 1024 * 1024 * 1024
    })
    const dump = commandOutput(result)
    if (!dump.trim()) throw new Error(`validator-state backup for ${database} is empty`)
    for (const table of VALIDATOR_STATE_TABLES) {
        if (!dump.includes('`' + table + '`')) {
            throw new Error(`validator-state backup for ${database} is missing table ${table}`)
        }
    }
    return dump
}

async function writeValidatorStateBackup(stacks, deps) {
    const chunks = []
    for (const stack of stacks) {
        for (const database of stack.hubDatabases) {
            chunks.push({ database, dump: await dumpValidatorState(stack, database, deps) })
        }
    }
    const text = backupText(chunks)
    const databases = chunks.map(chunk => chunk.database)
    verifyBackupText(text, databases)
    await deps.fs.promises.mkdir(deps.backupDir, { recursive: true, mode: 0o700 })
    const base = `hub-validator-state-${datedStamp(deps.now())}`
    let backupPath = null
    for (let suffix = 0; suffix < 1000; suffix++) {
        const candidate = deps.path.join(deps.backupDir, base + (suffix ? `-${suffix}` : '') + '.sql')
        try {
            await deps.fs.promises.writeFile(candidate, text, { flag: 'wx', mode: 0o600 })
            backupPath = candidate
            break
        } catch (err) {
            if (!err || err.code !== 'EEXIST') throw err
        }
    }
    if (!backupPath) throw new Error('reset hub-checkpoints: could not allocate a fresh validator-state backup path')
    await deps.fs.promises.chmod(backupPath, 0o600)
    const [saved, stat] = await Promise.all([
        deps.fs.promises.readFile(backupPath, 'utf8'), deps.fs.promises.stat(backupPath)
    ])
    if (!stat.isFile() || stat.size < 1 || (stat.mode & 0o777) !== 0o600) {
        throw new Error(`reset hub-checkpoints: validator-state backup failed verification at ${backupPath}`)
    }
    verifyBackupText(saved, databases)
    return backupPath
}

async function queryCount(stack, database, table, query, deps) {
    const result = await databaseTool(stack, PROBE_TABLE, database, table, deps, query)
    const answer = commandOutput(result).trim()
    if (!/^\d+$/.test(answer)) {
        throw new Error(`reset hub-checkpoints: invalid row count for ${database}.${table}: ${JSON.stringify(answer)}`)
    }
    return Number(answer)
}

async function validatorStateCounts(stacks, deps) {
    const counts = []
    for (const stack of stacks) {
        for (const database of stack.hubDatabases) {
            for (const table of VALIDATOR_STATE_TABLES) {
                counts.push({ database, table, count: await queryCount(
                    stack, database, table, `SELECT COUNT(*) FROM \`${table}\``, deps
                ) })
            }
        }
    }
    return counts
}

async function unarchivedRewardCount(stacks, deps) {
    let count = 0
    for (const stack of stacks) {
        for (const database of stack.hubDatabases) {
            count += await queryCount(stack, database, 'validator_rewards', COUNT_UNARCHIVED_REWARDS, deps)
        }
    }
    return count
}

async function moveValidatorStateFiles(stacks, deps) {
    const stamp = datedStamp(deps.now())
    const moved = []
    for (const stack of stacks) {
        for (const storage of stack.hubStateStorage) {
            const id = storage.hub.ID || dockerName(storage.hub)
            const args = ['run', '--rm', '--volumes-from', id, '--entrypoint', 'sh',
                '--env', `RESET_STAMP=${stamp}`, storage.image, '-c', MOVE_STATE_FILES, 'sh', ...storage.paths]
            const result = await deps.execFileAsync('docker', args)
            moved.push(...commandOutput(result).split(/\r?\n/).filter(Boolean))
        }
    }
    return moved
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

function printValidatorStateSummary(report) {
    console.log('Validator-state reset summary:')
    console.log(`  Tables: ${VALIDATOR_STATE_TABLES.join(', ')}`)
    for (const before of report.before) {
        const after = report.after.find(item => item.database === before.database && item.table === before.table)
        console.log(`  ${before.database}.${before.table}: ${before.count} -> ${after ? after.count : 'unknown'}`)
    }
    console.log(`  Backup: ${report.backupPath}`)
    console.log(`  Moved files: ${report.moved.length ? report.moved.join('; ') : '(none present)'}`)
    console.log('  Likely next command: xchain-node validator status')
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

async function rebuildCheckpointTables(stacks, tables, deps) {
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

async function resetHubCheckpoints(force, overrides = {}, options = {}) {
    const deps = { ...hubCheckpointDefaults, ...overrides }
    if (deps.EXTERNAL_DB) throw new Error('reset hub-checkpoints requires Docker-managed rail databases')
    const tables = resetTables(!!options.withCapabilities, !!options.withValidatorState)
    deps.mariadbPassword = await deps.rootPassword()
    const listed = await deps.execFileAsync('docker', ['ps', '-a', '--no-trunc', '--format', '{{json .}}'])
    const stacks = railStacks(parseContainerList(listed), deps)
    await prepareCheckpointTargets(stacks, tables, deps)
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
    let validatorReport = null
    if (tables.withValidatorState) {
        try {
            const backup = deps.writeValidatorStateBackup || writeValidatorStateBackup
            const backupPath = await backup(stacks, deps)
            const before = await validatorStateCounts(stacks, deps)
            const unarchived = await unarchivedRewardCount(stacks, deps)
            if (unarchived > 0) {
                throw new Error(
                    `reset hub-checkpoints: refusing --with-validator-state because ${unarchived} validator_rewards row(s) ` +
                    'have batch_seq values absent from anchor_published_archives'
                )
            }
            validatorReport = { backupPath, before, after: [], moved: [] }
        } catch (err) {
            return restoreAfterPreWipeFailure(err, hubs.concat(mirrors), deps)
        }
    }
    try {
        await rebuildCheckpointTables(stacks, tables, deps)
        if (tables.withValidatorState) {
            validatorReport.after = await validatorStateCounts(stacks, deps)
            const nonempty = validatorReport.after.filter(item => item.count !== 0)
            if (nonempty.length > 0) {
                throw new Error('reset hub-checkpoints: rebuilt validator-state tables are not empty: ' +
                    nonempty.map(item => `${item.database}.${item.table}=${item.count}`).join(', '))
            }
            const moveFiles = deps.moveValidatorStateFiles || moveValidatorStateFiles
            validatorReport.moved = await moveFiles(stacks, deps)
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

module.exports = { resetHubCheckpoints }
