/* Copyright © 2025-2026 Dankest, LLC; SPDX-License-Identifier: AGPL-3.0-or-later */
'use strict'

const { dockerMariadbArgs, mariadbEnv } = require('../utils/docker_mariadb')
const {
    VALIDATOR_STATE_TABLES,
    validatorTableCountSql,
    unarchivedRewardCountSql,
    validatorStateBackupText
} = require('../db/validator_state')

const DUMP_VALIDATOR_STATE = 'exec mariadb-dump -u root --single-transaction --routines --triggers --hex-blob "$@"'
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

function commandOutput(result) {
    return String(result && typeof result === 'object' && 'stdout' in result ? result.stdout || '' : result || '')
}

function dockerName(container) {
    return String(container.Names || container.Name || '').replace(/^\//, '')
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
    const text = validatorStateBackupText(chunks)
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

async function validatorStateCounts(stacks, deps, queryCount) {
    const counts = []
    for (const stack of stacks) {
        for (const database of stack.hubDatabases) {
            for (const table of VALIDATOR_STATE_TABLES) {
                counts.push({ database, table, count: await queryCount(
                    stack, database, table, validatorTableCountSql(table), deps
                ) })
            }
        }
    }
    return counts
}

async function unarchivedRewardCount(stacks, deps, queryCount) {
    let count = 0
    for (const stack of stacks) {
        for (const database of stack.hubDatabases) {
            count += await queryCount(
                stack, database, 'validator_rewards', unarchivedRewardCountSql(), deps
            )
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

async function prepareValidatorStateReset(stacks, deps, queryCount) {
    const backup = deps.writeValidatorStateBackup || writeValidatorStateBackup
    const backupPath = await backup(stacks, deps)
    const before = await validatorStateCounts(stacks, deps, queryCount)
    const unarchived = await unarchivedRewardCount(stacks, deps, queryCount)
    if (unarchived > 0) {
        throw new Error(
            `reset hub-checkpoints: refusing --with-validator-state because ${unarchived} validator_rewards row(s) ` +
            'have batch_seq values absent from anchor_published_archives'
        )
    }
    return { backupPath, before, after: [], moved: [] }
}

async function finishValidatorStateReset(stacks, report, deps, queryCount) {
    report.after = await validatorStateCounts(stacks, deps, queryCount)
    const nonempty = report.after.filter(item => item.count !== 0)
    if (nonempty.length > 0) {
        throw new Error('reset hub-checkpoints: rebuilt validator-state tables are not empty: ' +
            nonempty.map(item => `${item.database}.${item.table}=${item.count}`).join(', '))
    }
    const moveFiles = deps.moveValidatorStateFiles || moveValidatorStateFiles
    report.moved = await moveFiles(stacks, deps)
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

module.exports = {
    VALIDATOR_STATE_TABLES,
    prepareHubStateStorage,
    prepareValidatorStateReset,
    finishValidatorStateReset,
    printValidatorStateSummary
}
