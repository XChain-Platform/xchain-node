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

// The BTC publisher signer: from the chain-response height every attestation
// response is an ATTEST v7 that binds only on a BTC indexer, so the hub needs a BTC
// route for it. Init and its repair re-run provision a dedicated BTC wallet and
// signer beside the DOGE one, the hub env names the module, and the module reads
// its own btc.env over whatever BTC_* values the hub process carries.

const { expect } = require('chai')
const sinon = require('sinon')
const vm = require('vm')
const os = require('os')
const nodeFs = require('fs')
const path = require('path')
const realDotenv = require('dotenv')
const proxyquire = require('proxyquire').noCallThru()
const { configStub } = require('../../helpers/config_stub')
const { SIGNER_TEMPLATE } = require('../../../src/services/validator_service/signer')
const { BTC_SIGNER_TEMPLATE } = require('../../../src/services/validator_service/btc_signer')
const { BTC_SIGNER_ENV_SOURCE } = require('../../../src/config')

const FAKE_CONFIG_DIR = '/tmp/test-xchain-config'
const VALIDATOR_DIR = path.join(FAKE_CONFIG_DIR, 'validator')
const SETTINGS_FILE = path.join(VALIDATOR_DIR, 'validator.json')
const KEY_FILE = path.join(VALIDATOR_DIR, 'signing.key')
const WALLETS_FILE = path.join(VALIDATOR_DIR, 'wallets.env')
const SIGNER_DIR = path.join(VALIDATOR_DIR, 'signer')
const SIGNER_FILE = path.join(SIGNER_DIR, 'signer.js')
const SIGNER_ENV = path.join(SIGNER_DIR, '.env')
const BTC_SIGNER_FILE = path.join(SIGNER_DIR, 'btc-signer.js')
const BTC_SIGNER_ENV = path.join(SIGNER_DIR, 'btc.env')

function runTemplate(template, env, opts) {
    const sdkOptions = []
    const addresses = []
    const mod = { exports: {} }
    let dotenvPath = null
    let dotenvOverride = null
    const o = opts || {}
    const stubs = {
        'dotenv': o.dotenv || { config: (c) => { dotenvPath = c.path; dotenvOverride = c.override === true; return {} } },
        '@dankest-llc/xchain-sdk': { XChainSDK: function (options) { sdkOptions.push(options) } },
        '@dankest-llc/xchain-sdk/src/carrier/reconcile_encoded.js': { reconcileEncoded: () => ({}) },
        '@dankest-llc/xchain-sdk/src/carrier/reconcile_encoded/script_matching.js': {
            psbtPrevouts: () => [], scriptForAddress: (a) => { addresses.push(a); return null }, takeMatch: () => false },
        '@dankest-llc/xchain-sdk/src/carrier/bind_action_carrier.js': {
            assertCarrierBinding: () => {}, assertPhaseFundingBound: () => {} },
        '@dankest-llc/xchain-sdk/src/carrier/bind_reveal_inputs.js': { assertRevealInputsBound: () => {} },
        '@dankest-llc/xchain-sdk/src/protocol/networks.js': { getNetwork: () => ({}) }
    }
    vm.runInNewContext(template, {
        require: id => { if (id in stubs) return stubs[id]; return require(id) },
        module: mod, exports: mod.exports, __dirname: o.dirname || '/tmp/signer', console, Buffer,
        Number, String, Error, Promise, Object, BigInt, process: { env }
    }, { filename: 'btc-signer.js' })
    return { exports: mod.exports, sdkOptions, dotenvPath, dotenvOverride, addresses }
}

const BTC_ENV = { BTC_NETWORK: 'bitcoin-mainnet', BTC_WIF: 'wif-fixture', BTC_ADDRESS: 'addr-fixture',
                  BTC_ENCODER_URL: 'http://encoder.invalid' }

function fileLstat(paths) {
    return sinon.stub().callsFake(p => {
        if (paths.includes(p)) return { isFile: () => true }
        throw Object.assign(new Error('ENOENT: ' + p), { code: 'ENOENT' })
    })
}

function loadService(fs, overrides) {
    return proxyquire('../../../src/services/validator_service', {
        'fs': fs,
        './config_service': {
            ensureHubApiKey: sinon.stub().resolves({ path: '/tmp/hub.local', generated: true }),
            readHubApiKey: sinon.stub().resolves({ path: '/tmp/hub.local', present: false })
        },
        '../config': configStub({ configDir: FAKE_CONFIG_DIR, ...(overrides || {}) })
    })
}

