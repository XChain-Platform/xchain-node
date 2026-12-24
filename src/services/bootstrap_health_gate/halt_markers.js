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
 *
 * XChain Node - Bootstrap source health gate halt marker probe
 *
 * Reads the durable halt markers (the decoder's bounded REORG_HALT history,
 * an uncleared sync_halt row, and an
 * xchain-sync halt_pending copy and invalid rollback_guard state in sync_state) and the
 * dump-window watermarks straight out of the database
 * about to be dumped, and for an indexer source out of its paired decoder
 * database as well. Every unreadable answer throws, and the gate turns a throw
 * into a refusal.
 *
 ********************************************************************/

const { XChainService, EXTERNAL_DB } = require('../../config')
const { getDefaultConfig, getModuleDatabaseName } = require('../config_service')
const { dockerMariadbArgs, mariadbEnv } = require('../../utils/docker_mariadb')
const { configuredDatabaseName } = require('../../utils/module_database_name')
const {
    markerTablesSql, reorgHaltHistorySql, liveSyncHaltCountSql, pendingSyncHaltCountSql, pendingRewindCountSql,
    rollbackGuardStateSql,
    eventsWatermarkSql, syncHaltWatermarkSql, reorgHaltsSinceSql, syncHaltsSinceSql
} = require('../../db/halt_markers')

// Parse whitespace-separated COUNT(*) output from a `mariadb -BN` probe into
// whole nonnegative integers, throwing on anything else.
//
// `parseInt` is the wrong tool for a fail-closed probe: it reads a PREFIX and
// discards the rest, so '0garbage' becomes 0 and '-1' becomes -1, and both then
// survive `Number.isFinite` and lose every `> 0` comparison the gate makes. That
// turns unreadable probe output into a healthy zero, which is exactly the "we
// could not tell" -> "it is fine" collapse the file header forbids. The token
// count is checked too: a truncated multi-count answer that happens to parse is
// still not the answer to the question that was asked.
//
// `what` names the probe for the refusal reason; `max` bounds a count whose only
// legal values are known (a table-existence count is 0 or 1).
function parseCountTokens(raw, { expected, max = null, what }) {
    const text   = String(raw == null ? '' : raw).trim()
    const tokens = text.length === 0 ? [] : text.split(/\s+/)
    const bad = tokens.length !== expected
        || tokens.some(t => !/^\d+$/.test(t))
        || (max !== null && tokens.some(t => Number(t) > max))
    if (bad)
        throw new Error(`the ${what} returned unreadable output: ${JSON.stringify(text)}`)
    return tokens.map(Number)
}

// Check a clear row's payload carries the reason bar clearReorgHalt enforces.
// Same rule as isAuditedClear in xchain-decoder/src/db/reorg_halt.js, which is the source of truth.
function isAuditedClear(payload) {
    if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) return false
    return typeof payload.reason === 'string' && payload.reason.trim().length >= 8
}

const HALT_SCAN_LIMIT = 1000

function parseHaltPayload(encoded) {
    if (encoded === 'N') return null
    let payload = null
    try {
        payload = JSON.parse(Buffer.from(encoded.slice(1), 'hex').toString('utf8'))
    } catch (_) {
        payload = null
    }
    return payload
}

function parseReorgHaltHistory(raw, what) {
    const text = String(raw == null ? '' : raw).replace(/\r?\n$/, '')
    if (text === '') return []
    const rows = text.split(/\r?\n/).map(line => line.split('\t'))
    let prior = Infinity
    const bad = rows.length > HALT_SCAN_LIMIT + 1 || rows.some(fields => {
        const id = Number(fields[0])
        const invalid = fields.length !== 3 || !/^\d+$/.test(fields[0] || '') ||
            !Number.isSafeInteger(id) || id >= prior ||
            !/^(?:REORG_HALT|REORG_HALT_CLEARED)$/.test(fields[1] || '') ||
            !/^(?:N|V(?:[0-9A-F]{2})*)$/.test(fields[2] || '')
        prior = id
        return invalid
    })
    if (bad) throw new Error(`the ${what} returned unreadable output: ${JSON.stringify(text.slice(0, 80))}`)
    return rows.map(fields => ({ id: Number(fields[0]), code: fields[1], payload: parseHaltPayload(fields[2]) }))
}

