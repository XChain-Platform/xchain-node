'use strict'

// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

// Recreate the database container with a new buffer pool: create its twin and compare the
// two while the server still runs, stop the writers, shut the server down cleanly, swap the
// names, start the twin, and put the old one back if it is not ready. Two servers never
// share the datadir.

const { createRequest, differences, describeChange } = require('./container_spec')
const { preflight } = require('./preflight')
const path = require('path')
const { writeJournal, readJournal, archiveJournal } = require('./operation_journal')
const { startWriters, stopWriters } = require('./writers')
const { waitReady, POLL_MS } = require('./readiness')
const { recoverJournal } = require('./recovery')

const FAILED_STOP_SECONDS = 120
const DISCONNECT_WAIT_MS = 60000
const POOL_ROUNDING_BYTES = 128 * 1024 ** 2
const STEP_BOUNDARIES = [
    'journal-prepared', 'writers-stopped', 'database-stopped', 'old-restart-disabled',
    'old-renamed', 'new-renamed', 'new-started', 'new-ready', 'writers-started'
]
const DEFAULTS = {
    backupMaxAgeMinutes: 120, readyTimeoutSec: 600, dryRun: false,
    acceptWriterExit1: false, onCommit: () => {}, onStep: () => {}
}

function transition(run, phase) {
    run.journal.phase = phase
    run.journal.updatedAt = new Date(run.engine.now()).toISOString()
    writeJournal(run.journalPath, run.journal)
    run.onStep(phase)
}

async function connectionsDrained(run) {
    const deadline = run.engine.now() + DISCONNECT_WAIT_MS
    for (;;) {
        const peers = await run.engine.establishedPeers(run.old.Id)
        if (!peers.length) return true
        if (run.engine.now() >= deadline) {
            run.log('Connections remain after the writers stopped, from: ' + peers.join(', '))
            return false
        }
        await run.engine.sleep(POLL_MS)
    }
}

// 'clean', 'unclean' (stopped, but not by a finished shutdown) or 'running'.
async function stopDatabase(run) {
    const since = new Date(run.engine.now()).toISOString()
    run.log('Stopping the database and waiting for a clean shutdown')
    try {
        await run.engine.stop(run.old.Id, -1)
    } catch (err) {
        run.log('docker stop did not return: ' + err.message)
    }
    const state = (await run.engine.inspect(run.old.Id)).State
    if (state.Running) return 'running'
    const logs = await run.engine.logsSince(run.old.Id, since)
    const clean = state.ExitCode === 0 && !state.OOMKilled && /Shutdown complete/.test(logs)
    return clean ? 'clean' : 'unclean'
}

// Take the replacement out of the way. It must be confirmed stopped before the old one may start.
async function retireReplacement(run) {
    if (!run.newId) return
    await run.engine.setRestartPolicy(run.newId, { Name: 'no' })
    await run.engine.stop(run.newId, FAILED_STOP_SECONDS)
    const state = (await run.engine.inspect(run.newId)).State
    if (state.Running || state.Restarting) throw new Error('the new container is still running')
    await run.engine.rename(run.newId, run.failedName)
    run.log('Kept the unused new container as ' + run.failedName)
}

// Create the replacement under a temporary name and compare it while the old one still serves,
// so a difference the daemon introduces refuses the run before anything stops.
async function createReplacement(run) {
    const { engine, old } = run
    const { body, connects } = createRequest(old, run.size)
    try {
        run.newId = await engine.create(run.candidateName, body)
        for (const [network, endpoint] of connects) await engine.connect(network, run.newId, endpoint)
        const changed = differences(old, await engine.inspect(run.newId), run.size)
        if (changed.length) throw new Error('the new container differs from the old one in: ' + changed.join(', '))
        return null
    } catch (err) {
        await retireReplacement(run).catch((failure) => run.log('MANUAL: ' + failure.message))
        return err.message
    }
}

async function replaceContainer(run) {
    const { engine, old, name, newId: id } = run
    await engine.setRestartPolicy(old.Id, { Name: 'no' })
    transition(run, 'old-restart-disabled')
    await engine.rename(old.Id, run.asideName)
    transition(run, 'old-renamed')
    run.log('Kept the old container as ' + run.asideName)
    await engine.rename(id, name)
    transition(run, 'new-renamed')
    await engine.start(id)
    transition(run, 'new-started')
    await waitReady(run, id)
    const pool = await engine.bufferPoolBytes(id, run.password)
    if (!(Math.abs(pool - run.targetBytes) <= POOL_ROUNDING_BYTES)) {
        throw new Error(`the server reports a buffer pool of ${pool} bytes, not ${run.targetBytes}`)
    }
    const databases = await engine.databases(id, run.password)
    const missing = run.databases.filter((database) => !databases.includes(database))
    if (missing.length) throw new Error('databases missing after the restart: ' + missing.join(', '))
    run.log(`The new server is ready with a buffer pool of ${pool} bytes`)
    transition(run, 'new-ready')
}

