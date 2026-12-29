'use strict'

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const config = require('../../config')
const {
    DEFAULT_STOPPED_RESUME_MAX_ATTEMPTS,
    restartBackoffMs,
    restartStampMs
} = require('./restart_state')
const { assertInspectedHubSource } = require('../mainnet_hub_source')
const { getLogger } = require('../../observability/logger')
const logger = getLogger()

function stoppedContainerPolicy() {
    const raw = String(config.XCHAIN_NODE_AUTOHEAL_STOPPED_POLICY || '').trim().toLowerCase()
    if (!raw || raw === 'escalate') return 'escalate'
    if (raw === 'resume') return 'resume'
    logger.warn(`autoheal: unknown XCHAIN_NODE_AUTOHEAL_STOPPED_POLICY=${raw}; using escalate`)
    return 'escalate'
}

function stoppedResumeBlocked(candidate, failure, timing, result, now) {
    const { module, coin, network, containerId, label } = candidate
    if (failure.count >= DEFAULT_STOPPED_RESUME_MAX_ATTEMPTS) {
        result.escalated.push({ module, coin, network, containerId, attempts: failure.count })
        logger.warn(`autoheal: ${label} remains stopped after ${failure.count} resume attempts; investigate`)
        return true
    }
    if (failure.count === 0 || !Number.isFinite(failure.lastAttemptMs)) return false
    const waitMs = restartBackoffMs(failure.count, timing.cooldownMs, timing.ceilingMs)
    if (now - failure.lastAttemptMs >= waitMs) return false
    result.skipped.push({ module, coin, network, containerId, reason: 'inside stopped-container resume backoff' })
    logger.info(`autoheal: ${label} remains stopped inside the ${waitMs}ms resume backoff`)
    return true
}

async function handleAutohealStopped(candidate, state, result, pass, startContainer) {
    const { dryRun, resumeStopped, now, timing, stoppedPolicy } = pass
    const { module, coin, network, containerId, label, status } = candidate
    if (!state.stoppedByAutoheal[containerId]) return null
    if (status && status.State && status.State.Status === 'running') {
        delete state.stoppedByAutoheal[containerId]
        delete state.resumeFailures[containerId]
        return { handled: false, changed: true }
    }
    result.candidates.push({ module, coin, network, containerId })
    if (!resumeStopped && stoppedPolicy !== 'resume') {
        result.escalated.push({ module, coin, network, containerId, attempts: state.restartCount[containerId] || 0 })
        logger.warn(`autoheal: ${label} remains stopped after a restart failed or was interrupted; investigate or rerun with --resume-stopped`)
        return { handled: true, changed: false }
    }
    const saved = state.resumeFailures[containerId]
    const failure = saved && Number.isSafeInteger(saved.count) && saved.count >= 0
        ? saved : { count: 0, lastAttemptMs: null }
    if (!resumeStopped && stoppedResumeBlocked(candidate, failure, timing, result, now)) {
        return { handled: true, changed: false }
    }
    return resumeStoppedContainer(candidate, state, result, { dryRun, now, wallStart: pass.wallStart, failure }, startContainer)
}

// A mainnet indexer created without a complete hub source is not started by a watchdog either.
function assertCandidateHubSource({ module, coin, network, status }) {
    const state = (status && status.State) || {}
    assertInspectedHubSource(['', coin, network, module].join('-'), status && status.Config && status.Config.Env, state.Status === 'running')
}

async function resumeStoppedContainer(candidate, state, result, pass, startContainer) {
    const { module, coin, network, containerId, label } = candidate
    const { dryRun, now, wallStart, failure } = pass
    if (dryRun) {
        logger.info(`autoheal: DRY RUN, would retry starting ${label}`)
        return { handled: true, changed: false }
    }
    try {
        assertCandidateHubSource(candidate)
        await startContainer(containerId)
        delete state.stoppedByAutoheal[containerId]
        delete state.resumeFailures[containerId]
        state.restarts[containerId] = restartStampMs(now, wallStart)
        state.restartCount[containerId] = (state.restartCount[containerId] || 0) + 1
        result.restarted.push({ module, coin, network, containerId })
        logger.info(`autoheal: started ${label} after an earlier restart left it stopped`)
        return { handled: true, changed: true }
    } catch (err) {
        const count = failure.count + 1
        state.resumeFailures[containerId] = { count, lastAttemptMs: restartStampMs(now, wallStart) }
        result.failed.push({ module, coin, network, containerId, reason: String(err) })
        if (count >= DEFAULT_STOPPED_RESUME_MAX_ATTEMPTS) {
            result.escalated.push({ module, coin, network, containerId, attempts: count })
        }
        logger.error(`autoheal: FAILED to start ${label} after an earlier restart left it stopped: ${err}`)
        return { handled: true, changed: true }
    }
}

module.exports = { stoppedContainerPolicy, handleAutohealStopped, assertCandidateHubSource }