function liveReorgHaltFromHistory(rows) {
    if (rows.length > HALT_SCAN_LIMIT) return 1
    let state = { halted: false, id: null }
    for (const row of [...rows].reverse()) {
        if (row.code === 'REORG_HALT') {
            state = { halted: true, id: row.id }
        } else if (!isAuditedClear(row.payload)) {
            state = { halted: true, id: row.id }
        } else if (!state.halted) {
            state = { halted: false, id: null }
        } else {
            const hasTarget = Object.prototype.hasOwnProperty.call(row.payload, 'cleared_halt_id')
            const target = Number(row.payload.cleared_halt_id)
            if (!hasTarget || (Number.isSafeInteger(target) && target === state.id)) {
                state = { halted: false, id: null }
            }
        }
    }
    return state.halted ? 1 : 0
}

// Same validity rule as xchain-sync ClientSync.loadRollbackGuardState.
function isValidRollbackGuardState(raw) {
    try {
        const state = JSON.parse(raw)
        return Number.isSafeInteger(state.peak) && Number.isSafeInteger(state.low) &&
            state.peak >= 0 && state.low >= 0 && state.low <= state.peak
    } catch (_) {
        return false
    }
}

function parseRollbackGuardRows(raw, what) {
    const text = String(raw == null ? '' : raw).replace(/\r?\n$/, '')
    const fields = text.split('\t')
    const count = /^\d+$/.test(fields[0] || '') ? Number(fields[0]) : NaN
    const encoded = fields[1] === 'NULL' ? '' : (fields[1] || '')
    const tokens = encoded === '' ? [] : encoded.split(',')
    const bad = fields.length !== 2 || !Number.isSafeInteger(count) || count < 0 ||
        tokens.length !== count || tokens.some(token => !/^(?:N;|V(?:[0-9A-F]{2})*;)$/.test(token))
    if (bad)
        throw new Error(`the ${what} returned unreadable output: ${JSON.stringify(text.slice(0, 80))}`)
    return tokens.reduce((invalid, token) => {
        if (token === 'N;') return invalid
        const value = Buffer.from(token.slice(1, -1), 'hex').toString('utf8')
        return invalid + (isValidRollbackGuardState(value) ? 0 : 1)
    }, 0)
}

// A watermark is interpolated into SQL below, and it comes back through a caller
// chain rather than straight from parseCountTokens, so assert the shape rather
// than trust it. null means "nothing recorded", which the caller reads as
// "we could not tell" and refuses on.
function assertWatermark(value, what) {
    if (value === undefined || value === null) return null
    if (!Number.isInteger(value) || value < 0)
        throw new Error(`refusing an unusable ${what} watermark: ${JSON.stringify(value)}`)
    return value
}

// The names are derived from coin/network internally, never operator input, but
// they are interpolated into SQL below; assert the shape rather than trust it.
function assertDbName(name) {
    if (!/^[A-Za-z0-9_]+$/.test(String(name)))
        throw new Error(`refusing to probe an unexpected database name: ${name}`)
    return String(name)
}

// Probe the database the service reads: the configured name, else the derived default
// (one coin/network config file carries both the decoder and the indexer name).
function markerDatabaseName(module, cfg, coin, network) {
    return configuredDatabaseName(module, cfg, getModuleDatabaseName(module, coin, network))
}

// Run one SQL statement against the MariaDB holding coin/network's databases and
// return its raw `-BN` output: over the native client in external-DB mode,
// otherwise through `docker exec` into the database container.
function sqlRunner(coin, network, deps) {
    const {
        runner,
        getDatabaseContainerId,
        askMariadbRootPassword,
        getExternalDbConfig,
        executeNativeMariaDbCommand
    } = deps

    return async (sql) => {
        if (EXTERNAL_DB) {
            const cfg = await getExternalDbConfig()
            return String(await executeNativeMariaDbCommand(cfg, sql, '-BN'))
        }
        const dbContainerId = await getDatabaseContainerId()
        if (!dbContainerId) throw new Error('MariaDB container not found')
        const rootPassword = await askMariadbRootPassword(coin, network)
        const { stdout } = await runner(
            'docker',
            dockerMariadbArgs(dbContainerId, ['mariadb', '-u', 'root', '-BN', '-e', sql, 'information_schema']),
            { env: mariadbEnv(rootPassword) }
        )
        return String(stdout || '')
    }
}

// Read one count, refusing on anything that is not a whole nonnegative
// integer. Output the probe could not produce (an empty string from a
// mis-parsed client option, a driver that returned nothing, a permission
// error rendered on stdout) used to reach `parseInt` and lose every `> 0`
// comparison below, so "we could not tell" arrived at the caller as "no halt
// markers" - the one collapse the file header forbids.
function countReader(run) {
    return async (sql, what) => {
        const [value] = parseCountTokens(await run(sql), { expected: 1, what: `${what} probe` })
        return value
    }
}

