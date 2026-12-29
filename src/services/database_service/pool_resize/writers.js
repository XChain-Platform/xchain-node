'use strict'

// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

// Stop and start the database's writers in their dependency order.

const { assertInspectedHubSource } = require('../../mainnet_hub_source')

// Writers start in this order and stop in the reverse of it.
const START_ORDER = [/-hub$/, /xchain-sync$/, /xchain-decoder$/, /xchain-indexer$/]
// 143 is SIGTERM's default action, which is how a service with no drain of its own stops.
const EXIT_ON_SIGTERM_DEFAULT = 143

function startRank(writer) {
    const rank = START_ORDER.findIndex((pattern) => pattern.test(writer.name))
    return rank === -1 ? START_ORDER.length : rank
}

// The writers grouped by start rank, last started first.
function stopTiers(writers) {
    const tiers = []
    for (let rank = START_ORDER.length; rank >= 0; rank--) tiers.push(writers.filter((writer) => startRank(writer) === rank))
    return tiers
}

async function startWriters(run) {
    let complete = true
    for (const writer of [...run.writers].sort((a, b) => startRank(a) - startRank(b))) {
        try {
            let container = await run.engine.inspect(writer.id)
            if (!container) throw new Error('container does not exist')
            if (!container.State.Running) {
                assertInspectedHubSource(writer.name, container.Config.Env, false)
                await run.engine.start(writer.id)
                run.log('Started ' + writer.name)
                container = await run.engine.inspect(writer.id)
            }
            if (!container.State.Running || container.State.Restarting) throw new Error('container is not running')
        } catch (err) {
            run.log(`MANUAL: ${writer.name} did not start (${err.message})` +
                (/^MAINNET_HUB_SOURCE/.test(err.code) ? '' : `; run: docker start ${writer.name}`))
            complete = false
        }
    }
    return complete
}

// A drain exits 0, or 143 without one of its own; anything else means work was cut off.
async function stopWriter(run, writer) {
    try {
        await run.engine.stop(writer.id, writer.budget)
        const state = (await run.engine.inspect(writer.id)).State
        const accepted = [0, EXIT_ON_SIGTERM_DEFAULT, ...(run.acceptWriterExit1 ? [1] : [])]
        if (!state.Running && accepted.includes(state.ExitCode)) return true
        run.log(`${writer.name} did not stop cleanly within ${writer.budget} s (exit ${state.ExitCode}); read ` +
            `docker logs ${writer.name}`)
    } catch (err) {
        run.log(`${writer.name} could not be stopped: ${err.message}`)
    }
    return false
}

// Stop one start-order tier at a time and halt at the first unclean stop.
async function stopWriters(run) {
    for (const tier of stopTiers(run.writers)) {
        const clean = await Promise.all(tier.map((writer) => stopWriter(run, writer)))
        if (!clean.every(Boolean)) return false
    }
    return true
}

// A command that died mid-stop leaves the daemon still stopping, so a writer can read as running
// and exit moments later. Asking again waits for that stop before anything is started.
async function settleWriters(run) {
    let settled = true
    for (const tier of stopTiers(run.writers)) {
        await Promise.all(tier.map(async (writer) => {
            try {
                await run.engine.stop(writer.id, writer.budget)
            } catch (err) {
                run.log(`${writer.name} could not be stopped: ${err.message}`)
                settled = false
            }
        }))
    }
    return settled
}

module.exports = { startWriters, stopWriters, settleWriters }
