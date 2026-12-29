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
    NOT_LEADER, pushError, failingPush, refusingHub, loadPrecheck, printed, quiet, restore, run, failure
} = require('./helpers/support')

function toleratedAnswerTests() {
    for (const answer of [
        NOT_LEADER,
        'Consensus timeout for seq 324 (received 1 prepares, 0 commits, need 2)',
        'Consensus abandoned timed-out config seq 9 (received 1 prepares, 0 commits, need 2)',
        'Consensus engine stopped',
        'Consensus: refusing to PROPOSE config change without a deterministic validator snapshot (federated hub); indexer capability snapshot unavailable',
        'Consensus: refusing to apply config change unilaterally over a one-member active-validator snapshot (block 5, federated hub) that does not hold this hub; will retry when the snapshot changes',
        'Cannot propose config seq 12: this hub is not in the chain-effective signer set'
    ]) {
        it(`goes on with a warning when the hub answers "${answer.slice(0, 60)}"`, async function () {
            const { precheck, updateHub, updateExplorer } = loadPrecheck({ updateHub: refusingHub(answer) })
            expect(await run(precheck)).to.equal(true)
            const normal = answer === NOT_LEADER ? 'This is normal when another hub leads. ' : ''
            expect(printed.join('\n')).to.include("refused this node's settings: " + answer + '. ' + normal + 'This command replaces that hub')
            expect(printed.join('\n').includes('another hub leads')).to.equal(answer === NOT_LEADER)
            // The shared containers are still attached after the refused push.
            expect(updateHub.lastCall.args[0]).to.deep.equal({ skipConfigPush: true })
            expect(updateExplorer.calledOnce).to.equal(true)
        })
    }
}

function hubFailureTests() {
    for (const [name, error] of [
        ['a wrong API key', 'There was a problem trying to update a config in the xchain-hub module (last error: http://127.0.0.1:1 → HTTP 401 ERR_BAD_REQUEST). The hub refused this host\'s API key.'],
        ['a forbidden settings key', pushError('Config key "__proto__" is not allowed')],
        ['an over-long value', pushError('Config value for host exceeds max length of 1024 chars')],
        ['a reorg-buffer override the hub rejects', pushError('CapabilitySnapshot: HUB_SNAPSHOT_REORG_BUFFER is 3 but the canonical federation value is 6.')],
        ['an unknown settings blob key', pushError('Unknown config blob key at STAKING.x')],
        ['an unknown answer', pushError('there was an error trying to update a config')],
        ['a hub that is not serving', 'There was a problem trying to update a config in the xchain-hub module (last error: connect ECONNREFUSED)'],
        ['an unattached network', new Error("Couldn't attach shared containers to 1 network(s)")],
        ['a mainnet indexer without a hub source', Object.assign(new Error('REFUSING to run: no complete source'), { code: 'MAINNET_HUB_SOURCE_MISSING' })]
    ]) {
        it(`still stops on ${name}`, async function () {
            const { precheck } = loadPrecheck({ updateHub: failingPush(error) })
            expect(await failure(run(precheck))).to.be.an('error').with.property('message', 'There was an error trying to update the hub module')
        })
    }
}

function otherStopTests() {
    it('still stops when the run does not replace the hub', async function () {
        const { precheck } = loadPrecheck()
        expect(await failure(run(precheck, {}))).to.be.an('error')
    })

    it('still stops when no hub container is registered to be replaced', async function () {
        const { precheck } = loadPrecheck({ hubId: null })
        expect(await failure(run(precheck))).to.be.an('error')
    })

    it('still stops when the explorer fails beside a refusing hub', async function () {
        const { precheck } = loadPrecheck({ updateExplorer: sinon.stub().rejects(new Error('explorer unreachable')) })
        expect(await failure(run(precheck))).to.be.an('error')
        expect(printed.join('\n')).to.include('explorer unreachable')
    })

    it('leaves a mainnet indexer refusal raised while the hub is staged to stop the command', async function () {
        const refusal = Object.assign(new Error('REFUSING to run: no complete source'), { code: 'MAINNET_HUB_SOURCE_MISSING' })
        const { precheck } = loadPrecheck({ installHubModule: sinon.stub().rejects(refusal) })
        expect((await failure(run(precheck))).cause).to.equal(refusal)
    })
}

describe('preCheck(): a hub the run replaces may refuse its settings @regression', function () {
    beforeEach(quiet)
    afterEach(restore)
    toleratedAnswerTests()
    hubFailureTests()
    otherStopTests()
})