// Probe ONE database for both durable markers. Every failure shape throws, and
// the caller turns a throw into a refusal reason: that is the whole contract.
// `since` is a watermark this same function returned at an earlier reading; when
// it is given the probe additionally reports what was RAISED between the two.
async function probeDatabase(run, readCount, name, since) {
    const { found, hasSyncHalt } = await readLiveMarkers(run, readCount, name)

    // Nothing recorded from an earlier reading: this call is the reading.
    if (!since) return found

    found.raisedInWindow = await readRaisedInWindow(readCount, name, since, found, hasSyncHalt)
    return found
}

// Count the live halt rows in each optional marker table of `name`, for readLiveMarkers.
async function readHaltCounts(run, readCount, name, { hasSyncHalt, hasSyncState }) {
    const found = { reorgHalt: 0, syncHalt: 0, pendingSyncHalt: 0, pendingRewind: 0, rollbackGuardInvalid: 0 }
    const history = parseReorgHaltHistory(await run(reorgHaltHistorySql(name)),
        `REORG_HALT history probe for ${name}`)
    found.reorgHalt = liveReorgHaltFromHistory(history)
    // sync_halt IS optional: xchain-sync provisions it only where it runs, so an
    // absent table here is a genuine "no such marker", not an unread database.
    if (hasSyncHalt > 0)
        found.syncHalt = await readCount(liveSyncHaltCountSql(name), 'sync_halt marker')
    // A halt whose sync_halt write failed lives only as xchain-sync's sync_state copy,
    // which a restore re-installs as a halt; sync_state is optional for the same reason.
    // It has no id sequence, so it is read live at each reading. MariaDB bootstrap
    // publishing also inspects the captured sync_state bytes. For an indexer publish,
    // the paired decoder is not in the archive and remains a live-only check here.
    if (hasSyncState > 0) {
        found.pendingSyncHalt = await readCount(pendingSyncHaltCountSql(name), 'sync_state halt_pending marker')
        found.pendingRewind = await readCount(pendingRewindCountSql(name), 'sync_state pending_rewind marker')
        found.rollbackGuardInvalid = parseRollbackGuardRows(await run(rollbackGuardStateSql(name)),
            `sync_state rollback_guard probe for ${name}`)
    }
    return found
}

// Read which marker tables exist in `name`, how many live halt rows each holds,
// and the id watermark of each, for probeDatabase.
async function readLiveMarkers(run, readCount, name) {
    // One round trip: which marker tables exist, and how many live rows each has.
    // Counting information_schema rows (rather than querying the table directly)
    // keeps an absent table answerable as a 0 instead of an error; deciding what
    // that 0 means is this function's job below, and it is not always "clean".
    const query = markerTablesSql(name)

    // Three tokens, each 0 or 1: TABLE_SCHEMA + TABLE_NAME is unique in
    // information_schema.TABLES, so any other value means the output is not the
    // answer to the question that was asked. Capping at 1 is what makes
    // `1<TAB>0garbage` a refusal instead of a silent [1, 0] that skips the
    // sync_halt probe entirely.
    const [hasEvents, hasSyncHalt, hasSyncState] = parseCountTokens(await run(query),
        { expected: 3, max: 1, what: `marker-table probe for ${name}` })

    // `events` is not optional on a decoder/indexer database: both provision it
    // unconditionally at startup (each repo's verifyTables creates every
    // src/sql/*.sql table), and it is the only durable home of the REORG_HALT
    // marker. Its absence therefore means the probe did not read the database
    // it was aimed at - a name drift, a wrong host - which is a refusal, not a
    // clean bill of health.
    if (hasEvents === 0)
        throw new Error(`${name} reports no events table, so the REORG_HALT marker could not be read`)

    // Read watermarks before live counts. This order is load-bearing for sync_halt:
    // a clear updates the existing row, so a halt inserted between these reads must
    // either sit above this watermark or be visible to the later live count.
    const watermark = {
        events: await readCount(eventsWatermarkSql(name), `events watermark for ${name}`),
        syncHalt: hasSyncHalt > 0
            ? await readCount(syncHaltWatermarkSql(name), `sync_halt watermark for ${name}`)
            : null
    }
    const found = await readHaltCounts(run, readCount, name, { hasSyncHalt, hasSyncState })
    found.watermark = watermark

    return { found, hasSyncHalt }
}

