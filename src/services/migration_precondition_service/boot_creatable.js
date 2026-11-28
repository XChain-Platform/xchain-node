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
 **********************************************************************/

'use strict'

const fs = require('fs')
const path = require('path')

// Return CREATE-only migrations the indexer's normal boot can satisfy before
// its migration runner starts. Any read, parse, or table-definition doubt
// keeps the file out so the deploy guard continues to fail closed.
function bootCreatableMigrations(migrationsDir, files, deps = {}) {
    const readFile = deps.readFileSync || fs.readFileSync
    const exists = deps.existsSync || fs.existsSync
    const sqlDir = path.dirname(migrationsDir)
    return files.filter(file => {
        try {
            const raw = readFile(path.join(migrationsDir, file), 'utf8')
            const uncommented = String(raw).replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '')
            const statements = uncommented.split(';').map(s => s.trim()).filter(Boolean)
            if (!statements.length) return false
            const tables = statements.map(statement => {
                const match = /^CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+`?(\w+)`?\s*\(/i.exec(statement)
                return match && match[1]
            })
            return tables.every(Boolean) && tables.every(table => exists(path.join(sqlDir, table + '.sql')))
        } catch {
            return false
        }
    })
}

module.exports = { bootCreatableMigrations }
