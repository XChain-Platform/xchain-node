/*********************************************************************
 * Copyright © 2025–2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 ********************************************************************/

'use strict'

const CHECKPOINT_DUMP_FLAGS = Object.freeze([
    '--single-transaction',
    '--skip-extended-insert',
    '--no-create-info=false',
    '--complete-insert',
    '--hex-blob',
    '--skip-comments',
    '--skip-dump-date'
])

const CHECKPOINT_DUMP_HEADER = '-- xchain-node hub-checkpoints backup v1\nSET FOREIGN_KEY_CHECKS = 0;\n'
const CHECKPOINT_DUMP_TRAILER = 'SET FOREIGN_KEY_CHECKS = 1;\n'

function checkpointRowCountSql(table) {
    return `SELECT COUNT(*) FROM \`${table}\``
}

function showCreateTableSql(table) {
    return `SHOW CREATE TABLE \`${table}\``
}

function checkpointDumpInsertPrefix(table) {
    return `INSERT INTO \`${table}\``
}

function checkpointDumpDatabaseSql(database) {
    return `USE \`${database}\`;`
}

function checkpointDumpCountDetail(count, inserts) {
    return `COUNT(*)=${count}, INSERT rows=${inserts}`
}

module.exports = {
    CHECKPOINT_DUMP_FLAGS,
    CHECKPOINT_DUMP_HEADER,
    CHECKPOINT_DUMP_TRAILER,
    checkpointRowCountSql,
    showCreateTableSql,
    checkpointDumpInsertPrefix,
    checkpointDumpDatabaseSql,
    checkpointDumpCountDetail
}
