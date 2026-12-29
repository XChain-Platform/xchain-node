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
 *********************************************************************
 * push_refusal.js - A refused settings push from a hub the run replaces.
 *
 * `update xchain-hub` is what repairs a hub that cannot commit settings, so
 * that refusal must not stop it. Everything else the push can fail on still does.
 ********************************************************************/

'use strict'

const { getLogger } = require('../../observability/logger')
const logger = getLogger()
const { HUB_MODULE_NAME } = require('../../config')

// Marks, in a failed push, the text a hub answered with.
const HUB_REFUSAL_PREFIX = 'hub refused config push → '
const TRANSPORT_HINT = '; if this is a connection failure'

// The hub answers a refusal with text and no code, so these are its own messages for
// "this hub could not get the settings agreed". Any other answer stops the command.
const CONSENSUS_REFUSALS = [
    /^Not the leader for seq \d+/,
    /^Consensus timeout for seq \d+/,
    /^Consensus abandoned timed-out config seq \d+/,
    /^Consensus engine stopped/,
    /^Consensus: refusing to PROPOSE config change without a deterministic validator snapshot/,
    /^Consensus: refusing to apply config change unilaterally over /,
    /^Cannot propose config seq \d+: this hub is not in the chain-effective signer set/
]

// Set only while the running command replaces the registered hub container.
let allowance = null

// What the run did to each service, for the closing line. Kept apart from the allowance,
// because an indexer can be stopped before the settings are first sent.
const CHANGED = 'Changed by this run', HALF = 'Failed, and may be changed part way'
const STOPPED = 'Stopped by this run and not started again', LEFT = 'Left as it was'
const touched = new Map()

function serviceName({ module, coin, network }) {
    return coin ? `${module} (${coin} ${network})` : module
}

// The latest word on a service is listed last.
function note(name, state) {
    touched.delete(name)
    touched.set(name, state)
}

function noteStopped(service) {
    note(serviceName(service), STOPPED)
}

function noteFailed(name, err) {
    const stopped = touched.get(name) === STOPPED
    // Refused for its hub source, before its container was touched.
    const refused = Boolean(err && String(err.code).startsWith('MAINNET_HUB_SOURCE_'))
    if (refused) return stopped || note(name, LEFT)
    touched.delete(name)
    note(stopped ? name + ', stopped by this run before that' : name, HALF)
}

function describeTouched() {
    return [CHANGED, HALF, STOPPED, LEFT].map(kind => {
        const names = [...touched].filter(([, state]) => state === kind).map(([name]) => name)
        return names.length ? kind + ': ' + names.join(', ') + '. ' : ''
    }).join('')
}

function consensusRefusal(err) {
    const text = String((err && err.message) || err || '')
    const at = text.indexOf(HUB_REFUSAL_PREFIX)
    if (at < 0) return null
    const answer = text.slice(at + HUB_REFUSAL_PREFIX.length).split(TRANSPORT_HINT)[0]
    return CONSENSUS_REFUSALS.some(pattern => pattern.test(answer)) ? answer : null
}

function expectHubReplacement(hubContainerId) {
    if (!hubContainerId) touched.clear()
    allowance = hubContainerId
        ? { replacedId: hubContainerId, refusal: null, beforeReplacement: false, retriesSpent: false, ended: false }
        : null
}

// Push to the hub that is about to be replaced: its refusal ends the push at once.
async function pushBeforeReplacement(push) {
    if (!allowance) return push()
    allowance.beforeReplacement = true
    try { return await push() } finally { allowance.beforeReplacement = false }
}

// Retry neither a hub about to be replaced nor one that refused through every retry already.
function refusalEndsPush(err) {
    return Boolean(allowance && (allowance.beforeReplacement || allowance.retriesSpent) && consensusRefusal(err))
}

// Call when a push gave up after its normal retries, with the hub's last answer.
function noteRetriesSpent(refusal) {
    if (allowance && !allowance.beforeReplacement && consensusRefusal(refusal)) allowance.retriesSpent = true
}

// Undefined when the registry cannot say which hub is installed now.
async function hubWasReplaced(currentHubId) {
    let hubId = null
    try { hubId = await currentHubId() } catch { /* unknown */ }
    return hubId ? hubId !== allowance.replacedId : undefined
}

// End the leniency before another service is rebuilt against a hub that was not replaced.
async function endUnlessReplaced(currentHubId) {
    if (allowance.ended || await hubWasReplaced(currentHubId)) return
    allowance.ended = true
    if (allowance.refusal) {
        throw new Error("The xchain-hub was not replaced and has not accepted this node's settings, " +
            'so no further service is rebuilt')
    }
}

/**
 * Rebuild one service, keeping count of what the run changed.
 *
 * @param {{module: string, coin: string, network: string}} service
 * @param {() => Promise<string|null>} currentHubId
 * @param {() => Promise<*>} rebuild resolves false when it changed nothing
 */
async function rebuildService(service, currentHubId, rebuild) {
    if (!allowance) return rebuild()
    if (service.module !== HUB_MODULE_NAME) await endUnlessReplaced(currentHubId)
    const name = serviceName(service)
    try {
        const result = await rebuild()
        if (result !== false) note(name, CHANGED)
        return result
    } catch (err) {
        noteFailed(name, err)
        throw err
    }
}

// True when the failed push is one this run may go on from; remembers it for the end.
function tolerateHubRefusal(err, redact = text => text) {
    const answer = allowance && !allowance.ended && consensusRefusal(err)
    if (!answer) return false
    const first = !allowance.refusal
    allowance.refusal = redact(answer)
    // A healthy follower gives this answer too.
    const follower = answer.startsWith('Not the leader') ? 'This is normal when another hub leads. ' : ''
    logger.warn("Warning: the xchain-hub refused this node's settings: " + allowance.refusal + ". " + (first
        ? follower + 'This command replaces that hub, so it goes on. The settings are sent again to the new hub, and the end ' +
          'of this run says if they are still not accepted. Afterwards check `xchain-node ps` and `docker logs` on ' +
          'the xchain-hub container.'
        : 'Going on; this is repeated at the end of the run.'))
    return true
}

function noteHubAccepted() {
    if (!allowance || !allowance.refusal) return
    allowance.refusal = null
    logger.info("The xchain-hub accepted this node's settings.")
}

/**
 * Say at the end of the run that the settings are still not accepted.
 *
 * @param {() => Promise<string|null>} currentHubId
 * @returns {Promise<boolean>} true when the command must not report success
 */
async function reportUnacceptedSettings(currentHubId) {
    if (!allowance || !allowance.refusal) return false
    const replaced = await hubWasReplaced(currentHubId)
    logger.error("Warning: the xchain-hub has not accepted this node's settings. Its last answer: " + allowance.refusal + '. ' +
        (replaced === undefined
            ? 'This run could not confirm that the hub container was replaced. '
            : replaced
                ? 'The hub container was replaced. '
                : 'The hub container was NOT replaced, so this run did not repair it. ') +
        describeTouched() +
        'Check `docker logs` on the xchain-hub container and that this node is still in the validator set, then run ' +
        '`xchain-node update xchain-hub` to send the settings again. Exit status is 1 because they were not accepted.')
    return true
}

module.exports = {
    HUB_REFUSAL_PREFIX, consensusRefusal, expectHubReplacement, pushBeforeReplacement, refusalEndsPush,
    tolerateHubRefusal, noteHubAccepted, noteRetriesSpent, noteStopped, rebuildService,
    reportUnacceptedSettings
}