// An initialized testnet validator from before the BTC signer existed: wallets and
// the DOGE signer on disk, no btc-signer.js, no BTC_PUBLISHER_* lines.
function preBtcValidatorFs() {
    const files = [WALLETS_FILE, SIGNER_FILE, SIGNER_ENV]
    const wallets = ['NETWORK=testnet', 'STAKE_ADDRESS=mStake', 'STAKE_PUBKEY_HEX=02aa', 'STAKE_WIF_SECRET=cStake',
                     'DOGE_ADDRESS=nDoge', 'DOGE_PUBKEY_HEX=02bb', 'DOGE_WIF_SECRET=cDoge', '']
    const settings = { enabled: true, pubkey: 'a'.repeat(64), network: 'testnet', P2P_VALIDATOR_ADDR: '0.0.0.0:10002',
                       P2P_PORT: 10002, SEED_NODES: [], ORACLE_EPOCH_START: null, capabilities: ['attestation'] }
    const fs = {
        existsSync: sinon.stub().callsFake(p => p === SETTINGS_FILE || p === KEY_FILE || p === SIGNER_DIR ||
                                                p === path.join(SIGNER_DIR, 'node_modules')),
        lstatSync: sinon.stub().callsFake(p => fileLstat(files)(p)),
        readFileSync: sinon.stub().callsFake(p => {
            if (p === KEY_FILE) return 'b'.repeat(64)
            if (p === WALLETS_FILE) return wallets.join('\n')
            return JSON.stringify(settings)
        }),
        writeFileSync: sinon.stub().callsFake(p => { if (!files.includes(p)) files.push(p) }),
        appendFileSync: sinon.stub().callsFake((p, text) => { wallets.push(...String(text).split('\n')) }),
        mkdirSync: sinon.stub(), chmodSync: sinon.stub(), renameSync: sinon.stub(),
        readdirSync: sinon.stub().returns(['capabilities.json'])
    }
    return fs
}

describe('ValidatorService BTC publisher signer: the emitted module', function () {
    it("declares chains ['BTC'] and reads btc.env, while the DOGE template stays DOGE-only", function () {
        const btc = runTemplate(BTC_SIGNER_TEMPLATE, BTC_ENV)
        expect(btc.exports.chains).to.deep.equal(['BTC'])
        expect(btc.dotenvPath).to.equal('/tmp/signer/btc.env')
        expect(btc.dotenvOverride).to.equal(true)
        expect(typeof btc.exports.broadcast).to.equal('function')
        expect(typeof btc.exports.walletSign).to.equal('function')

        const doge = runTemplate(SIGNER_TEMPLATE, { DOGE_NETWORK: 'dogecoin-mainnet', DOGE_WIF: 'w',
            DOGE_ADDRESS: 'a', DOGE_ENCODER_URL: 'http://encoder.invalid' })
        expect(doge.exports.chains).to.equal(undefined)
        expect(doge.dotenvPath).to.equal('/tmp/signer/.env')
        expect(doge.dotenvOverride).to.equal(false)
    })

    it('builds its SDK on the BTC settings and presents the BTC encoder key', function () {
        const { sdkOptions } = runTemplate(BTC_SIGNER_TEMPLATE, { ...BTC_ENV, BTC_ENCODER_API_KEY: 'btc-key',
            DOGE_ENCODER_API_KEY: 'doge-key' })
        expect(sdkOptions).to.deep.equal([{ network: 'bitcoin-mainnet', encoderUrl: 'http://encoder.invalid',
            encoderApiKey: 'btc-key' }])
    })

    it('refuses to load without a BTC key, naming the setting and the btc.env file', function () {
        expect(() => runTemplate(BTC_SIGNER_TEMPLATE, { ...BTC_ENV, BTC_WIF: '' }))
            .to.throw(/btc-signer: BTC_WIF is not set in \/tmp\/signer\/btc\.env/)
    })

    it('carries no DOGE setting name or DOGE label', function () {
        expect(BTC_SIGNER_TEMPLATE).to.not.match(/DOGE_(WIF|ADDRESS|NETWORK|ENCODER_URL)|doge-signer|dogeEncoderApiKey/)
    })

    it('caps each BTC transaction at 1000000 sats by default, never the DOGE ceiling', function () {
        for (const text of [BTC_SIGNER_ENV_SOURCE, BTC_SIGNER_TEMPLATE]) {
            expect(text.split("'1000000'").length - 1).to.equal(2)
            expect(text).to.not.include("'100000000'")
        }
    })
})

