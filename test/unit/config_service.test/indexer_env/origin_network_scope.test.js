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

const proxyquire = require('proxyquire').noPreserveCache()
const { expect, makeServiceWithConfig } = require('../helpers.test')
const { originIndexerNeverCarry, ORIGIN_INDEXER_HOST_VARS } = require('../../../../src/services/config_service/origin_indexer_env')
const { carryContainerEnvWithProvenance, neverCarryNames } = require('../../../../src/services/module_service/carry_container_env')
const { HUB_PASSTHROUGH_ENV } = require('../../../../src/config')

const BASE_NAMES = ['BTC_INDEXER_URL', 'LTC_INDEXER_URL', 'DOGE_INDEXER_URL', 'BTC_INDEXER_API_KEY', 'LTC_INDEXER_API_KEY']
const TOUCHED = ['DOGE_INDEXER_API_KEY', 'DOGE_INDEXER_API_URL', ...BASE_NAMES.flatMap(name => [name, name + '_TESTNET', name + '_MAINNET'])]

async function indexerEnv(configText, coin, network) {
    return makeServiceWithConfig(configText).getDefaultConfig('xchain-indexer', coin, network)
}

function isolateHostEnv() {
    const saved = {}
    beforeEach(function () {
        for (const name of TOUCHED) {
            saved[name] = process.env[name]
            delete process.env[name]
        }
    })
    afterEach(function () {
        for (const name of TOUCHED) {
            if (saved[name] === undefined) delete process.env[name]
            else process.env[name] = saved[name]
        }
    })
}

function plainValueTests() {
    it('hands a host value without a network suffix to a testnet indexer and never to a mainnet one', async function () {
        process.env.BTC_INDEXER_URL = 'http://btc-testnet:3014/'
        process.env.BTC_INDEXER_API_KEY = 'testnet-key'

        const testnet = await indexerEnv('', 'dogecoin', 'testnet')
        const mainnet = await indexerEnv('', 'dogecoin', 'mainnet')

        expect(testnet.BTC_INDEXER_URL).to.equal('http://btc-testnet:3014/')
        expect(testnet.BTC_INDEXER_API_KEY).to.equal('testnet-key')
        expect(mainnet).not.to.have.property('BTC_INDEXER_URL')
        expect(mainnet).not.to.have.property('BTC_INDEXER_API_KEY')
    })

    it('applies the same rule to every origin URL and key name it scopes', async function () {
        for (const name of BASE_NAMES) process.env[name] = 'host-' + name
        for (const coin of ['bitcoin', 'litecoin', 'dogecoin']) {
            const testnet = await indexerEnv('', coin, 'testnet')
            const mainnet = await indexerEnv('', coin, 'mainnet')
            for (const name of BASE_NAMES) {
                expect(testnet[name], coin + ' testnet ' + name).to.equal('host-' + name)
                expect(mainnet, coin + ' mainnet ' + name).not.to.have.property(name)
            }
        }
    })

    it('keeps handing the unscoped host value to a regtest indexer', async function () {
        process.env.BTC_INDEXER_URL = 'http://btc-regtest:3004'
        const regtest = await indexerEnv('', 'dogecoin', 'regtest')
        expect(regtest.BTC_INDEXER_URL).to.equal('http://btc-regtest:3004')
    })

    it('leaves the rollcall rail DOGE key as it was, on every network', async function () {
        process.env.DOGE_INDEXER_API_KEY = 'rollcall-key'
        for (const network of ['testnet', 'mainnet']) {
            const env = await indexerEnv('', 'bitcoin', network)
            expect(env.DOGE_INDEXER_API_KEY, network).to.equal('rollcall-key')
        }
    })
}

