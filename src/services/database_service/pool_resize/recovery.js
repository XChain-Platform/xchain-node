'use strict'

// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

// Put the recorded old server and writers back after a run that did not finish, whether it
// failed or its process died. The journal stays until every part is confirmed.

const { archiveJournal } = require('./operation_journal')
const { rootPassword } = require('./preflight')
const { startWriters, settleWriters } = require('./writers')
const { waitReady } = require('./readiness')

const FAILED_STOP_SECONDS = 120

function onDatadir(container, datadir) {
    return (container.Mounts || []).some((mount) => mount.Type === datadir.type &&
        mount.Source === datadir.source && mount.Destination === datadir.destination)
}

function displayName(container) {
    return container ? container.Name.replace(/^\//, '') : '(missing)'
}

async function runningDatabaseContainers(engine, journal) {
    return (await engine.runningContainers()).filter((container) => onDatadir(container, journal.datadir))
}

async function logManualState(engine, journal, log, reason) {
    let databases = []
    let databaseStateUnknown = null
    const runningWriters = []
    const stoppedWriters = []
    const unknownWriters = []
    try { databases = await runningDatabaseContainers(engine, journal) } catch (err) { databaseStateUnknown = err.message }
    for (const writer of journal.writers) {
        try {
            const container = await engine.inspect(writer.id)
            ;(container && container.State.Running ? runningWriters : stoppedWriters).push(writer.name)
        } catch { unknownWriters.push(writer.name) }
    }
    log(`MANUAL: recovery stopped: ${reason}. Database containers running: ` +
        `${databaseStateUnknown ? `(state unknown: ${databaseStateUnknown})` : databases.map(displayName).join(', ') || '(none)'}; ` +
        `writers running: ${runningWriters.join(', ') || '(none)'}; writers stopped: ` +
        `${stoppedWriters.join(', ') || '(none)'}; writers with unknown state: ${unknownWriters.join(', ') || '(none)'}`)
}

// Asked even of a replacement that reads as stopped: a start the dead command sent may still be running.
async function retireRecordedReplacement(engine, journal) {
    const replacement = await engine.inspect(journal.replacement.id)
    if (!replacement) return
    await engine.setRestartPolicy(replacement.Id, { Name: 'no' })
    await engine.stop(replacement.Id, FAILED_STOP_SECONDS)
    const stopped = await engine.inspect(replacement.Id)
    if (stopped.State.Running || stopped.State.Restarting) {
        throw new Error(`replacement ${displayName(stopped)} is still running`)
    }
    if (displayName(stopped) === journal.old.name) await engine.rename(stopped.Id, journal.replacement.failedName)
}

async function restoreOldDatabase(engine, journal) {
    let old = await engine.inspect(journal.old.id)
    if (!old) throw new Error(`old database container ${journal.old.id} is missing`)
    const otherRunning = (await runningDatabaseContainers(engine, journal)).filter((container) => container.Id !== old.Id)
    if (otherRunning.length) {
        throw new Error(`another database container is running on the datadir: ${otherRunning.map(displayName).join(', ')}`)
    }
    if (displayName(old) !== journal.old.name) {
        const occupant = await engine.inspect(journal.old.name)
        if (occupant && occupant.Id !== old.Id) throw new Error(`${journal.old.name} is occupied by ${occupant.Id}`)
        await engine.rename(old.Id, journal.old.name)
    }
    // This phase is recorded just before the shutdown request, so the old server may still be shutting
    // down and would exit after being read as running. Stopping it again waits for that to finish.
    if (journal.phase === 'writers-stopped') await engine.stop(old.Id, -1)
    await engine.setRestartPolicy(old.Id, journal.originalRestartPolicy)
    old = await engine.inspect(old.Id)
    if (!old.State.Running) await engine.start(old.Id)
    old = await engine.inspect(old.Id)
    if (!old.State.Running || old.State.Restarting) throw new Error(`old database ${journal.old.name} did not start`)
    return old
}

// Restore the old server, wait until it answers, then start the writers. A server that stays
// unready still gets its writers started, so they connect as soon as it is up.
async function restore(run, journal) {
    const settled = await settleWriters(run)
    await retireRecordedReplacement(run.engine, journal)
    const old = await restoreOldDatabase(run.engine, journal)
    let unready = null
    try {
        await waitReady({ ...run, password: rootPassword(old) }, old.Id, old.RestartCount)
    } catch (err) {
        unready = err
    }
    const started = await startWriters(run)
    if (unready) throw new Error(`old database ${journal.old.name} is not ready: ${unready.message}`)
    if (!settled || !started) throw new Error('one or more writers did not stop and start again')
    const databases = await runningDatabaseContainers(run.engine, journal)
    if (databases.length !== 1 || databases[0].Id !== old.Id) {
        throw new Error(`expected only ${journal.old.name} to run on the datadir`)
    }
}

async function recoverJournal(engine, settings, journal) {
    const run = { engine, log: settings.log, writers: journal.writers, readyTimeoutSec: settings.readyTimeoutSec }
    try {
        await restore(run, journal)
        archiveJournal(settings.journalPath, engine.now())
        settings.log('Recovered the interrupted resize by restoring the old database and every listed writer')
        return { ok: false, rolledBack: true, recovered: true, refusals: [] }
    } catch (err) {
        await logManualState(engine, journal, settings.log, err.message)
        return { ok: false, rolledBack: false, recovered: false, refusals: [] }
    }
}

module.exports = { recoverJournal }