// The module runs inside the hub process, so the hub env and btc.env meet in one
// process.env. Real dotenv, a real btc.env on disk and the real process env.
describe('ValidatorService BTC publisher signer: btc.env over the hub env', function () {
    const KEYS = ['BTC_NETWORK', 'BTC_WIF', 'BTC_ADDRESS', 'BTC_ENCODER_URL']
    let dir, saved

    beforeEach(function () {
        saved = Object.fromEntries(KEYS.map(k => [k, process.env[k]]))
        dir = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'btc-signer-env-'))
        nodeFs.writeFileSync(path.join(dir, 'btc.env'), 'BTC_NETWORK=bitcoin-testnet\nBTC_ADDRESS=addr-from-btc-env\n' +
            'BTC_ENCODER_URL=http://btc-env.invalid\nBTC_WIF=wif-from-btc-env\n', { mode: 0o600 })
    })

    afterEach(function () {
        for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
        nodeFs.rmSync(dir, { recursive: true, force: true })
    })

    async function addressUsedWith(hubEnv) {
        Object.assign(process.env, hubEnv)
        const run = runTemplate(BTC_SIGNER_TEMPLATE, process.env, { dotenv: realDotenv, dirname: dir })
        await run.exports.walletSign('00').catch(() => null)
        return { address: run.addresses[0], sdk: run.sdkOptions[0] }
    }

    it('loads and signs from btc.env when the hub env has BTC_ADDRESS empty', async function () {
        const used = await addressUsedWith({ BTC_ADDRESS: '' })
        expect(used.address).to.equal('addr-from-btc-env')
    })

    it('uses btc.env over a different BTC_ADDRESS and BTC_ENCODER_URL in the hub env', async function () {
        const used = await addressUsedWith({ BTC_ADDRESS: 'addr-from-hub-env', BTC_ENCODER_URL: 'http://hub-env.invalid' })
        expect(used.address).to.equal('addr-from-btc-env')
        expect(used.sdk.encoderUrl).to.equal('http://btc-env.invalid')
    })
})

describe('ValidatorService BTC publisher signer: init repair over a validator from before it', function () {
    afterEach(function () { sinon.restore() })

    it('adds a dedicated BTC wallet and signer, never the stake key, and the hub env names it', async function () {
        const fs = preBtcValidatorFs()
        const vs = loadService(fs)

        await vs.initValidator({})

        const written = new Map(fs.writeFileSync.getCalls().map(c => [c.args[0], c.args[1]]))
        expect(written.get(BTC_SIGNER_FILE)).to.equal(BTC_SIGNER_TEMPLATE)
        const btcEnv = written.get(BTC_SIGNER_ENV)
        expect(btcEnv).to.match(/^BTC_NETWORK=bitcoin-testnet$/m)
        expect(btcEnv).to.match(/^BTC_ENCODER_URL=https:\/\/encoder\.xchain\.io\/TBTC$/m)
        expect(btcEnv).to.match(/^BTC_WIF=\S+$/m)
        expect(btcEnv).to.not.include('cStake')
        expect(fs.writeFileSync.getCalls().find(c => c.args[0] === BTC_SIGNER_ENV).args[2]).to.deep.equal({ mode: 0o600 })
        expect(fs.writeFileSync.getCalls().some(c => c.args[0] === SIGNER_ENV)).to.equal(false)

        const appended = fs.appendFileSync.getCalls().map(c => c.args[1]).join('')
        const address = /^BTC_PUBLISHER_ADDRESS=(\S+)$/m.exec(appended)[1]
        expect(btcEnv).to.include('BTC_ADDRESS=' + address)
        expect(address).to.not.equal('mStake')

        const env = vs.getValidatorEnv()
        expect(env.HUB_BTC_SIGNER_MODULE).to.equal('/XChainHub/operator-signer/btc-signer.js')
        expect(env).to.not.have.property('BTC_ADDRESS')
        expect(env).to.not.have.property('BTC_PUBKEY_HEX')
        expect(env.BTC_ENCODER_URL).to.equal('https://encoder.xchain.io/TBTC')
    })

    it('keeps an existing BTC signer on a second re-run', async function () {
        const fs = preBtcValidatorFs()
        const vs = loadService(fs)
        await vs.initValidator({})
        const first = fs.appendFileSync.callCount

        await vs.initValidator({})

        expect(first).to.equal(1)
        expect(fs.appendFileSync.callCount).to.equal(1)
    })

    it('never overwrites a btc.env that has no btc-signer.js beside it, and mints no key', async function () {
        const fs = preBtcValidatorFs()
        const lstat = fs.lstatSync
        fs.lstatSync = sinon.stub().callsFake(p => (p === BTC_SIGNER_ENV ? { isFile: () => true } : lstat(p)))
        const vs = loadService(fs)

        await vs.initValidator({})

        expect(fs.appendFileSync.called).to.equal(false)
        expect(fs.writeFileSync.getCalls().some(c => c.args[0] === BTC_SIGNER_ENV || c.args[0] === BTC_SIGNER_FILE)).to.equal(false)
        expect(vs.getValidatorEnv()).to.not.have.property('HUB_BTC_SIGNER_MODULE')
    })

    it('leaves an operator signer directory alone', async function () {
        const fs = preBtcValidatorFs()
        const vs = loadService(fs, { XCHAIN_NODE_HUB_SIGNER_DIR: '/srv/own-signer' })

        await vs.initValidator({})

        expect(fs.appendFileSync.called).to.equal(false)
        expect(fs.writeFileSync.getCalls().some(c => c.args[0] === BTC_SIGNER_FILE)).to.equal(false)
    })
})