// Count the halt rows raised in `name` since the watermarks in `since`, for
// probeDatabase. `found` carries the watermarks this reading took.
async function readRaisedInWindow(readCount, name, since, found, hasSyncHalt) {
    // What happened between that reading and this one. A marker RAISED anywhere
    // in the window disqualifies the archive even if it was cleared before this
    // reading, because the --single-transaction snapshot sits inside the window
    // and live state cannot say which side of it the halt landed on. Conservative
    // by construction: a halt raised after the snapshot point also refuses, and
    // publishing nothing beats publishing unverified.
    const raised = { reorgHalt: 0, syncHalt: 0, unreadable: [] }
    const priorEvents = assertWatermark(since.events, `${name}.events`)
    if (priorEvents === null || found.watermark.events < priorEvents) {
        // No recorded watermark, or the sequence went backwards (table recreated,
        // a different database probed): we could not tell, so we refuse.
        raised.unreadable.push(`${name}.events`)
    } else {
        raised.reorgHalt = await readCount(reorgHaltsSinceSql(name, priorEvents),
            `REORG_HALT dump-window probe for ${name}`)
    }
    const priorSyncHalt = assertWatermark(since.syncHalt, `${name}.sync_halt`)
    if (hasSyncHalt === 0) {
        // The table is gone now. If it was there at the earlier reading, something
        // dropped it mid-window and we cannot speak for the rows it held.
        if (priorSyncHalt !== null) raised.unreadable.push(`${name}.sync_halt`)
    } else if (found.watermark.syncHalt < (priorSyncHalt === null ? 0 : priorSyncHalt)) {
        raised.unreadable.push(`${name}.sync_halt`)
    } else {
        // priorSyncHalt null means the table did not exist at the earlier reading,
        // so every row in it now was written inside the window.
        raised.syncHalt = await readCount(
            syncHaltsSinceSql(name, priorSyncHalt === null ? 0 : priorSyncHalt),
            `sync_halt dump-window probe for ${name}`)
    }
    return raised
}

// The authoritative check for a decoder that is up and looks healthy but is
// quietly carrying a stale halt marker, and the one that does not depend on
// the running image being new enough to report the marker on its health
// surface: read the marker rows straight out of the database being dumped - and,
// for an indexer source, out of the paired decoder database that owns REORG_HALT.
async function readHaltMarkers(coin, network, module, deps, since) {
    const run = sqlRunner(coin, network, deps)
    const readCount = countReader(run)
    const cfg = await getDefaultConfig(module, coin, network)
    const dbName = assertDbName(markerDatabaseName(module, cfg, coin, network))

    const markers = await probeDatabase(run, readCount, dbName, since && since.own)

    // An xchain-indexer database structurally CANNOT carry the REORG_HALT marker, so
    // the REORG_HALT count above is a guaranteed zero for an indexer and this backstop had
    // no reach there at all: the indexer writes only REORG and TRAIN_ACTIVATION_HALT
    // rows into its own events table and reads the halt marker out of the DECODER's connection, while
    // the marker row is written solely into the decoder database. The status gate refuses
    // current images' null mirror through stallClass/stallReason, but older images expose
    // neither signal and the published boolean collapses null to false. Their lag is
    // measured against the halted decoder's own frozen height, so it reads 0. Probe
    // the paired decoder database as well, fail-closed: probeDatabase throws on an
    // absent database, an absent events table and an unreadable count alike, and every
    // one of those means we could not tell.
    if (module === XChainService.XCHAIN_INDEXER) {
        const decoderDbName = assertDbName(markerDatabaseName(XChainService.XCHAIN_DECODER, cfg, coin, network))
        let upstream
        try {
            upstream = await probeDatabase(run, readCount, decoderDbName, since && since.upstream)
        } catch (err) {
            // Name the database that actually failed: the caller's wrapper names the
            // GATED module, which would otherwise blame the indexer for the decoder.
            throw new Error(`the paired decoder database ${decoderDbName} could not be probed: ${err && err.message}`)
        }
        markers.upstream = { dbName: decoderDbName, ...upstream }
    }
    return markers
}

// Refusal text for an xchain-sync halt_pending copy found in `where`.
function pendingSyncHaltReason(where) {
    return `${where} carries an xchain-sync halt_pending copy in sync_state (a divergence halt whose ` +
        'sync_halt write never landed): xchain-sync re-installs that halt on every replica that restores ' +
        'this archive. Clear the halt through xchain-sync (POST /halt/clear/<dbType>/<chain>/<network>), which drops ' +
        'the copy, then re-run the publish.'
}

function pendingRewindReason(where) {
    return `${where} carries an unfinished xchain-sync rewind in sync_state. ` +
        'Let xchain-sync finish or resume the rewind, then re-run the publish.'
}

module.exports = {
    pendingSyncHaltReason,
    pendingRewindReason,
    parseCountTokens,
    parseReorgHaltHistory,
    liveReorgHaltFromHistory,
    parseRollbackGuardRows,
    isValidRollbackGuardState,
    isAuditedClear,
    readHaltMarkers
}
