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
    NOT_LEADER, loadPrecheck, printed, quiet, restore, run, failure, loadStatusService, pushToHub, preCheckOptions,
    timedHub, pushRefusal
} = require('./helpers/support')

describe('CLI dispatch: which commands replace the hub @regression', function () {
    const SIGNALS = ['exit', 'SIGINT', 'SIGTERM']
    let before
    beforeEach(() => { before = SIGNALS.map(ev => process.listeners(ev)) })
    afterEach(() => SIGNALS.forEach((ev, i) => process.listeners(ev)
        .filter(fn => !before[i].includes(fn)).forEach(fn => process.removeListener(ev, fn))))

    for (const argv of [['update'], ['update', 'all'], ['update', 'develop'], ['update', 'xchain-hub'], ['update', 'hub'], ['recreate', 'xchain-hub']]) {
        it(`${argv.join(' ')} replaces it`, async function () {
            expect(await preCheckOptions(argv)).to.deep.equal({ replacesHub: true })
        })
    }

    for (const argv of [
        ['update', 'xchain-explorer'], ['update', 'xchain-sync'], ['update', 'xchain-encoder', 'bitcoin', 'mainnet'],
        ['recreate', 'all'], ['recreate', 'xchain-explorer'], ['install', 'xchain-hub'], ['install', 'all'],
        ['start', 'xchain-hub'], ['restart', 'xchain-hub'], ['stop', 'xchain-hub'], ['uninstall', 'xchain-hub'],
        ['reset', 'xchain-indexer'], ['sync'], ['exec'], ['shell'], ['bootstrap'], ['restore-dump'], ['e2etest'], ['clear-reorg-halt']
    ]) {
        it(`${argv.join(' ')} does not`, async function () {
            expect(await preCheckOptions(argv) || {}).to.not.have.property('replacesHub')
        })
    }
})

describe('the settings push keeps the hub answer for the classifier @regression', function () {
    const REFUSED = 'http://127.0.0.1:1 → hub refused config push → ' + NOT_LEADER

    // Each entry is one attempt: the recorded failure and its HTTP status. The last repeats until the budget ends.
    async function thrownAfter(attempts) {
        let clock = 0, i = 0
        const answer = (connector) => {
            const [message, status] = attempts[Math.min(i++, attempts.length - 1)]
            connector.lastFailures = [message]
            connector.lastFailureStatuses = [status]
            return false
        }
        return pushToHub(answer, { sleep: async () => { clock += 100000 }, now: () => clock }).then(() => null, err => err)
    }

    it('survives a later attempt cut off with no response', async function () {
        const thrown = await thrownAfter([[REFUSED, 200], ['http://127.0.0.1:1 → timeout: no complete response within 9ms', null]])
        expect(pushRefusal.consensusRefusal(thrown)).to.equal(NOT_LEADER)
    })

    it('does not count when the hub then rejects the key', async function () {
        const thrown = await thrownAfter([[REFUSED, 200], ['http://127.0.0.1:1 → HTTP 401 ERR_BAD_REQUEST', 401]])
        expect(pushRefusal.consensusRefusal(thrown)).to.equal(null)
    })

    it('reads the answer the connector itself records', async function () {
        const axios = require('axios')
        const HubConnector = require('../../../../src/services/hub_connector')
        sinon.stub(axios, 'post').resolves({ status: 200, data: { result: { error: NOT_LEADER } } })
        const connector = new HubConnector('127.0.0.1', 1)
        expect(await connector.updateConfig({})).to.equal(false)
        sinon.restore()
        expect(pushRefusal.consensusRefusal(connector.lastFailures.join('; '))).to.equal(NOT_LEADER)
    })
})

describe('the push to a hub about to be replaced does not wait @regression', function () {
    beforeEach(quiet)
    afterEach(restore)

    it('preCheck tries once and takes no time before the warning', async function () {
        const hub = timedHub()
        const { precheck } = loadPrecheck({ updateHub: hub.updateHub })
        expect(await run(precheck)).to.equal(true)
        expect([hub.attempts, hub.clock]).to.deep.equal([1, 0])
        expect(printed.join('\n')).to.include(NOT_LEADER)
    })

    it('keeps the full retries after the replacement', async function () {
        const hub = timedHub()
        pushRefusal.expectHubReplacement('old-hub')
        await loadStatusService(hub.updateHub).statusChanged()
        expect([hub.attempts, hub.clock]).to.deep.equal([60, 177000])
    })

    it('keeps the full retries when the run replaces no hub', async function () {
        const hub = timedHub()
        const { precheck } = loadPrecheck({ updateHub: hub.updateHub })
        expect(await failure(run(precheck, {}))).to.be.an('error')
        expect([hub.attempts, hub.clock]).to.deep.equal([60, 177000])
    })

    it('keeps retrying before the replacement on a failure that is no refusal', async function () {
        const hub = timedHub('connect ECONNREFUSED')
        const { precheck } = loadPrecheck({ updateHub: hub.updateHub })
        expect(await failure(run(precheck))).to.be.an('error')
        expect(hub.attempts).to.equal(60)
    })
})

// Issue 123: a testnet validator no longer in the set. Hub 1.0.13 elects a leader from the
// members only, so such a hub answers every push as not the leader.
describe('update on a hub evicted from the testnet validator set @regression', function () {
    beforeEach(quiet)
    afterEach(restore)

    const answer = 'Not the leader for seq 1183 (leader: ' + '02'.repeat(32) + ')'

    for (const argv of [['update', 'xchain-hub'], ['update', 'all']]) {
        it(`${argv.join(' ')} goes on with a warning at once`, async function () {
            const before = ['exit', 'SIGINT', 'SIGTERM'].map(ev => [ev, process.listeners(ev)])
            const options = await preCheckOptions(argv)
            before.forEach(([ev, kept]) => process.listeners(ev).filter(fn => !kept.includes(fn)).forEach(fn => process.removeListener(ev, fn)))
            const hub = timedHub('hub refused config push → ' + answer)
            const { precheck } = loadPrecheck({ updateHub: hub.updateHub })
            expect(await run(precheck, options)).to.equal(true)
            expect([hub.attempts, hub.clock]).to.deep.equal([1, 0])
            expect(printed.join('\n')).to.include("refused this node's settings: " + answer + '. This is normal when another hub leads.')
        })
    }
})
