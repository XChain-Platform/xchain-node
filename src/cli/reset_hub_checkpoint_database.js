/*********************************************************************
 * Copyright © 2025–2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 ********************************************************************/

'use strict'

const { dockerMariadbArgs, mariadbEnv } = require('../utils/docker_mariadb')
const { tableExistsForNamesSql } = require('../db/information_schema')
const { checkpointRowCountSql, showCreateTableSql } = require('../db/checkpoint_reset')
const { rebuildCheckpointTableSql } = require('../sql/checkpoint_reset')
const { assertSafeDbIdentifier } = require('../utils/sql_safety')

const PROBE_TABLE = 'exec mariadb -u root -N -B -e "$3"'
const COUNT_TABLE = 'exec mariadb -u root -N -B -r "$1" -e "$3"'
const REBUILD_TABLE = 'f=$(mktemp) || exit 1; trap \'rm -f "$f"\' EXIT; '
    + 'mariadb-dump -u root --no-data "$1" "$2" >"$f" && mariadb -u root "$1" <"$f"'

function commandOutput(result) {
    return String(result && typeof result === 'object' && 'stdout' in result ? result.stdout || '' : result || '')
}

function dockerName(container) {
    return String(container.Names || container.Name || '').replace(/^\//, '')
}

function safeDatabaseName(value, label) {
    const name = String(value || '')
    assertSafeDbIdentifier(name, label + ' database identifier')
    return name
}

async function rebuildExternalTable(external, database, table, deps) {
    const createOutput = commandOutput(await deps.executeNativeMariaDbCommand(
        external, showCreateTableSql(table), '-B -N'))
    const separator = createOutput.indexOf('\t')
    if (separator < 0) {
        throw new Error(`reset hub-checkpoints: could not read the definition of ${database}.${table}`)
    }
    const statements = rebuildCheckpointTableSql(database, table, createOutput.slice(separator + 1).trim())
    return deps.executeNativeMariaDbCommand(external, statements)
}

async function databaseTool(stack, script, database, table, deps, query, extraArgs = [], execOptions = {}) {
    if (deps.EXTERNAL_DB) {
        const external = { ...deps.externalDb, database }
        if (script === REBUILD_TABLE) return rebuildExternalTable(external, database, table, deps)
        return deps.executeNativeMariaDbCommand(external, query, '-B -N')
    }
    const id = stack.database.ID || dockerName(stack.database)
    const command = ['sh', '-c', script, 'sh', database, table]
    if (query !== undefined) command.push(query)
    command.push(...extraArgs)
    return deps.execFileAsync('docker', dockerMariadbArgs(id, command),
        { ...execOptions, env: mariadbEnv(deps.mariadbPassword) })
}

async function tablePresent(stack, database, table, deps) {
    const checkedDatabase = safeDatabaseName(database, 'checkpoint database')
    const checkedTable = safeDatabaseName(table, 'checkpoint table')
    const target = `${checkedDatabase}.${checkedTable}`
    let result
    try {
        const query = tableExistsForNamesSql(checkedDatabase, checkedTable)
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

async function queryCount(stack, database, table, query, deps) {
    if (deps === undefined) {
        deps = query
        query = checkpointRowCountSql(table)
    }
    const result = await databaseTool(stack, COUNT_TABLE, database, table, deps, query)
    const answer = commandOutput(result).trim()
    if (!/^\d+$/.test(answer)) {
        throw new Error(`reset hub-checkpoints: invalid row count for ${database}.${table}: ${JSON.stringify(answer)}`)
    }
    return Number(answer)
}

module.exports = {
    REBUILD_TABLE,
    commandOutput,
    databaseTool,
    dockerName,
    queryCount,
    safeDatabaseName,
    tablePresent
}
