/* Copyright © 2025-2026 Dankest, LLC; SPDX-License-Identifier: AGPL-3.0-or-later */
'use strict'

const { assertContainerHasHubSource } = require('../../services/mainnet_hub_source')

let XChainService, failureReason, sleep, db, startContainer, statusChanged, stopContainer, restartModuleContainer, getContainerStopSettings, execFileAsync

function configure(dependencies) {
    ({ XChainService, failureReason, sleep, db, startContainer, statusChanged, stopContainer, restartModuleContainer, getContainerStopSettings, execFileAsync } = dependencies)
}

// The reset's lookup finds each container: by name under --db-container, through the registry otherwise.
function resetContainerLookup(context) {
    return context.findContainer || ((module, coin, network) => db.getModuleContainerStrict(module, coin, network))
}

async function restartResetModules(context) {
    const { coin, modulesToStop, network, stoppedTargets = [] } = context
    const findContainer = resetContainerLookup(context)
    const stoppedIds = new Map(stoppedTargets.map(target => [target.module, target.containerId]))
    console.log(`Restarting ${coin} ${network} services...`)
    // Track restart failures instead of swallowing them: a silent skip here left a wiped stack DOWN (node never restarted, every dependent service crash-looped) while `reset` still reported success.
    // "Not installed" (registry miss) stays a legitimate skip; a failed docker start gets one retry, then is reported loudly at the end.
    const startFailures = []
    for (const module of modulesToStop) {
        let containerId = null
        try {
            containerId = stoppedIds.get(module) || await findContainer(module, coin, network)
        } catch (err) {
            // Strict, like the stop loop: the swallowing read answered null on a SQL error too, so a registry blip here left a just-wiped service DOWN and still reported a clean reset
            // (uuid:846cc40d). Nothing can be undone at this point, so report it with the other start failures rather than aborting.
            startFailures.push({ module, error: `registry lookup failed (${failureReason(err)})` })
            continue
        }
        // A SUCCESSFUL read with no row is "not installed" and stays a skip. Without this check startContainer(null) fails on every branch, and every `reset all` on mainnet/testnet (where the
        // regtest-only miner has no registry row) reports a false failure after the reset actually succeeded (uuid:fd7cc224).
        if (!containerId) continue /* not installed, skip */
        try {
            await assertContainerHasHubSource({ module, coin, network }, containerId, { execFileAsync })
        } catch (err) {
            startFailures.push({ module, error: failureReason(err) })
            continue
        }
        try {
            await startContainer(containerId)
        } catch (firstErr) {
            console.warn(`Failed to start ${module} (${firstErr && firstErr.message}); retrying in 3s...`)
            await sleep(3000)
            try {
                await startContainer(containerId)
            } catch (retryErr) {
                startFailures.push({ module, error: (retryErr && retryErr.message) || String(retryErr) })
            }
        }
    }
    return bounceResetModules({ ...context, startFailures })
}

async function bounceResetModules(context) {
    const { coin, modulesToStop, network, startFailures } = context
    // Workaround for a known race: the decoder + indexer's initial pool connections sometimes lose the connection mid-startup right after a DROP DATABASE / CREATE DATABASE cycle (their inner
    // retry-on-connect helps but doesn't fully cover the case where Node throws before the retry loop is reached). A simple "settle then bounce" of decoder + indexer after the first start pass is
    // empirically deterministic and costs ~5s on the happy path.
    const bounceCandidates = [XChainService.XCHAIN_DECODER, XChainService.XCHAIN_INDEXER]
        .filter((m) => modulesToStop.includes(m))
    const findContainer = resetContainerLookup(context)
    if (bounceCandidates.length > 0) {
        await sleep(5000)
        for (const module of bounceCandidates) {
            // Skip a module the start pass already reported, so one failure is not listed twice.
            if (startFailures.some((f) => f.module === module)) continue
            let containerId = null
            try {
                containerId = await findContainer(module, coin, network)
            } catch (err) {
                // A failed read is not "not installed": the bounce did not happen, so report it like a start failure.
                startFailures.push({ module, error: `registry lookup failed before the post-reset bounce (${failureReason(err)})` })
                continue
            }
            if (!containerId) continue /* not installed, skip */
            // A budgeted stop then a start, enough to re-enter Node's bootstrap with the freshly-created DB ready.
            // A failed restart can leave the wiped service stopped, so it gets the start pass's one retry and is then reported, never swallowed.
            const bounce = () => restartModuleContainer(stopContainer, startContainer, module, coin, network, containerId,
                undefined, getContainerStopSettings)
            try {
                await bounce()
            } catch (firstErr) {
                console.warn(`Failed to restart ${module} (${firstErr && firstErr.message}); retrying in 3s...`)
                await sleep(3000)
                try {
                    await bounce()
                } catch (retryErr) {
                    startFailures.push({ module, error: `post-reset restart failed (${(retryErr && retryErr.message) || String(retryErr)})` })
                }
            }
        }
    }

    // A --db-container stack is not in this CLI's config, so pushing that config would overwrite the hub's and
    // explorer's view of it with the wrong DB hosts.
    if (context.dbContainer) {
        console.log('Skipped the hub and explorer config push: --db-container names a stack outside this CLI\'s config.')
    } else {
        await statusChanged()
    }

    if (startFailures.length > 0) {
        const detail = startFailures.map((f) => `${f.module}: ${f.error}`).join('; ')
        throw new Error(`reset completed but ${startFailures.length} service(s) failed to restart: ${detail}. Correct what is named there, then `
            + (context.dbContainer ? 're-run reset.' : `run \`xchain-node start <service> ${coin} ${network}\` or re-run reset.`))
    }
    return true
}

module.exports = { configure, restartResetModules }
