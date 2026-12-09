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

const sinon      = require('sinon')
const { expect } = require('chai')
// noPreserveCache: the deploy-time hub warnings are said once per loaded module, so each
// case needs its own instance or the first one to warn silences the rest.
const proxyquire = require('proxyquire').noCallThru().noPreserveCache()
const realFs     = require('fs')

const {
    HUB_MODULE_NAME, Coin, Network, XChainService
} = require('../../src/config')
const state = require('../../src/state')
const networks = require('../../src/services/config_service/networks')

// A standalone install is the subject here, so the validator env is stubbed away: read
// from the real filesystem it would hand every case this machine's recorded network and
// its live signing key (the hazard ConfigService.test.js documents at the top).
const NO_VALIDATOR = {
    getValidatorSettings: () => null,
    getValidatorEnv:      () => ({}),
    // The hub config states which validator mode it resolved and from where, so a
    // stub that omits this is not a standalone machine, it is a broken module.
    validatorModeReport:  () => ({ mode: "standalone", dir: "/tmp/test-xchain-config/validator", missing: [] })
}

const NO_DATABASE = {
    getDatabaseContainerId: async () => null
}

// The hub API-key sidecar is a real file on an operator box. Read, it would key the hub
// and skip the keyless declaration one case below asserts, so this describes a host that
// has never run `validator init`.
const FS_WITHOUT_SIDECAR = Object.assign({}, realFs, {
    existsSync: (p) => (String(p).endsWith('hub.local') ? false : realFs.existsSync(p))
})

function makeConfigService(validatorService = NO_VALIDATOR) {
    return proxyquire('../../src/services/config_service', {
        'fs': FS_WITHOUT_SIDECAR,
        './database_service': NO_DATABASE,
        './validator_service': validatorService
    })
}

// One registry row as MariaDbStore.getAllModuleContainers returns them.
function stack(module, coin, network) {
    return { module, coin, network, container_id: 'container-id-fixture' }
}

const HUB_ENV_KEYS = ['HUB_NETWORK', 'BTC_INDEXER_API_URL', 'BTC_INDEXER_URL', 'HUB_API_KEY', 'HUB_ALLOW_UNAUTHENTICATED']
let savedEnv, savedArgv, registry

function prepareHubConfig() {
    savedEnv = {}
    for (const k of HUB_ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k] }
    savedArgv = process.argv
    registry = sinon.stub(state.db, 'getAllModuleContainers').resolves([])
    sinon.stub(console, 'warn')
}

function cleanHubConfig() {
    for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
    }
    process.argv = savedArgv
    sinon.restore()
}

function runningCommand(...args) {
    process.argv = ['/usr/bin/node', '/usr/local/bin/xchain-node', ...args]
}

async function hubConfig(validatorService) {
    return await makeConfigService(validatorService).getDefaultConfig(HUB_MODULE_NAME, null, null)
}

const btcIndexerUrl = (network) =>
    'http://xchain-node-bitcoin-' + network + '-xchain-indexer:3004'

function registerHubNetworkResolutionCases() {
    // The measured defect: a stock `install dogecoin testnet` left the local hub with
    // no HUB_NETWORK at all, so its ingest resolved network '' and refused every
    // on-chain PRICE batch.
    it('takes the network the running install names when no stack is registered yet', async function () {
        runningCommand('install', 'dogecoin', 'testnet')
        const cfg = await hubConfig()
        expect(cfg['HUB_NETWORK']).to.equal('testnet')
        expect(cfg['HUB_ALLOW_UNAUTHENTICATED']).to.equal('true')
        expect(networks.isAutoDeclaredKeylessHubAccess(cfg)).to.equal(true)
    })

    it('prefers the registered stacks over the command tokens', async function () {
        registry.resolves([
            stack(XChainService.XCHAIN_INDEXER, Coin.DOGECOIN, Network.TESTNET),
            stack(XChainService.XCHAIN_DECODER, Coin.DOGECOIN, Network.TESTNET)
        ])
        runningCommand('install', 'litecoin', 'regtest')
        const cfg = await hubConfig()
        expect(cfg['HUB_NETWORK']).to.equal(Network.TESTNET)
    })

    // One hub serves every stack on the host. Guessing a network for a host that runs
    // two mis-gates the ingest rules this value exists to gate, so it stays unset.
    it('leaves HUB_NETWORK unset when the deployment spans two networks', async function () {
        registry.resolves([
            stack(XChainService.XCHAIN_INDEXER, Coin.DOGECOIN, Network.TESTNET),
            stack(XChainService.XCHAIN_INDEXER, Coin.BITCOIN, Network.MAINNET)
        ])
        runningCommand('install', 'dogecoin', 'testnet')
        const cfg = await hubConfig()
        expect(cfg['HUB_NETWORK']).to.equal(undefined)
        expect(cfg['HUB_ALLOW_UNAUTHENTICATED']).to.equal(undefined)
    })

    it('never overrides the operator host env', async function () {
        process.env.HUB_NETWORK = Network.MAINNET
        runningCommand('install', 'dogecoin', 'testnet')
        const cfg = await hubConfig()
        expect(cfg['HUB_NETWORK']).to.equal(Network.MAINNET)
    })
}

