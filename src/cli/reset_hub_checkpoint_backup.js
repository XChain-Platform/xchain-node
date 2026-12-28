/*********************************************************************
 * Copyright © 2025–2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 ********************************************************************/

'use strict'

const { dockerMariadbArgs, mariadbEnv } = require('../utils/docker_mariadb')
const {
    CHECKPOINT_DUMP_FLAGS,
    CHECKPOINT_DUMP_HEADER,
    CHECKPOINT_DUMP_TRAILER,
    checkpointDumpInsertPrefix,
    checkpointDumpDatabaseSql,
    checkpointDumpCountDetail
} = require('../db/checkpoint_reset')
const { datedStamp } = require('./reset_hub_validator_state')
const { dockerName, queryCount } = require('./reset_hub_checkpoint_database')
const { checkpointPlan } = require('./reset_hub_checkpoint_targets')

function countDumpInserts(text, table) {
    const prefix = checkpointDumpInsertPrefix(table)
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
                reject(new Error(`mariadb-dump exited with code ${code}`
                    + (signal ? ` (signal ${signal})` : '') + (detail ? `: ${detail}` : '')))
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
    if (deps.EXTERNAL_DB) {
        const args = [`--defaults-extra-file=${defaultsPath}`, ...CHECKPOINT_DUMP_FLAGS,
            group.database, ...group.tables]
        return captureSpawn(deps.mariadbDumpPath, args, { stdio: ['ignore', 'pipe', 'pipe'] }, deps)
    }
    const id = group.stack.database.ID || dockerName(group.stack.database)
    const args = dockerMariadbArgs(id, [
        'mariadb-dump', '-u', 'root', ...CHECKPOINT_DUMP_FLAGS, group.database, ...group.tables
    ])
    const options = { env: mariadbEnv(deps.mariadbPassword), stdio: ['ignore', 'pipe', 'pipe'] }
    return captureSpawn('docker', args, options, deps)
}

async function allocateBackupFile(deps) {
    await deps.fs.promises.mkdir(deps.backupDir, { recursive: true, mode: 0o700 })
    const base = `hub-checkpoints-${datedStamp(deps.now())}`
    for (let suffix = 0; suffix < 1000; suffix++) {
        const candidate = deps.path.join(deps.backupDir, base + (suffix ? `-${suffix}` : '') + '.sql')
        try {
            await deps.fs.promises.writeFile(candidate,
                CHECKPOINT_DUMP_HEADER,
                { flag: 'wx', mode: 0o600 })
            return candidate
        } catch (err) {
            if (!err || err.code !== 'EEXIST') throw err
        }
    }
    throw new Error('reset hub-checkpoints: could not allocate a fresh checkpoint backup path')
}

async function countCheckpointRows(groups, deps) {
    const counts = []
    for (const group of groups) {
        for (const table of group.tables) {
            counts.push({
                database: group.database,
                table,
                count: await queryCount(group.stack, group.database, table, deps)
            })
        }
    }
    return counts
}

function createExternalDefaults(backupPath, deps, onCreated) {
    if (!deps.EXTERNAL_DB) return null
    const defaultsPath = backupPath + '.defaults-extra'
    deps.fs.writeFileSync(defaultsPath, externalDefaultsText(deps.externalDb), { flag: 'wx', mode: 0o600 })
    onCreated(defaultsPath)
    deps.fs.chmodSync(defaultsPath, 0o600)
    if ((deps.fs.statSync(defaultsPath).mode & 0o777) !== 0o600) {
        throw new Error('reset hub-checkpoints: external dump credential file is not mode 0600')
    }
    return defaultsPath
}

function verifyDumpCounts(group, dump, counts) {
    for (const item of counts.filter(value => value.database === group.database)) {
        const inserts = countDumpInserts(dump, item.table)
        if (inserts !== item.count) {
            throw new Error(
                `reset hub-checkpoints: backup row-count mismatch for ${item.database}.${item.table}: `
                + checkpointDumpCountDetail(item.count, inserts)
            )
        }
    }
}

async function appendDatabaseDump(backupPath, group, defaultsPath, counts, deps) {
    let dump
    try {
        dump = await dumpCheckpointDatabase(group, defaultsPath, deps)
    } catch (err) {
        const detail = (err && (err.stderr || err.message)) || String(err)
        throw new Error(`reset hub-checkpoints: backup dump failed for ${group.database} (${detail})`)
    }
    verifyDumpCounts(group, dump, counts)
    await deps.fs.promises.appendFile(backupPath, [
        `-- xchain-node database: ${group.database}`,
        checkpointDumpDatabaseSql(group.database),
        dump.trim(),
        `-- xchain-node end database: ${group.database}`,
        ''
    ].join('\n'))
}

function verifySavedDatabase(group, saved, counts) {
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
            throw new Error('reset hub-checkpoints: checkpoint backup failed verification for '
                + `${item.database}.${item.table}`)
        }
    }
}

async function verifyBackup(backupPath, groups, counts, deps) {
    await deps.fs.promises.chmod(backupPath, 0o600)
    const [saved, stat] = await Promise.all([
        deps.fs.promises.readFile(backupPath, 'utf8'), deps.fs.promises.stat(backupPath)
    ])
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || !saved.trim()) {
        throw new Error(`reset hub-checkpoints: checkpoint backup failed verification at ${backupPath}`)
    }
    for (const group of groups) verifySavedDatabase(group, saved, counts)
}

async function writeCheckpointBackup(stacks, tables, deps) {
    const groups = groupedCheckpointPlan(stacks, tables)
    const counts = await countCheckpointRows(groups, deps)
    const backupPath = await allocateBackupFile(deps)
    let defaultsPath = null
    try {
        createExternalDefaults(backupPath, deps, path => { defaultsPath = path })
        for (const group of groups) {
            await appendDatabaseDump(backupPath, group, defaultsPath, counts, deps)
        }
        await deps.fs.promises.appendFile(backupPath, CHECKPOINT_DUMP_TRAILER)
    } finally {
        if (defaultsPath) deps.fs.unlinkSync(defaultsPath)
    }
    await verifyBackup(backupPath, groups, counts, deps)
    console.log(`Checkpoint backup: ${backupPath}`)
    for (const item of counts) console.log(`  ${item.database}.${item.table}: ${item.count} row(s)`)
    return { path: backupPath, counts }
}

module.exports = { writeCheckpointBackup }
