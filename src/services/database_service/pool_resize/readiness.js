'use strict'

// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

const POLL_MS = 5000
const CRASH_LOOP_RESTARTS = 3

// Resolve once the server answers as root; throw on a crash loop or when the time is up.
// Restarts the container had before this wait do not count towards a loop.
async function waitReady(run, ref, restartsBefore = 0) {
    const deadline = run.engine.now() + run.readyTimeoutSec * 1000
    for (;;) {
        const container = await run.engine.inspect(ref)
        if (container.RestartCount - restartsBefore >= CRASH_LOOP_RESTARTS) throw new Error('the server is crash looping')
        const up = container.State.Running && !container.State.Restarting
        if (up && await run.engine.ping(ref, run.password)) return
        if (run.engine.now() >= deadline) throw new Error(`the server was not ready within ${run.readyTimeoutSec} s`)
        await run.engine.sleep(POLL_MS)
    }
}

module.exports = { waitReady, POLL_MS }
