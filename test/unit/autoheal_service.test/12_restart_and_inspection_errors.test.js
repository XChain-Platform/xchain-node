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

const fs         = require('fs')
const os         = require('os')
const path       = require('path')
const sinon      = require('sinon')
const { expect } = require('chai')
const proxyquire = require('proxyquire').noCallThru()

const NOW = Date.parse('2026-07-21T12:00:00Z')

// Health.Log entry helper: a probe that started `agoMs` before NOW.
function logEntry(agoMs, exitCode) {
    const start = new Date(NOW - agoMs)
    return {
        Start: start.toISOString(),
        End: new Date(start.getTime() + 1000).toISOString(),
        ExitCode: exitCode,
        Output: exitCode === 0 ? 'ok' : 'wget: server returned error'
    }
}

// docker-inspect shape for a container in a given health state. `runState` is
// State.Status and defaults to 'running'; pass 'exited' to model what Docker
// reports for a STOPPED container, whose Health.Status stays frozen at whatever
// it read the moment the container went down.
function inspectStatus(healthStatus, log, runState) {
    return {
        State: {
            Status: runState || 'running',
            Health: { Status: healthStatus, FailingStreak: healthStatus === 'unhealthy' ? 5 : 0, Log: log }
        }
    }
}

// Continuously unhealthy for ~10 minutes (well past the 2min default grace).
function unhealthyPastGrace() {
    return inspectStatus('unhealthy', [logEntry(11 * 60000, 0), logEntry(10 * 60000, 1), logEntry(5 * 60000, 1), logEntry(60000, 1)])
}

function makeStubs() {
    return {
        db: { getAllModuleContainers: sinon.stub().resolves([]), assertReady: sinon.stub() },
        getStatusFromContainer: sinon.stub(),
        stopContainer: sinon.stub().resolves({ stopped: true, seconds: 1, killed: false, exitCode: 0 }),
        startContainer: sinon.stub().resolves(true)
    }
}

function loadService(stubs, restartState = require('../../../src/services/autoheal_service/restart_state.js')) {
    return proxyquire('../../../src/services/autoheal_service', {
        '../state': { db: stubs.db },
        './docker_service': {
            getStatusFromContainer: stubs.getStatusFromContainer,
            stopContainer: stubs.stopContainer,
            startContainer: stubs.startContainer,
            getContainerStopSettings: sinon.stub().resolves(null)
        },
        './autoheal_service/restart_state.js': restartState,
        // Real descriptor table: asserts the actual opt-in flags too.
        './module_service': { SERVICE_HEALTHCHECK: require('../../../src/services/module_service').SERVICE_HEALTHCHECK }
    })
}

function restartErrorHarness() {
    const h = {}
    beforeEach(() => {
        h.stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoheal-test-'))
        process.env.XCHAIN_NODE_AUTOHEAL_STATE_DIR = h.stateDir
        h.stubs = makeStubs()
        h.service = loadService(h.stubs)
        h.logStub = sinon.stub(console, 'log')
    })
    afterEach(() => {
        h.logStub.restore()
        delete process.env.XCHAIN_NODE_AUTOHEAL_STATE_DIR
        delete process.env.XCHAIN_NODE_AUTOHEAL_GRACE_MS
        delete process.env.XCHAIN_NODE_AUTOHEAL_COOLDOWN_MS
        delete process.env.XCHAIN_NODE_AUTOHEAL_STOPPED_POLICY
        fs.rmSync(h.stateDir, { recursive: true, force: true })
    })
    return h
}

function registryRow(module, containerId) {
    return { module, coin: 'bitcoin', network: 'regtest', container_id: containerId }
}

describe('AutohealService', () => {
    const h = restartErrorHarness()

    it('records a failed restart without aborting the pass and reports it', async () => {
        h.stubs.db.getAllModuleContainers.resolves([
            registryRow('xchain-indexer', 'iii'),
            { module: 'xchain-decoder', coin: 'litecoin', network: 'regtest', container_id: 'jjj' }
        ])
        h.stubs.getStatusFromContainer.resolves(unhealthyPastGrace())
        h.stubs.stopContainer.withArgs('iii').rejects(new Error('docker daemon gone'))
        h.stubs.stopContainer.withArgs('jjj').resolves({ stopped: true, seconds: 1, killed: false, exitCode: 0 })

        const result = await h.service.runAutoheal({ now: NOW })

        expect(result.failed).to.have.length(1)
        expect(result.failed[0].containerId).to.equal('iii')
        expect(result.restarted).to.have.length(1)
        expect(result.restarted[0].containerId).to.equal('jjj')
    })

    it('skips a container that cannot be inspected instead of failing the pass', async () => {
        h.stubs.db.getAllModuleContainers.resolves([registryRow('xchain-indexer', 'kkk')])
        h.stubs.getStatusFromContainer.rejects(new Error('No such container'))

        const result = await h.service.runAutoheal({ now: NOW })

        expect(result.skipped[0].reason).to.equal('inspect failed')
        expect(result.failed).to.have.length(0)
    })
})