function registerMainnetKeylessCases() {
    it('withholds keyless access when an install omits its all-networks argument', async function () {
        runningCommand('install', 'all', 'bitcoin')
        const cfg = await hubConfig()
        expect(cfg['HUB_NETWORK']).to.equal(undefined)
        expect(cfg['HUB_ALLOW_UNAUTHENTICATED']).to.equal(undefined)
    })

    // The final deployment network controls the fail-closed mainnet posture even when
    // the network came from the command rather than the host environment.
    it('does not change the keyless declaration a mainnet install already got', async function () {
        runningCommand('install', 'bitcoin', 'mainnet')
        const cfg = await hubConfig()
        expect(cfg['HUB_NETWORK']).to.equal(Network.MAINNET)
        expect(cfg['HUB_ALLOW_UNAUTHENTICATED']).to.equal(undefined)
    })

    it('withholds keyless access for a registered mainnet stack', async function () {
        registry.resolves([stack(XChainService.XCHAIN_INDEXER, Coin.BITCOIN, Network.MAINNET)])
        const cfg = await hubConfig()
        expect(cfg['HUB_NETWORK']).to.equal(Network.MAINNET)
        expect(cfg['HUB_ALLOW_UNAUTHENTICATED']).to.equal(undefined)
    })

    it('withholds keyless access for a validator-recorded mainnet', async function () {
        const validator = Object.assign({}, NO_VALIDATOR, {
            getValidatorSettings: () => ({ network: Network.MAINNET }),
            getValidatorEnv: () => ({ HUB_NETWORK: Network.MAINNET })
        })
        const cfg = await hubConfig(validator)
        expect(cfg['HUB_NETWORK']).to.equal(Network.MAINNET)
        expect(cfg['HUB_ALLOW_UNAUTHENTICATED']).to.equal(undefined)
    })

    it('preserves an explicit keyless declaration on derived mainnet', async function () {
        process.env.HUB_ALLOW_UNAUTHENTICATED = 'true'
        runningCommand('install', 'bitcoin', 'mainnet')
        const cfg = await hubConfig()
        expect(cfg['HUB_ALLOW_UNAUTHENTICATED']).to.equal('true')
        expect(networks.isAutoDeclaredKeylessHubAccess(cfg)).to.equal(false)
    })
}

function registerHubNetworkCases() {
    registerHubNetworkResolutionCases()
    registerMainnetKeylessCases()
}

function registerHubNetworkSuite() {
    beforeEach(prepareHubConfig)
    afterEach(cleanHubConfig)
    describe('HUB_NETWORK', registerHubNetworkCases)
}

describe('ConfigService hub network and BTC indexer composition', registerHubNetworkSuite)

describe('ConfigService hub network and BTC indexer composition', function () {
    beforeEach(prepareHubConfig)
    afterEach(cleanHubConfig)

    describe('BTC_INDEXER_API_URL', function () {
        it('composes the co-located BTC indexer for the hub network', async function () {
            registry.resolves([
                stack(XChainService.XCHAIN_INDEXER, Coin.BITCOIN, Network.TESTNET),
                stack(XChainService.XCHAIN_INDEXER, Coin.DOGECOIN, Network.TESTNET)
            ])
            runningCommand('install', 'dogecoin', 'testnet')
            const cfg = await hubConfig()
            expect(cfg['BTC_INDEXER_API_URL']).to.equal(btcIndexerUrl(Network.TESTNET))
        })

        // preCheck deploys the shared hub BEFORE the coin stack exists, so a registry-only
        // read would miss the indexer this very command is about to create.
        it('composes the indexer the running install is about to create', async function () {
            runningCommand('install', 'bitcoin', 'testnet')
            const cfg = await hubConfig()
            expect(cfg['BTC_INDEXER_API_URL']).to.equal(btcIndexerUrl(Network.TESTNET))
        })

        it('leaves it empty when this deployment runs no BTC indexer', async function () {
            registry.resolves([stack(XChainService.XCHAIN_INDEXER, Coin.DOGECOIN, Network.TESTNET)])
            runningCommand('install', 'dogecoin', 'testnet')
            const cfg = await hubConfig()
            expect(cfg['BTC_INDEXER_API_URL']).to.equal('')
        })

        // A BTC indexer on another network answers for another chain, so composing it
        // would point the capability reads at the wrong ledger. The hub's own network is
        // declared here, so the case turns on the indexer's network and nothing else.
        it('ignores a BTC indexer installed on a different network', async function () {
            process.env.HUB_NETWORK = Network.TESTNET
            registry.resolves([stack(XChainService.XCHAIN_INDEXER, Coin.BITCOIN, Network.REGTEST)])
            runningCommand('install', 'bitcoin', 'regtest')
            const cfg = await hubConfig()
            expect(cfg['HUB_NETWORK']).to.equal(Network.TESTNET)
            expect(cfg['BTC_INDEXER_API_URL']).to.equal('')
        })
    })
})

