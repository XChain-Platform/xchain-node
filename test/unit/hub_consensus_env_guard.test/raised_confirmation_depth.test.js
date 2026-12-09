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

const sinon = require('sinon')
const { expect } = require('chai')

const { DEFAULT_CONFIRMATIONS } = require('../../../src/coins')
const {
    DRIFT_OVERRIDE_ENV,
    isConsensusEnvKeyHonoredOn,
    describeConsensusEnvSupply,
    findHubConsensusEnvDrift,
    assertNoHubConsensusEnvDrift,
    isHubConsensusEnvDriftError
} = require('../../../src/services/hub_consensus_env_guard')

const KEYS = ['XCHAIN_CONFIRMATIONS_BTC', 'XCHAIN_CONFIRMATIONS_LTC', 'XCHAIN_CONFIRMATIONS_DOGE']

function inspectStub(env) {
    const rows = Object.keys(env).map(key => `${key}=${env[key]}`)
    return sinon.stub().resolves({ stdout: JSON.stringify(rows) + '\n' })
}

function registerScopeTests() {
    it('keeps two-argument scope checks regtest-only', function () {
        for (const key of KEYS) {
            expect(isConsensusEnvKeyHonoredOn(key, 'regtest')).to.equal(true)
            for (const network of ['mainnet', 'testnet', '']) {
                expect(isConsensusEnvKeyHonoredOn(key, network)).to.equal(false)
            }
        }
    })

    it('honors only values above the default on mainnet and testnet', function () {
        for (const key of KEYS) {
            const tick = key.replace('XCHAIN_CONFIRMATIONS_', '')
            const floor = DEFAULT_CONFIRMATIONS[tick]
            for (const network of ['mainnet', 'testnet']) {
                expect(isConsensusEnvKeyHonoredOn(key, network, floor + 1)).to.equal(true)
                for (const value of [floor, floor - 1, 'abc', '0']) {
                    expect(isConsensusEnvKeyHonoredOn(key, network, value)).to.equal(false)
                }
            }
            expect(isConsensusEnvKeyHonoredOn(key, '', floor + 10)).to.equal(false)
        }
    })
}

function registerDriftTests() {
    it('flags a dropped or changed raised depth and accepts the same value', function () {
        const key = KEYS[0]
        const raised = String(DEFAULT_CONFIRMATIONS.BTC + 4)
        for (const network of ['mainnet', 'testnet']) {
            const live = { HUB_NETWORK: network, [key]: raised }
            expect(findHubConsensusEnvDrift({ HUB_NETWORK: network }, live)).to.deep.equal([{ key }])
            expect(findHubConsensusEnvDrift({ ...live }, live)).to.deep.equal([])
            expect(findHubConsensusEnvDrift(
                { HUB_NETWORK: network, [key]: String(DEFAULT_CONFIRMATIONS.BTC + 2) }, live
            )).to.deep.equal([{ key }])
        }
    })

    it('ignores live values at or below the default', function () {
        const key = KEYS[0]
        for (const network of ['mainnet', 'testnet']) {
            for (const value of [DEFAULT_CONFIRMATIONS.BTC, DEFAULT_CONFIRMATIONS.BTC - 1]) {
                const live = { HUB_NETWORK: network, [key]: String(value) }
                expect(findHubConsensusEnvDrift({ HUB_NETWORK: network }, live)).to.deep.equal([])
            }
        }
    })

    it('refuses a raised-depth drop unless the drift override is set', async function () {
        const key = KEYS[0]
        const live = { HUB_NETWORK: 'mainnet', [key]: String(DEFAULT_CONFIRMATIONS.BTC + 4) }
        let thrown = null
        try {
            await assertNoHubConsensusEnvDrift(
                { HUB_NETWORK: 'mainnet' }, { execFileAsync: inspectStub(live), env: {} })
        } catch (err) { thrown = err }
        expect(isHubConsensusEnvDriftError(thrown)).to.equal(true)
        expect(thrown.drift).to.deep.equal([{ key }])

        const drift = await assertNoHubConsensusEnvDrift(
            { HUB_NETWORK: 'mainnet' },
            { execFileAsync: inspectStub(live), env: { [DRIFT_OVERRIDE_ENV]: '1' } })
        expect(drift).to.deep.equal([{ key }])
    })

    it('reports a supplied raised depth without defaulting absent depths', function () {
        const key = KEYS[0]
        const state = describeConsensusEnvSupply({
            HUB_NETWORK: 'mainnet', [key]: String(DEFAULT_CONFIRMATIONS.BTC + 1)
        })
        expect(state.supplied).to.include(key)
        expect(state.defaulted).to.not.include.members(KEYS)
    })
}

describe('raised live-network confirmation depths', function () {
    registerScopeTests()
    registerDriftTests()

    it('guards only CHECKPOINT_CONFIRMATIONS values above the live floor', function () {
        for (const network of ['mainnet', 'testnet']) {
            expect(isConsensusEnvKeyHonoredOn('CHECKPOINT_CONFIRMATIONS', network, 7)).to.equal(true)
            for (const value of [6, 5, '0', 'abc']) {
                expect(isConsensusEnvKeyHonoredOn('CHECKPOINT_CONFIRMATIONS', network, value)).to.equal(false)
            }
            const live = { HUB_NETWORK: network, CHECKPOINT_CONFIRMATIONS: '12' }
            expect(findHubConsensusEnvDrift({ HUB_NETWORK: network }, live))
                .to.deep.equal([{ key: 'CHECKPOINT_CONFIRMATIONS' }])
        }
        expect(isConsensusEnvKeyHonoredOn('CHECKPOINT_CONFIRMATIONS', '', 20)).to.equal(false)
    })

    it('reports a supplied raised checkpoint depth on live networks', function () {
        const state = describeConsensusEnvSupply({
            HUB_NETWORK: 'mainnet', CHECKPOINT_CONFIRMATIONS: '12'
        })
        expect(state.supplied).to.include('CHECKPOINT_CONFIRMATIONS')
        expect(state.defaulted).to.not.include('CHECKPOINT_CONFIRMATIONS')
    })
})
