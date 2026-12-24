'use strict'

// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

// Proves a fresh, complete dump exists for every database the backup script covers
// (scripts/xchain-backup.sh: <database>.<UTC stamp>.sql.gz).

const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

const BACKED_UP = /^(XChain_|xchain_hub_)/
const STAMPED = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.sql\.gz$/
const COMPLETION_LINE = '-- Dump completed'
const CLOCK_SKEW_MINUTES = 5
const MIN_PREVIOUS_SIZE_RATIO = 0.5
const HEADER_BYTES = 16 * 1024

function dumpsFor(files, database) {
    const dumps = []
    for (const file of files) {
        if (!file.startsWith(database + '.')) continue
        const match = STAMPED.exec(file.slice(database.length + 1))
        if (!match) continue
        const [, y, mo, d, h, mi, s] = match
        const time = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s)
        dumps.push({ file, time })
    }
    return dumps.sort((a, b) => b.time - a.time)
}

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Inspect the producer's real mariadb-dump header and completion line while forcing
// the complete gzip stream to inflate, so truncated data cannot pass either check.
function inspectDump(file, database) {
    return new Promise((resolve) => {
        let head = ''
        let tail = ''
        const source = fs.createReadStream(file)
        const gunzip = zlib.createGunzip()
        source.on('error', () => resolve({ complete: false, header: false }))
        gunzip.on('error', () => resolve({ complete: false, header: false }))
        gunzip.on('data', (chunk) => {
            const text = chunk.toString('latin1')
            if (head.length < HEADER_BYTES) head = (head + text).slice(0, HEADER_BYTES)
            tail = (tail + text).slice(-512)
        })
        gunzip.on('end', () => {
            const header = new RegExp(`^-- Host:.*\\sDatabase:\\s+${escapeRegExp(database)}\\s*$`, 'm').test(head)
            resolve({ complete: tail.includes(COMPLETION_LINE), header })
        })
        source.pipe(gunzip)
    })
}

async function backupRefusals({ dir, databases, maxAgeMinutes, now }) {
    let files
    try {
        files = fs.readdirSync(dir)
    } catch (err) {
        return [`backup: cannot read ${dir} (${err.code || err.message})`]
    }
    const required = databases.filter((name) => BACKED_UP.test(name))
    if (!required.length) return ['backup: the server holds no XChain_ or xchain_hub_ database, so no dump can be checked']
    const refusals = []
    for (const database of required) {
        const dumps = dumpsFor(files, database)
        const dump = dumps[0]
        if (!dump) { refusals.push(`backup: no dump of ${database} in ${dir}`); continue }
        const age = Math.floor((now - dump.time) / 60000)
        if (!(age <= maxAgeMinutes && age >= -CLOCK_SKEW_MINUTES)) {
            refusals.push(`backup: newest dump of ${database} is ${age} min old (limit ${maxAgeMinutes})`)
            continue
        }
        const file = path.join(dir, dump.file)
        let stat
        try { stat = fs.statSync(file) } catch (err) {
            refusals.push(`backup: cannot stat ${dump.file} (${err.code || err.message})`)
            continue
        }
        const inspected = await inspectDump(file, database)
        if (!inspected.complete) {
            refusals.push(`backup: ${dump.file} is not a complete dump`)
            continue
        }
        if (!inspected.header) {
            refusals.push(`backup: ${dump.file} header does not name ${database}`)
            continue
        }
        const mtimeAge = Math.floor((now - stat.mtimeMs) / 60000)
        if (!(mtimeAge <= maxAgeMinutes && mtimeAge >= -CLOCK_SKEW_MINUTES)) {
            refusals.push(`backup: ${dump.file} modification time is ${mtimeAge} min old (limit ${maxAgeMinutes})`)
            continue
        }
        if (dumps[1]) {
            const previous = fs.statSync(path.join(dir, dumps[1].file))
            if (stat.size < previous.size * MIN_PREVIOUS_SIZE_RATIO) {
                refusals.push(`backup: ${dump.file} is far smaller than the previous dump of ${database}`)
                continue
            }
        }
    }
    return refusals
}

module.exports = { backupRefusals }
