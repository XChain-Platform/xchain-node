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
const { createRequire } = require('module')

const nodeRequire = createRequire(require.resolve('../../../../package.json'))
const { XChainSDK } = nodeRequire('@dankest-llc/xchain-sdk')
const installedSdkVersion = nodeRequire('@dankest-llc/xchain-sdk/package.json').version
const {
    detectStakeKeyProofSupport
} = require('../../../../src/services/validator_stake_service/stake_operations')
const { PUBKEY, KEY_PROOF, run } = require('../../../helpers/stake_harness')

const LEGACY_FIELDS = ['VERSION', 'AMOUNT', 'SIGNING_PUBKEY']
const PROOF_FIELDS = [...LEGACY_FIELDS, 'KEY_PROOF']

describe('ValidatorStakeService SDK key proof compatibility', function () {
    it('detects fixture SDKs with and without the STAKE v1 proof slot', function () {
        const supported = detectStakeKeyProofSupport({
            version: 'fixture-proof', getActionFields: () => PROOF_FIELDS
        })
        const unsupported = detectStakeKeyProofSupport({
            version: 'fixture-legacy', getActionFields: () => LEGACY_FIELDS
        })
        expect(supported).to.deep.equal({ supported: true, version: 'fixture-proof' })
        expect(unsupported).to.deep.equal({ supported: false, version: 'fixture-legacy' })
    })

    it('appends KEY_PROOF when the fixture SDK supports its slot', async function () {
        const signKeyProof = sinon.stub().returns(KEY_PROOF)
        const { calls, logged } = await run(
            { broadcast: true, wait: false },
            { xchain: 25000, coin: '0.001', sdkStakeFields: PROOF_FIELDS },
            {}, { signKeyProof })
        sinon.assert.calledOnce(signKeyProof)
        expect(calls.stake[0].params).to.deep.equal({
            VERSION: 1, AMOUNT: '25000', SIGNING_PUBKEY: PUBKEY, KEY_PROOF
        })
        expect(logged.some(line => line.includes('legacy STAKE v1 layout'))).to.equal(false)
    })

    it('sends the legacy layout and logs the SDK version when the slot is absent', async function () {
        const signKeyProof = sinon.stub().throws(new Error('proof must not be read'))
        let error = null
        try {
            await run(
                { broadcast: true, wait: false },
                { xchain: 25000, coin: '0.001', sdkVersion: '0.17.4', sdkStakeFields: LEGACY_FIELDS },
                {}, { signKeyProof })
        } catch (err) { error = err }
        sinon.assert.notCalled(signKeyProof)
        expect(error).to.be.an('error')
        expect(error.message).to.include('Installed XChain SDK 0.17.4')
        expect(error.message).to.include('cannot build the required STAKE v1 KEY_PROOF')
        expect(error.calls.mint).to.have.length(0)
        expect(error.calls.stake).to.have.length(0)
    })
})

describe('ValidatorStakeService SDK key proof compatibility', function () {

    it('refuses an unsupported SDK during the dry run', async function () {
        const signKeyProof = sinon.stub().throws(new Error('proof must not be read'))
        let error = null
        try {
            await run(
                { broadcast: false },
                { xchain: 25000, coin: '0.001', sdkVersion: '0.17.4', sdkStakeFields: LEGACY_FIELDS },
                {}, { signKeyProof })
        } catch (err) { error = err }
        sinon.assert.notCalled(signKeyProof)
        expect(error).to.be.an('error')
        expect(error.message).to.include('Installed XChain SDK 0.17.4')
        expect(error.calls.mint).to.have.length(0)
        expect(error.calls.stake).to.have.length(0)
    })

    it('signs the proof during a supported dry run and surfaces signing failures', async function () {
        const signingError = new Error('key does not match')
        let error = null
        try {
            await run(
                { broadcast: false },
                { xchain: 25000, coin: '0.001', sdkStakeFields: PROOF_FIELDS },
                {}, { signKeyProof: sinon.stub().throws(signingError) })
        } catch (err) { error = err }
        expect(error).to.equal(signingError)
        expect(error.calls.mint).to.have.length(0)
        expect(error.calls.stake).to.have.length(0)
    })

    it('signs a supported proof exactly once during a successful dry run', async function () {
        const signKeyProof = sinon.stub().returns(KEY_PROOF)
        const { result, calls } = await run(
            { broadcast: false },
            { xchain: 25000, coin: '0.001', sdkStakeFields: PROOF_FIELDS },
            {}, { signKeyProof })
        sinon.assert.calledOnce(signKeyProof)
        expect(result.dryRun).to.equal(true)
        expect(calls.mint).to.have.length(0)
        expect(calls.stake).to.have.length(0)
    })

    it('takes the legacy branch for the real installed SDK', function () {
        const sdk = new XChainSDK({ network: 'bitcoin-regtest', compactTickers: false, preflight: false })
        try {
            const result = detectStakeKeyProofSupport(sdk, installedSdkVersion)
            const fields = sdk.getActionFields('STAKE', 1)
            expect(result.version).to.equal(installedSdkVersion)
            expect(result.supported).to.equal(fields.includes('KEY_PROOF'))
        } finally {
            sdk.stop()
        }
    })
})
