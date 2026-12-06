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

const assert = require('assert/strict')
const vm = require('vm')
const path = require('path')
const { createRequire } = require('module')
const sdkRequire = createRequire(require.resolve('@dankest-llc/xchain-sdk/src/protocol/networks.js'))
const bitcoin = sdkRequire('bitcoinjs-lib')
const { getNetwork } = require('@dankest-llc/xchain-sdk/src/protocol/networks.js')
const { SIGNER_TEMPLATE } = require('../../../src/services/validator_service/signer')

const network = getNetwork('dogecoin-testnet')
const ownerHash = Buffer.alloc(20, 1)
const owner = bitcoin.payments.p2pkh({ hash: ownerHash, network })
const foreign = bitcoin.payments.p2pkh({ hash: Buffer.alloc(20, 2), network })
const payload = 'BROADCAST|0|publisher intent'

function previous(script, value, nonce = 1) {
    const tx = new bitcoin.Transaction()
    tx.addInput(Buffer.alloc(32, nonce), 0)
    tx.addOutput(script, BigInt(value))
    return tx
}

function input(tx, index = 0, extra = {}) {
    return { hash: tx.getHash(), index, nonWitnessUtxo: tx.toBuffer(), ...extra }
}

function psbt(inputs, outputs) {
    const tx = new bitcoin.Psbt({ network })
    inputs.forEach(i => tx.addInput(i))
    outputs.forEach(o => tx.addOutput({ ...o, value: BigInt(o.value) }))
    return tx.toHex()
}

function change(script = owner.output, value = 99000) { return { script, value } }

function unsignedTransaction(hex) {
    const parsed = bitcoin.Psbt.fromHex(hex)
    const tx = new bitcoin.Transaction()
    tx.version = parsed.version
    tx.locktime = parsed.locktime
    parsed.txInputs.forEach(i => tx.addInput(i.hash, i.index, i.sequence))
    parsed.txOutputs.forEach(o => tx.addOutput(o.script, o.value))
    return tx
}

function fixture(action = payload) {
    const redeem = bitcoin.script.compile([
        bitcoin.script.compile([Buffer.from(action)]), bitcoin.opcodes.OP_DROP,
        bitcoin.opcodes.OP_DUP, bitcoin.opcodes.OP_HASH160, ownerHash,
        bitcoin.opcodes.OP_EQUALVERIFY, bitcoin.opcodes.OP_CHECKSIG
    ])
    const leg = bitcoin.payments.p2sh({ redeem: { output: redeem }, network }).output
    const commit = psbt([input(previous(owner.output, 100000))], [
        { script: leg, value: 10000 }, change(owner.output, 89000)
    ])
    const commitTx = unsignedTransaction(commit)
    const revealInput = input(commitTx, 0, { redeemScript: redeem })
    return { commit, commitTx, revealInput, carrierScripts: [Buffer.from(redeem).toString('hex')],
        reveal: psbt([revealInput], [change(owner.output, 9000)]) }
}

function load(f = fixture(), env = {}) {
    const calls = { sign: [], reveal: [], broadcast: [], create: [], spend: [] }
    const encoder = {
        createTx: async params => {
            calls.create.push(params)
            return { psbt: f.commit, encoding: 'P2SH', carrierScripts: f.carrierScripts }
        },
        spendP2sh: async params => { calls.spend.push(params); return { psbt: f.reveal } },
        broadcastTx: async hex => { calls.broadcast.push(hex) }
    }
    const signed = hex => {
        const tx = unsignedTransaction(hex)
        return { txHex: tx.toHex(), txid: tx.getId() }
    }
    const mod = { exports: {} }
    vm.runInNewContext(SIGNER_TEMPLATE, {
        require: id => {
            if (id === 'dotenv') return { config: () => ({}) }
            if (id === '@dankest-llc/xchain-sdk') return { XChainSDK: function () {
                this.requireEncoder = () => encoder
                this.wallet = {
                    signPsbt: hex => { calls.sign.push(hex); return signed(hex) },
                    signRevealPsbt: hex => { calls.reveal.push(hex); return signed(hex) }
                }
            } }
            return require(id)
        },
        module: mod, __dirname: path.join(__dirname, 'fake-signer'), Buffer,
        process: { env: { DOGE_NETWORK: 'dogecoin-testnet', DOGE_ADDRESS: owner.address,
            DOGE_WIF: 'test-only', DOGE_ENCODER_URL: 'http://encoder.invalid',
            DOGE_MAX_PUBLISH_FEE_SATS: '10000', DOGE_MAX_PHASE_FUNDING_SATS: '10000', ...env } }
    })
    return { signer: mod.exports, calls }
}

