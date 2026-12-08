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

const sinon       = require('sinon')
const { expect }  = require('chai')
const { Command } = require('commander')

const { registerValidatorCommands } = require('../../../src/cli/output')
const { indexerCoverage } = require('../../../src/validator/indexer_coverage')

const URL_FIXTURE = 'fixture-indexer-url-value'
const KEY_FIXTURE = 'fixture-secret-api-key'

function statusDeps(env, registeredStacks = []) {
    return {
        getValidatorSettings: () => ({
            enabled: true,
            pubkey: '02validator',
            network: 'testnet',
            P2P_VALIDATOR_ADDR: 'fixture-validator-address',
            SEED_NODES: [],
            capabilities: ['cross_chain']
        }),
        isInitialized: () => true,
        describeCapabilityConfigPath: () => null,
        readWallets: () => null,
        publicWalletInfo: () => null,
        getSignerHostDir: () => null,
        COIN_NETWORKS: { testnet: { stakeCoin: 'tBTC', dogeCoin: 'tDOGE' } },
        WALLETS_FILE: '/fixture/wallets.json',
        getRollcallStatus: async () => ({ doge: null, broadcast: null, absences: null }),
        getRegisteredCoinStacks: async () => registeredStacks,
        config: {
            hostEnv: () => env,
            XChainService: { XCHAIN_INDEXER: 'xchain-indexer' }
        }
    }
}

async function validatorStatusOutput(env, registeredStacks = []) {
    const lines = []
    sinon.stub(console, 'log').callsFake(line => lines.push(String(line === undefined ? '' : line)))
    sinon.stub(process, 'exit')
    const program = new Command()
    program.exitOverride()
    registerValidatorCommands(program, statusDeps(env, registeredStacks))
    await program.parseAsync(['validator', 'status'], { from: 'user' })
    return lines.join('\n')
}

async function reportsMissingLtcAndDoge() {
    const output = await validatorStatusOutput({ BTC_INDEXER_API_URL: URL_FIXTURE })

    expect(output).to.include('indexers per origin coin')
    expect(output).to.include('abstains on bridge and policy rounds for LTC-origin transfers')
    expect(output).to.include('abstains on bridge and policy rounds for DOGE-origin transfers')
    expect(output).to.not.include('abstains on bridge and policy rounds for BTC-origin transfers')
}

async function reportsAllOriginUrlsConfigured() {
    const output = await validatorStatusOutput({
        BTC_INDEXER_API_URL: URL_FIXTURE,
        LTC_INDEXER_URL: URL_FIXTURE + '/ltc',
        DOGE_INDEXER_URL: URL_FIXTURE + '/doge'
    })

    expect(output).to.include('BTC: configured (env)')
    expect(output).to.include('LTC: configured (env)')
    expect(output).to.include('DOGE: configured (env)')
    expect(output).to.not.include('WARNING: no')
}

async function reportsColocatedLtcIndexer() {
    const output = await validatorStatusOutput({
        BTC_INDEXER_URL: URL_FIXTURE,
        DOGE_INDEXER_API_URL: URL_FIXTURE + '/doge'
    }, [{ coin: 'litecoin', network: 'testnet', module: 'xchain-indexer' }])

    expect(output).to.include('LTC: configured (colocated)')
    expect(output).to.not.include('abstains on bridge and policy rounds for LTC-origin transfers')
}

function matchesHubPrecedence() {
    const stacks = ['bitcoin', 'litecoin', 'dogecoin'].map(coin => ({
        coin, network: 'testnet', module: 'xchain-indexer'
    }))
    const coverage = indexerCoverage({
        BTC_INDEXER_URL: URL_FIXTURE,
        LTC_INDEXER_URL: URL_FIXTURE,
        DOGE_INDEXER_URL: URL_FIXTURE
    }, stacks, 'testnet')

    expect(coverage).to.deep.equal([
        { coin: 'BTC', configured: true, source: 'env' },
        { coin: 'LTC', configured: true, source: 'colocated' },
        { coin: 'DOGE', configured: true, source: 'colocated' }
    ])
}

async function hidesIndexerCredentials() {
    const output = await validatorStatusOutput({
        BTC_INDEXER_API_URL: URL_FIXTURE,
        BTC_INDEXER_API_KEY: KEY_FIXTURE,
        LTC_INDEXER_URL: URL_FIXTURE + '/ltc',
        LTC_INDEXER_API_KEY: KEY_FIXTURE + '-ltc',
        DOGE_INDEXER_URL: URL_FIXTURE + '/doge',
        DOGE_INDEXER_API_KEY: KEY_FIXTURE + '-doge'
    })

    expect(output).to.not.include(URL_FIXTURE)
    expect(output).to.not.include(KEY_FIXTURE)
}

function validatorStatusIndexerCoverageTests() {
    afterEach(function () { sinon.restore() })
    it('names LTC and DOGE when only the BTC indexer URL is configured', reportsMissingLtcAndDoge)
    it('prints no missing-indexer warning when all three origin URLs are configured', reportsAllOriginUrlsConfigured)
    it('counts a registered co-located LTC indexer stack as configured', reportsColocatedLtcIndexer)
    it('matches the hub precedence when env URLs and co-located stacks overlap', matchesHubPrecedence)
    it('never prints configured URL or API key values', hidesIndexerCredentials)
}

describe('validator status indexer coverage', validatorStatusIndexerCoverageTests)