function registerBtcIndexerAliasCases() {
    it('accepts the supported BTC_INDEXER_URL alias without a false warning', async function () {
        process.env.BTC_INDEXER_URL = 'remote-btc-source'
        registry.resolves([stack(XChainService.XCHAIN_INDEXER, Coin.DOGECOIN, Network.TESTNET)])
        runningCommand('install', 'dogecoin', 'testnet')
        const cfg = await hubConfig()
        expect(cfg['BTC_INDEXER_URL']).to.equal(process.env.BTC_INDEXER_URL)
        expect(cfg['BTC_INDEXER_API_URL']).to.equal('')
        expect(console.warn.getCalls().some(c => String(c.args[0]).includes('this hub has no BTC indexer'))).to.equal(false)
    })

    it('does not compose a second BTC source over the alias', async function () {
        process.env.BTC_INDEXER_URL = 'remote-btc-source'
        registry.resolves([stack(XChainService.XCHAIN_INDEXER, Coin.BITCOIN, Network.TESTNET)])
        runningCommand('install', 'dogecoin', 'testnet')
        const cfg = await hubConfig()
        expect(cfg['BTC_INDEXER_API_URL']).to.equal('')
        expect(cfg['BTC_INDEXER_URL']).to.equal(process.env.BTC_INDEXER_URL)
    })

    it('warns once by variable name when explicit BTC sources differ', async function () {
        process.env.BTC_INDEXER_API_URL = 'api-secret-value'
        process.env.BTC_INDEXER_URL = 'url-secret-value'
        runningCommand('install', 'dogecoin', 'testnet')
        const cs = makeConfigService()
        for (let i = 0; i < 3; i++) await cs.getDefaultConfig(HUB_MODULE_NAME, null, null)
        const warnings = console.warn.getCalls().map(c => String(c.args[0]))
            .filter(w => w.includes('BTC_INDEXER_URL_MISMATCH') || w.includes('differs from BTC_INDEXER_URL'))
        expect(warnings).to.have.length(1)
        expect(warnings[0]).to.include('BTC_INDEXER_API_URL').and.include('BTC_INDEXER_URL')
        expect(warnings[0]).not.to.include('api-secret-value').and.not.include('url-secret-value')
    })
}

function registerBtcIndexerWarningCases() {
    // The hub that cannot read a capability snapshot records every on-chain PRICE
    // batch invalid, silently, for the life of the deployment. Saying so at deploy
    // time is the only place an operator sees it before their mirror never fills.
    it('warns, naming the consequence, when nothing can be composed', async function () {
        registry.resolves([stack(XChainService.XCHAIN_INDEXER, Coin.DOGECOIN, Network.TESTNET)])
        runningCommand('install', 'dogecoin', 'testnet')
        await hubConfig()
        const warnings = console.warn.getCalls().map(c => String(c.args[0]))
        expect(warnings.some(w => w.includes('BTC_INDEXER_API_URL')
            && w.includes('insufficient signer stake'))).to.equal(true)
    })

    // One command composes the hub config many times (measured: 21 on one install),
    // and a warning printed twenty-one times is a warning nobody reads.
    it('says it once however often the config is composed', async function () {
        registry.resolves([stack(XChainService.XCHAIN_INDEXER, Coin.DOGECOIN, Network.TESTNET)])
        runningCommand('install', 'dogecoin', 'testnet')
        const cs = makeConfigService()
        for (let i = 0; i < 5; i++) await cs.getDefaultConfig(HUB_MODULE_NAME, null, null)
        const warnings = console.warn.getCalls()
            .map(c => String(c.args[0]))
            .filter(w => w.includes('this hub has no BTC indexer'))
        expect(warnings.length).to.equal(1)
    })
}