const attacks = {
    'tampered output': { code: 'UNRECONCILED_OUTPUT', outputs: [change(foreign.output)] },
    'excessive fee': { code: 'FEE_OVER_CAP', outputs: [change(owner.output, 80000)] },
    'foreign input routed back as change': { code: 'FOREIGN_INPUT', foreignInput: true },
    'foreign input even with all change returned to publisher': {
        code: 'FOREIGN_INPUT', foreignInput: true, ownerChange: true
    }
}

function attacked(f, phase, attack) {
    const inputs = phase === 'reveal' ? [f.revealInput] : [input(previous(owner.output, 100000))]
    let outputs = attack.outputs
    if (phase === 'reveal' && outputs) outputs = outputs.map(o => ({ ...o, value: o.value === 80000 ? 1000 : 9000 }))
    if (attack.foreignInput) {
        inputs.push(input(previous(foreign.output, 1000, 2)))
        outputs = [change(attack.ownerChange ? owner.output : foreign.output, phase === 'reveal' ? 10000 : 100000)]
    }
    if (phase === 'reveal' && attack.code === 'FEE_OVER_CAP') {
        // Add publisher funding so the excessive fee exceeds the configured cap.
        inputs.push(input(previous(owner.output, 20000, 3)))
    }
    return psbt(inputs, outputs)
}

for (const phase of ['walletSign', 'commit', 'reveal']) {
    describe('emitted signer intent: ' + phase, function () {
        for (const [name, attack] of Object.entries(attacks)) {
            it('refuses ' + name + ' before signing or broadcasting it', async function () {
                const f = fixture()
                const bad = attacked(f, phase, attack)
                if (phase === 'commit') f.commit = bad
                if (phase === 'reveal') f.reveal = bad
                const { signer, calls } = load(f)
                await assert.rejects(phase === 'walletSign' ? signer.walletSign(bad) : signer.broadcast(payload),
                    err => err.code === attack.code && (phase === 'walletSign' || err.neverSent === true))
                assert.equal(calls.sign.length, phase === 'reveal' ? 1 : 0)
                assert.equal(calls.reveal.length, 0)
                assert.equal(calls.broadcast.length, 0)
            })
        }
    })
}

describe('emitted signer intent: honest transactions', function () {
    it('signs honest publisher change through walletSign', async function () {
        const honest = psbt([input(previous(owner.output, 100000))], [change()])
        const { signer, calls } = load()
        assert.equal(await signer.walletSign(honest), unsignedTransaction(honest).toHex())
        assert.deepEqual(calls.sign, [honest])
    })

    it('signs and broadcasts both honest phases with publisher carrier inputs', async function () {
        const f = fixture()
        const { signer, calls } = load(f)
        const result = await signer.broadcast(payload)
        assert.equal(result.phase1_txid, f.commitTx.getId())
        assert.deepEqual(calls.sign, [f.commit])
        assert.deepEqual(calls.reveal, [f.reveal])
        assert.equal(calls.broadcast.length, 2)
        assert.equal(calls.create[0].attachPrevTx, true)
        assert.equal(calls.spend[0].attachPrevTx, true)
    })
})

describe('emitted signer intent: carrier and prevout evidence', function () {
    it('refuses substituted carrier payload before signing the commit', async function () {
        const { signer, calls } = load(fixture('BROADCAST|0|substituted'))
        await assert.rejects(signer.broadcast(payload), { code: 'CARRIER_ACTION_MISMATCH', neverSent: true })
        assert.equal(calls.sign.length, 0)
        assert.equal(calls.broadcast.length, 0)
    })

    it('refuses a carrier input from a different commit before signing the reveal', async function () {
        const f = fixture()
        const other = previous(f.commitTx.outs[0].script, 10000, 4)
        f.reveal = psbt([input(other, 0, { redeemScript: f.revealInput.redeemScript })], [change(owner.output, 9000)])
        const { signer, calls } = load(f)
        await assert.rejects(signer.broadcast(payload), { code: 'REVEAL_INPUTS_REFUSED', neverSent: true })
        assert.equal(calls.sign.length, 1)
        assert.equal(calls.reveal.length, 0)
        assert.equal(calls.broadcast.length, 0)
    })

    it('refuses missing previous output evidence through walletSign', async function () {
        const bad = psbt([{ hash: Buffer.alloc(32, 4), index: 0 }], [change()])
        const { signer, calls } = load()
        await assert.rejects(signer.walletSign(bad), { code: 'UNRECONCILABLE_PSBT' })
        assert.equal(calls.sign.length, 0)
    })
})
