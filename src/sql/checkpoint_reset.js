/*********************************************************************
 * Copyright © 2025–2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 ********************************************************************/

'use strict'

function rebuildCheckpointTableSql(database, table, createTableSql) {
    return [
        'SET FOREIGN_KEY_CHECKS = 0',
        `DROP TABLE \`${database}\`.\`${table}\``,
        createTableSql,
        'SET FOREIGN_KEY_CHECKS = 1'
    ]
}

module.exports = { rebuildCheckpointTableSql }