function registerBtcIndexerSourceCases() {
    it('never overrides the operator host env', async function () {
        process.env.BTC_INDEXER_API_URL = 'http://btc-indexer.fixture.invalid:3004'
        registry.resolves([stack(XChainService.XCHAIN_INDEXER, Coin.BITCOIN, Network.TESTNET)])
        runningCommand('install', 'dogecoin', 'testnet')
        const cfg = await hubConfig()
        expect(cfg['BTC_INDEXER_API_URL']).to.equal('http://btc-indexer.fixture.invalid:3004')
    })

    registerBtcIndexerAliasCases()
    registerBtcIndexerWarningCases()
}

function registerBtcIndexerSourceSuite() {
    beforeEach(prepareHubConfig)
    afterEach(cleanHubConfig)
    describe('BTC_INDEXER_API_URL', registerBtcIndexerSourceCases)
}

describe('ConfigService hub network and BTC indexer composition', registerBtcIndexerSourceSuite)

// A validator host declares the network `validator init` recorded, and the host env's value
// still wins. The stub reproduces getValidatorEnv's own rule for that, so the composed
// indexer URLs are checked against the network the container will actually declare.
function validatorRecording(network) {
    return {
        getValidatorSettings: () => ({ enabled: true, network }),
        getValidatorEnv: () => (process.env.HUB_NETWORK ? {} : { HUB_NETWORK: network }),
        validatorModeReport: () => ({ mode: 'validator', dir: '/tmp/test-xchain-config/validator', missing: [] })
    }
}

describe('ConfigService hub network on a validator host', function () {
    beforeEach(prepareHubConfig)
    afterEach(cleanHubConfig)

    const dogeIndexerUrl = (network) => 'http://xchain-node-dogecoin-' + network + '-xchain-indexer:3004'
    const ambiguityWarnings = () => console.warn.getCalls()
        .map(c => String(c.args[0])).filter(w => w.includes('cannot derive one network'))

    it('composes the indexer URLs for the recorded network when the stacks span two networks', async function () {
        registry.resolves([
            stack(XChainService.XCHAIN_INDEXER, Coin.BITCOIN, Network.TESTNET),
            stack(XChainService.XCHAIN_INDEXER, Coin.DOGECOIN, Network.TESTNET),
            stack(XChainService.XCHAIN_INDEXER, Coin.BITCOIN, Network.REGTEST)
        ])
        runningCommand('update', 'xchain-hub')
        const cfg = await hubConfig(validatorRecording(Network.TESTNET))
        expect(cfg['HUB_NETWORK']).to.equal(Network.TESTNET)
        expect(cfg['BTC_INDEXER_API_URL']).to.equal(btcIndexerUrl(Network.TESTNET))
        expect(cfg['DOGE_INDEXER_URL']).to.equal(dogeIndexerUrl(Network.TESTNET))
        expect(ambiguityWarnings()).to.have.length(0)
    })

    it('does not compose a BTC URL from an indexer on a network other than the recorded one', async function () {
        registry.resolves([stack(XChainService.XCHAIN_INDEXER, Coin.BITCOIN, Network.REGTEST)])
        runningCommand('update', 'xchain-hub')
        const cfg = await hubConfig(validatorRecording(Network.TESTNET))
        expect(cfg['HUB_NETWORK']).to.equal(Network.TESTNET)
        expect(cfg['BTC_INDEXER_API_URL']).to.equal('')
    })

    it('lets the host env network win over the recorded one', async function () {
        process.env.HUB_NETWORK = Network.REGTEST
        registry.resolves([stack(XChainService.XCHAIN_INDEXER, Coin.BITCOIN, Network.REGTEST)])
        runningCommand('update', 'xchain-hub')
        const cfg = await hubConfig(validatorRecording(Network.TESTNET))
        expect(cfg['HUB_NETWORK']).to.equal(Network.REGTEST)
        expect(cfg['BTC_INDEXER_API_URL']).to.equal(btcIndexerUrl(Network.REGTEST))
    })

    it('still declares a recorded value outside the known networks, so the hub refuses it', async function () {
        registry.resolves([stack(XChainService.XCHAIN_INDEXER, Coin.BITCOIN, Network.TESTNET)])
        runningCommand('update', 'xchain-hub')
        const cfg = await hubConfig(validatorRecording('testnett'))
        expect(cfg['HUB_NETWORK']).to.equal('testnett')
    })
})