function scopedValueTests() {
    it('reads the suffixed host name for the module network and hands it over under the plain name', async function () {
        process.env.BTC_INDEXER_URL_TESTNET = 'http://btc-testnet:3014/'
        process.env.BTC_INDEXER_URL_MAINNET = 'http://btc-mainnet:3004/'
        process.env.LTC_INDEXER_API_KEY_MAINNET = 'mainnet-ltc-key'

        const testnet = await indexerEnv('', 'dogecoin', 'testnet')
        const mainnet = await indexerEnv('', 'dogecoin', 'mainnet')

        expect(testnet.BTC_INDEXER_URL).to.equal('http://btc-testnet:3014/')
        expect(mainnet.BTC_INDEXER_URL).to.equal('http://btc-mainnet:3004/')
        expect(testnet).not.to.have.property('LTC_INDEXER_API_KEY')
        expect(mainnet.LTC_INDEXER_API_KEY).to.equal('mainnet-ltc-key')
        for (const env of [testnet, mainnet]) {
            expect(env).not.to.have.property('BTC_INDEXER_URL_TESTNET')
            expect(env).not.to.have.property('BTC_INDEXER_URL_MAINNET')
        }
    })

    it('lets the suffixed host name outrank the plain one and never reads the other network', async function () {
        process.env.BTC_INDEXER_URL = 'http://btc-plain:3014/'
        process.env.BTC_INDEXER_URL_MAINNET = 'http://btc-mainnet:3004/'

        const testnet = await indexerEnv('', 'dogecoin', 'testnet')
        const mainnet = await indexerEnv('', 'dogecoin', 'mainnet')

        expect(testnet.BTC_INDEXER_URL).to.equal('http://btc-plain:3014/')
        expect(mainnet.BTC_INDEXER_URL).to.equal('http://btc-mainnet:3004/')
    })

    it('lets a line in the coin config file outrank every host value on its own network', async function () {
        process.env.BTC_INDEXER_URL = 'http://btc-plain:3014/'
        process.env.BTC_INDEXER_URL_MAINNET = 'http://btc-mainnet:3004/'

        const mainnet = await indexerEnv(
            'BTC_INDEXER_API_URL=http://btc-file:3004/\nBTC_INDEXER_URL=http://btc-file-url:3004/\n', 'dogecoin', 'mainnet')
        const testnet = await indexerEnv('BTC_INDEXER_URL=http://btc-file-testnet:3014/\n', 'dogecoin', 'testnet')

        expect(mainnet.BTC_INDEXER_API_URL).to.equal('http://btc-file:3004/')
        expect(mainnet.BTC_INDEXER_URL).to.equal('http://btc-file-url:3004/')
        expect(testnet.BTC_INDEXER_URL).to.equal('http://btc-file-testnet:3014/')
    })

    it('refuses a mainnet bitcoin indexer deploy that had only the plain host DOGE URL, and accepts the suffixed one', async function () {
        const wiring = require('../../../../src/services/rollcall_wiring')
        process.env.DOGE_INDEXER_URL = 'http://doge-plain:3114/'
        const plain = await indexerEnv('', 'bitcoin', 'mainnet')
        expect(() => wiring.assertDogeReadWired('xchain-indexer', 'bitcoin', 'mainnet', plain, { env: {} })).to.throw(/no DOGE indexer read/)
        process.env.DOGE_INDEXER_URL_MAINNET = 'http://doge-mainnet:3104/'
        const scoped = await indexerEnv('', 'bitcoin', 'mainnet')
        expect(() => wiring.assertDogeReadWired('xchain-indexer', 'bitcoin', 'mainnet', scoped, { env: {} })).not.to.throw()
        expect(scoped.DOGE_INDEXER_URL).to.equal('http://doge-mainnet:3104/')
    })
}

function freshServices(warn) {
    const services = proxyquire('../../../../src/services/config_service/services', {})
    services.configure({
        config: { INDEXER_GENESIS_ENV: {}, INDEXER_ROLLCALL_ENV: {}, hostEnv: () => ({}) },
        logger: { warn },
        readSecretHostEnv: name => ({ BTC_INDEXER_URL: 'http://secret-host:3014/', LTC_INDEXER_URL: 'http://other:3214/' })[name],
        Network: { MAINNET: 'mainnet', TESTNET: 'testnet', REGTEST: 'regtest' },
        XChainService: { XCHAIN_INDEXER: 'xchain-indexer' }
    })
    return services
}