describe('AutohealService', () => {
    const h = restartErrorHarness()

    it('persists restart intent before stopping and clears it after a successful start', async () => {
        h.stubs.db.getAllModuleContainers.resolves([registryRow('xchain-indexer', 'intent')])
        h.stubs.getStatusFromContainer.resolves(unhealthyPastGrace())
        let markerDuringStop = null
        h.stubs.stopContainer.callsFake(async () => {
            const state = JSON.parse(fs.readFileSync(path.join(h.stateDir, 'autoheal-state.json'), 'utf8'))
            markerDuringStop = state.stoppedByAutoheal.intent
            return { stopped: true, seconds: 1, killed: false, exitCode: 0 }
        })

        const result = await h.service.runAutoheal({ now: NOW })

        expect(result.restarted).to.have.length(1)
        expect(markerDuringStop).to.equal(true)
        const finalState = JSON.parse(fs.readFileSync(path.join(h.stateDir, 'autoheal-state.json'), 'utf8'))
        expect(finalState.stoppedByAutoheal).to.not.have.property('intent')
    })

    it('does not stop a container when restart intent cannot be persisted', async () => {
        h.stubs.db.getAllModuleContainers.resolves([registryRow('xchain-indexer', 'intent-fails')])
        h.stubs.getStatusFromContainer.resolves(unhealthyPastGrace())
        const real = require('../../../src/services/autoheal_service/restart_state.js')
        const writeState = sinon.stub()
        writeState.onFirstCall().throws(new Error('ENOSPC'))
        writeState.callsFake(real.writeState)
        h.service = loadService(h.stubs, { ...real, writeState })

        const result = await h.service.runAutoheal({ now: NOW })

        expect(result.failed[0].reason).to.match(/could not record restart intent.*ENOSPC/)
        expect(h.stubs.stopContainer.called).to.equal(false)
        expect(h.stubs.startContainer.called).to.equal(false)
    })
})

describe('AutohealService', () => {
    const h = restartErrorHarness()

    it('retries only the start after a failed restart left the container stopped', async () => {
        h.stubs.db.getAllModuleContainers.resolves([registryRow('xchain-indexer', 'left-down')])
        h.stubs.getStatusFromContainer.onFirstCall().resolves(unhealthyPastGrace())
        h.stubs.getStatusFromContainer.onSecondCall().resolves(inspectStatus('unhealthy', [], 'exited'))
        h.stubs.startContainer.onFirstCall().rejects(new Error('port is already allocated'))
        h.stubs.startContainer.onSecondCall().resolves(true)

        const failed = await h.service.runAutoheal({ now: NOW })
        const stateAfterFailure = JSON.parse(fs.readFileSync(path.join(h.stateDir, 'autoheal-state.json'), 'utf8'))
        const recovered = await h.service.runAutoheal({ now: NOW + 1000, resumeStopped: true })

        expect(failed.failed).to.have.length(1)
        expect(stateAfterFailure.stoppedByAutoheal['left-down']).to.equal(true)
        expect(h.stubs.stopContainer.calledOnce).to.equal(true)
        expect(h.stubs.startContainer.callCount).to.equal(2)
        expect(recovered.restarted[0].containerId).to.equal('left-down')
        const finalState = JSON.parse(fs.readFileSync(path.join(h.stateDir, 'autoheal-state.json'), 'utf8'))
        expect(finalState.stoppedByAutoheal).to.not.have.property('left-down')
    })

    it('escalates a left-down container without overriding operator intent', async () => {
        h.stubs.db.getAllModuleContainers.resolves([registryRow('xchain-indexer', 'left-down')])
        h.stubs.getStatusFromContainer.onFirstCall().resolves(unhealthyPastGrace())
        h.stubs.getStatusFromContainer.onSecondCall().resolves(inspectStatus('unhealthy', [], 'exited'))
        h.stubs.startContainer.rejects(new Error('port is already allocated'))

        await h.service.runAutoheal({ now: NOW })
        const unattended = await h.service.runAutoheal({ now: NOW + 1000 })
        const state = JSON.parse(fs.readFileSync(path.join(h.stateDir, 'autoheal-state.json'), 'utf8'))

        expect(h.stubs.stopContainer.calledOnce).to.equal(true)
        expect(h.stubs.startContainer.calledOnce).to.equal(true)
        expect(unattended.escalated[0].containerId).to.equal('left-down')
        expect(h.service.autohealExitCode(unattended)).to.equal(2)
        expect(state.stoppedByAutoheal['left-down']).to.equal(true)
    })
})