function openJournal(run) {
    const mount = run.old.Mounts[0]
    run.journal = {
        version: 1, phase: 'journal-prepared', createdAt: new Date(run.engine.now()).toISOString(),
        old: { id: run.old.Id, name: run.name, asideName: run.asideName },
        replacement: { id: run.newId, name: run.candidateName, activeName: run.name, failedName: run.failedName },
        originalRestartPolicy: run.old.HostConfig.RestartPolicy,
        datadir: { type: mount.Type, source: mount.Source, destination: mount.Destination },
        writers: run.writers.map((writer) => ({ ...writer }))
    }
    transition(run, 'journal-prepared')
}

function refused(run, reason) {
    run.log('REFUSED: ' + reason)
    return { ok: false, rolledBack: false, refusals: [reason] }
}

// The replacement and the journal both exist before anything stops.
async function prepare(run) {
    const difference = await createReplacement(run)
    if (difference) return difference
    try {
        openJournal(run)
        return null
    } catch (err) {
        if (err.code === 'SIMULATED_PROCESS_DEATH') throw err
        await retireReplacement(run).catch((failure) => run.log('MANUAL: ' + failure.message))
        return 'the recovery journal could not be written: ' + err.message
    }
}

async function swap(run) {
    run.log('Stopping the writers')
    if (!(await stopWriters(run))) throw new Error('one or more writers did not stop cleanly')
    if (!(await connectionsDrained(run))) throw new Error('database connections remained after writers stopped')
    transition(run, 'writers-stopped')
    const stopped = await stopDatabase(run)
    if (stopped === 'running') throw new Error('the database is still shutting down')
    if (stopped === 'unclean') throw new Error('the database did not shut down cleanly')
    transition(run, 'database-stopped')
    await replaceContainer(run)
    if (!(await startWriters(run))) throw new Error('one or more writers did not restart')
    transition(run, 'writers-started')
    archiveJournal(run.journalPath, run.engine.now())
}

async function apply(run) {
    run.onCommit()
    const reason = await prepare(run)
    if (reason) return refused(run, reason)
    try {
        await swap(run)
        return { ok: true, rolledBack: false, recovered: false }
    } catch (err) {
        if (err.code === 'SIMULATED_PROCESS_DEATH') throw err
        run.log('The resize was interrupted after mutation began: ' + err.message)
        const settings = { log: run.log, journalPath: run.journalPath, readyTimeoutSec: run.readyTimeoutSec }
        return recoverJournal(run.engine, settings, run.journal)
    }
}

// An unfinished run is put right before anything else; a dry run only says so.
async function resume(engine, settings, pending) {
    if (settings.dryRun) {
        const refusal = `an interrupted resize is pending at phase ${pending.phase}; run without --dry-run to restore ` +
            'the old database and restart its writers'
        settings.log('REFUSED: ' + refusal)
        return { ok: false, rolledBack: false, refusals: [refusal] }
    }
    settings.onCommit()
    settings.log(`Found interrupted database resize at phase ${pending.phase}; restoring its recorded old server and writers`)
    return recoverJournal(engine, settings, pending)
}

async function resizePool(engine, options) {
    const settings = { ...DEFAULTS, ...options }
    const { log } = settings
    settings.journalPath = settings.journalPath || path.join(settings.backupDir, '.db-pool-resize-journal.json')
    const pending = readJournal(settings.journalPath)
    if (pending) return resume(engine, settings, pending)
    const plan = await preflight(engine, settings)
    if (plan.refusals.length) {
        for (const refusal of plan.refusals) log('REFUSED: ' + refusal)
        return { ok: false, rolledBack: false, refusals: plan.refusals }
    }
    if (plan.unchanged) {
        log(`Nothing to do: ${settings.container} already runs a ${settings.size} buffer pool`)
        return { ok: true, rolledBack: false, refusals: [] }
    }
    for (const line of describeChange(plan.database, settings.size)) log(line)
    log('Writers to stop and start: ' + (plan.writers.map((w) => w.name).join(', ') || '(none)'))
    if (settings.dryRun) {
        log('Dry run: nothing was changed')
        return { ok: true, rolledBack: false, refusals: [] }
    }
    const stamp = new Date(engine.now()).toISOString().replace(/[-:]|\.\d+/g, '')
    const result = await apply({
        engine, log, onCommit: settings.onCommit, onStep: settings.onStep, journalPath: settings.journalPath,
        size: settings.size, readyTimeoutSec: settings.readyTimeoutSec,
        acceptWriterExit1: settings.acceptWriterExit1,
        name: settings.container, asideName: `${settings.container}-pre-resize-${stamp}`,
        candidateName: `${settings.container}-new-resize-${stamp}`, failedName: `${settings.container}-failed-resize-${stamp}`, old: plan.database,
        password: plan.password, targetBytes: plan.targetBytes, databases: plan.databases, writers: plan.writers
    })
    return { refusals: [], ...result }
}

module.exports = { resizePool, STEP_BOUNDARIES }
