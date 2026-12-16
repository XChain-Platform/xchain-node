/*********************************************************************
 * Copyright © 2025–2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 ********************************************************************/

'use strict'

function checkpointRowCountSql(table) {
    return `SELECT COUNT(*) FROM \`${table}\``
}

function showCreateTableSql(table) {
    return `SHOW CREATE TABLE \`${table}\``
}

module.exports = { checkpointRowCountSql, showCreateTableSql }
