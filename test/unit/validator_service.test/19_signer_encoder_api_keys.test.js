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
const vm = require('vm')
const path = require('path')
const proxyquire = require('proxyquire').noCallThru()
const { configStub } = require('../../helpers/config_stub')
const { SIGNER_TEMPLATE } = require('../../../src/services/validator_service/signer')

const FAKE_CONFIG_DIR = '/tmp/test-xchain-config'
const FAKE_SIGNER_ENV = path.join(FAKE_CONFIG_DIR, 'validator', 'signer', '.env')
const KEYS = { BTC: 'btc-fixture-key', LTC: 'ltc-fixture-key', DOGE: 'doge-fixture-key' }

function makeFs() {
    return {
        existsSync: sinon.stub().returns(false), readFileSync: sinon.stub().returns('{}'),
        writeFileSync: sinon.stub(), mkdirSync: sinon.stub(), chmodSync: sinon.stub(),
        lstatSync: sinon.stub().throws(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })),
        renameSync: sinon.stub(), readdirSync: sinon.stub().returns(['capabilities.json'])
    }
}

async function initWith(overrides) {
    const fs = makeFs()
    const vs = proxyquire('../../../src/services/validator_service', {
        'fs': fs,
        './config_service': {
            ensureHubApiKey: sinon.stub().resolves({ path: '/tmp/hub.local', generated: true }),
            readHubApiKey: sinon.stub().resolves({ path: '/tmp/hub.local', present: false })
        },
        '../config': configStub({ configDir: FAKE_CONFIG_DIR, ...overrides })
    })
    await vs.initValidator({ network: 'mainnet' })
    return fs.writeFileSync.getCalls().find(c => c.args[0] === FAKE_SIGNER_ENV).args[1]
}

function runSigner(env) {
    const sdkOptions = []
    const mod = { exports: {} }
    const stubs = {
        'dotenv': { config: () => ({}) },
        '@dankest-llc/xchain-sdk': { XChainSDK: function (options) { sdkOptions.push(options) } },
        '@dankest-llc/xchain-sdk/src/carrier/reconcile_encoded.js': { reconcileEncoded: () => ({}) },
        '@dankest-llc/xchain-sdk/src/carrier/reconcile_encoded/script_matching.js': {
            psbtPrevouts: () => [], scriptForAddress: () => null, takeMatch: () => false },
        '@dankest-llc/xchain-sdk/src/carrier/bind_action_carrier.js': {
            assertCarrierBinding: () => {}, assertPhaseFundingBound: () => {} },
        '@dankest-llc/xchain-sdk/src/carrier/bind_reveal_inputs.js': { assertRevealInputsBound: () => {} },
        '@dankest-llc/xchain-sdk/src/protocol/networks.js': { getNetwork: () => ({}) }
    }
    vm.runInNewContext(SIGNER_TEMPLATE, {
        require: id => { if (id in stubs) return stubs[id]; return require(id) },
        module: mod, exports: mod.exports, __dirname: '/tmp/signer', console, Buffer,
        Number, String, Error, Promise, Object, BigInt,
        process: { env: { DOGE_NETWORK: 'dogecoin-mainnet', DOGE_WIF: 'wif-fixture',
            DOGE_ADDRESS: 'addr-fixture', DOGE_ENCODER_URL: 'http://encoder.invalid', ...env } }
    }, { filename: 'signer.js' })
    return sdkOptions
}

describe('ValidatorService encoder API keys', function () {
    describe('signer .env written by init', function () {
        it('carries each per-coin encoder key the host config holds', async function () {
            const env = await initWith({
                BTC_ENCODER_API_KEY: KEYS.BTC, LTC_ENCODER_API_KEY: KEYS.LTC, DOGE_ENCODER_API_KEY: KEYS.DOGE })
            for (const coin of Object.keys(KEYS)) {
                expect(env, coin).to.include(coin + '_ENCODER_API_KEY=' + KEYS[coin])
            }
        })

        it('writes no key line for a coin whose key is unset or empty', async function () {
            const env = await initWith({
                BTC_ENCODER_API_KEY: undefined, LTC_ENCODER_API_KEY: '', DOGE_ENCODER_API_KEY: undefined })
            expect(env).to.not.include('ENCODER_API_KEY')
        })

        it('never prints a key value to the console during init', async function () {
            const spies = ['log', 'info', 'warn', 'error'].map(name => sinon.stub(console, name))
            try {
                await initWith({ BTC_ENCODER_API_KEY: KEYS.BTC, LTC_ENCODER_API_KEY: KEYS.LTC,
                    DOGE_ENCODER_API_KEY: KEYS.DOGE })
                const printed = JSON.stringify(spies.flatMap(spy => spy.getCalls().map(c => c.args)))
                for (const value of Object.values(KEYS)) expect(printed).to.not.include(value)
            } finally { spies.forEach(spy => spy.restore()) }
        })
    })

    describe('emitted signer', function () {
        it('presents the DOGE encoder key to the SDK when it is set', function () {
            const options = runSigner({ DOGE_ENCODER_API_KEY: KEYS.DOGE })
            expect(options).to.have.length(1)
            expect(options[0].encoderApiKey).to.equal(KEYS.DOGE)
        })

        it('passes no encoderApiKey option when the key is unset', function () {
            const options = runSigner({})
            expect(options[0]).to.not.have.property('encoderApiKey')
        })

        it('does not use a BTC or LTC key for its DOGE encoder', function () {
            const options = runSigner({ BTC_ENCODER_API_KEY: KEYS.BTC, LTC_ENCODER_API_KEY: KEYS.LTC })
            expect(options[0]).to.not.have.property('encoderApiKey')
        })
    })
})