function skipLogTests() {
    it('logs a skipped plain host value once per name, naming the variable and never the value', function () {
        const lines = []
        const services = freshServices(line => lines.push(line))
        for (let i = 0; i < 3; i++) services.configureIndexerBeforeHubKey({}, 'xchain-indexer', 'mainnet')
        expect(lines).to.have.length(2)
        expect(lines[0]).to.include('BTC_INDEXER_URL_MAINNET')
        expect(lines.join('\n')).not.to.match(/secret-host|other:3214/)
    })

    it('stays silent on testnet and regtest, where the plain value is passed', function () {
        const lines = []
        const services = freshServices(line => lines.push(line))
        for (const network of ['testnet', 'regtest']) {
            const defaults = {}
            services.configureIndexerBeforeHubKey(defaults, 'xchain-indexer', network)
            expect(defaults.BTC_INDEXER_URL, network).to.equal('http://secret-host:3014/')
        }
        expect(lines).to.deep.equal([])
    })
}

function carryTests() {
    it('declares every suffixed host name in the host env view, so a real read cannot throw', function () {
        for (const name of ORIGIN_INDEXER_HOST_VARS) {
            for (const suffix of ['TESTNET', 'MAINNET']) {
                expect(() => void HUB_PASSTHROUGH_ENV[name + '_' + suffix], name + '_' + suffix).not.to.throw()
            }
        }
    })

    it('names the origin variables only for a mainnet indexer when a recreate carries container env', function () {
        expect(originIndexerNeverCarry('xchain-indexer', 'mainnet')).to.deep.equal(ORIGIN_INDEXER_HOST_VARS)
        expect(originIndexerNeverCarry('xchain-indexer', 'testnet')).to.deep.equal([])
        expect(originIndexerNeverCarry('xchain-indexer', 'regtest')).to.deep.equal([])
        expect(originIndexerNeverCarry('xchain-decoder', 'mainnet')).to.deep.equal([])
    })

    it('adds the origin names to the node-derived never-carry list for a mainnet indexer only', function () {
        const derived = ['SHUTDOWN_TIMEOUT_MS', 'HUB_ALLOW_UNAUTHENTICATED', 'HUB_API_KEY_PREVIOUS']
        expect(neverCarryNames('xchain-indexer', 'mainnet')).to.deep.equal([...derived, ...ORIGIN_INDEXER_HOST_VARS])
        expect(neverCarryNames('xchain-indexer', 'testnet')).to.deep.equal(derived)
        expect(neverCarryNames('xchain-hub', null)).to.deep.equal(derived)
    })

    it('does not bring a crossed value back from the old container on a mainnet recreate', async function () {
        const stdout = JSON.stringify(['BTC_INDEXER_URL=http://old-testnet:3014/', 'KEEP=1'])
        const deps = { execFileAsync: async () => ({ stdout }) }
        const options = network => ({
            reuseImage: true, overwriteContainerId: 'old-id', neverCarry: originIndexerNeverCarry('xchain-indexer', network)
        })
        const mainnet = await carryContainerEnvWithProvenance({}, options('mainnet'), deps)
        const testnet = await carryContainerEnvWithProvenance({}, options('testnet'), deps)
        expect(mainnet.env).to.deep.equal({ KEEP: '1' })
        expect(testnet.env).to.deep.equal({ BTC_INDEXER_URL: 'http://old-testnet:3014/', KEEP: '1' })
        const fromFile = await carryContainerEnvWithProvenance({ BTC_INDEXER_URL: 'http://file:3004/' }, options('mainnet'), deps)
        expect(fromFile.env.BTC_INDEXER_URL).to.equal('http://file:3004/')
    })
}

describe('ConfigService indexer origin endpoints stay on their own network', function () {
    isolateHostEnv()
    plainValueTests()
    scopedValueTests()
})

describe('origin indexer host env helpers', function () {
    skipLogTests()
    carryTests()
})
