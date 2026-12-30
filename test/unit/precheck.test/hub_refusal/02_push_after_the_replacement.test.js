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

const { expect } = require('chai')
const sinon = require('sinon')
const {
    NOT_LEADER, pushError, failingPush, refusingHub, loadPrecheck, printed, quiet, restore, run, failure,
    loadStatusService, pushToHub, timedHub, pushRefusal
} = require('./helpers/support')

describe('statusChanged(): the push after the hub was replaced @regression', function () {
    beforeEach(quiet)
    afterEach(restore)

    it('goes on when the new hub refuses again, attaching the shared containers', async function () {
        const updateHub = refusingHub()
        pushRefusal.expectHubReplacement('old-hub')
        await loadStatusService(updateHub).statusChanged()
        expect(updateHub.lastCall.args[0]).to.deep.equal({ skipConfigPush: true })
        expect(printed.join('\n')).to.include(NOT_LEADER)
    })

    it('throws the refusal when the run replaces no hub', async function () {
        expect(await failure(loadStatusService(refusingHub()).statusChanged())).to.equal(pushError(NOT_LEADER))
    })

    it('throws a mainnet indexer refusal even while the hub is being replaced', async function () {
        const refusal = Object.assign(new Error('REFUSING to run'), { code: 'MAINNET_HUB_SOURCE_MISSING' })
        pushRefusal.expectHubReplacement('old-hub')
        expect(await failure(loadStatusService(failingPush(refusal)).statusChanged())).to.equal(refusal)
    })

    it('forgets the refusal once a later push is accepted', async function () {
        pushRefusal.expectHubReplacement('old-hub')
        await loadStatusService(refusingHub()).statusChanged()
        // A call that skips the push, such as for a missing container, accepts nothing.
        await loadStatusService(sinon.stub().resolves()).statusChanged()
        expect(printed.join('\n')).to.not.include("accepted this node's settings")
        await pushToHub(async () => true)
        expect(await pushRefusal.reportUnacceptedSettings(async () => 'new-hub')).to.equal(false)
        expect(printed.join('\n')).to.include("accepted this node's settings")
    })
})

describe('the attach after a tolerated refusal and what it remembers @regression', function () {
    beforeEach(quiet)
    afterEach(restore)

    const attachFails = () => sinon.spy(({ skipConfigPush } = {}) =>
        Promise.reject(skipConfigPush ? new Error('attach failed') : pushError(NOT_LEADER)))

    it('preCheck stops when the shared containers cannot be attached', async function () {
        const { precheck } = loadPrecheck({ updateHub: attachFails() })
        expect(await failure(run(precheck))).to.be.an('error')
        expect(printed.join('\n')).to.include('attach failed')
    })

    it('statusChanged throws when the shared containers cannot be attached', async function () {
        pushRefusal.expectHubReplacement('old-hub')
        expect((await failure(loadStatusService(attachFails()).statusChanged())).message).to.equal('attach failed')
    })

    it('gives the push after the one before the replacement its full retries', async function () {
        const hub = timedHub()
        pushRefusal.expectHubReplacement('old-hub')
        await failure(pushRefusal.pushBeforeReplacement(hub.push))
        expect(hub.attempts).to.equal(1)
        await failure(hub.push())
        expect(hub.attempts).to.equal(61)
    })

    it('keeps the redacted answer for the end of the run', async function () {
        pushRefusal.expectHubReplacement('old-hub')
        pushRefusal.tolerateHubRefusal(pushError(NOT_LEADER), () => 'REDACTED')
        printed.length = 0
        expect(await pushRefusal.reportUnacceptedSettings(async () => 'new-hub')).to.equal(true)
        expect(printed.join('\n')).to.include('Its last answer: REDACTED.').and.not.include(NOT_LEADER)
    })
})