describe('AutohealService', () => {
    const h = restartErrorHarness()

    it('resumes an autoheal-stopped container when the site opts in', async () => {
        process.env.XCHAIN_NODE_AUTOHEAL_STOPPED_POLICY = 'resume'
        h.stubs.db.getAllModuleContainers.resolves([registryRow('xchain-indexer', 'policy-resume')])
        h.stubs.getStatusFromContainer.resolves(inspectStatus('unhealthy', [], 'exited'))
        fs.writeFileSync(path.join(h.stateDir, 'autoheal-state.json'), JSON.stringify({
            restarts: {}, unhealthySince: {}, restartCount: {},
            stoppedByAutoheal: { 'policy-resume': true }
        }))

        const result = await h.service.runAutoheal({ now: NOW })
        const state = JSON.parse(fs.readFileSync(path.join(h.stateDir, 'autoheal-state.json'), 'utf8'))

        expect(h.stubs.startContainer.calledOnceWith('policy-resume')).to.equal(true)
        expect(result.restarted[0].containerId).to.equal('policy-resume')
        expect(state.stoppedByAutoheal).to.not.have.property('policy-resume')
        expect(state.resumeFailures).to.not.have.property('policy-resume')
    })

    it('backs off failed policy resumes and stops at the retry limit', async () => {
        const nowStub = sinon.stub(Date, 'now').returns(NOW)
        process.env.XCHAIN_NODE_AUTOHEAL_STOPPED_POLICY = 'resume'
        process.env.XCHAIN_NODE_AUTOHEAL_COOLDOWN_MS = '1000'
        h.stubs.db.getAllModuleContainers.resolves([registryRow('xchain-indexer', 'policy-limit')])
        h.stubs.getStatusFromContainer.resolves(inspectStatus('unhealthy', [], 'exited'))
        h.stubs.startContainer.rejects(new Error('port is already allocated'))
        fs.writeFileSync(path.join(h.stateDir, 'autoheal-state.json'), JSON.stringify({
            restarts: {}, unhealthySince: {}, restartCount: {},
            stoppedByAutoheal: { 'policy-limit': true }
        }))

        await h.service.runAutoheal({ now: NOW })
        const held = await h.service.runAutoheal({ now: NOW + 500 })
        await h.service.runAutoheal({ now: NOW + 1000 })
        const limited = await h.service.runAutoheal({ now: NOW + 3000 })
        const afterLimit = await h.service.runAutoheal({ now: NOW + 10000 })
        const state = JSON.parse(fs.readFileSync(path.join(h.stateDir, 'autoheal-state.json'), 'utf8'))
        nowStub.restore()

        expect(held.skipped[0].reason).to.equal('inside stopped-container resume backoff')
        expect(h.stubs.startContainer.callCount).to.equal(3)
        expect(limited.escalated[0]).to.include({ containerId: 'policy-limit', attempts: 3 })
        expect(afterLimit.escalated[0]).to.include({ containerId: 'policy-limit', attempts: 3 })
        expect(state.resumeFailures['policy-limit']).to.deep.equal({ count: 3, lastAttemptMs: NOW + 3000 })
    })
})

describe('AutohealService stopped-container completion stamp', () => {
    const h = restartErrorHarness()

    it('stamps a stopped-container resume when its start finishes', async () => {
        process.env.XCHAIN_NODE_AUTOHEAL_STOPPED_POLICY = 'resume'
        let wallClock = 5000
        const nowStub = sinon.stub(Date, 'now').callsFake(() => wallClock)
        h.stubs.db.getAllModuleContainers.resolves([registryRow('xchain-indexer', 'slow-resume')])
        h.stubs.getStatusFromContainer.resolves(inspectStatus('unhealthy', [], 'exited'))
        h.stubs.startContainer.callsFake(async () => { wallClock += 2500 })
        fs.writeFileSync(path.join(h.stateDir, 'autoheal-state.json'), JSON.stringify({
            restarts: {}, unhealthySince: {}, restartCount: {}, stoppedByAutoheal: { 'slow-resume': true }
        }))
        await h.service.runAutoheal({ now: NOW })
        nowStub.restore()
        const state = JSON.parse(fs.readFileSync(path.join(h.stateDir, 'autoheal-state.json'), 'utf8'))
        expect(state.restarts['slow-resume']).to.equal(NOW + 2500)
    })
})
