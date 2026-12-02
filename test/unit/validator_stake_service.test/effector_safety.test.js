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
const { stakeValidator } = require('../../../src/services/validator_stake_service')
const { run, PUBKEY } = require('../../helpers/stake_harness')

describe('validator stake effector safety', function () {
    it('passes the default absolute fee cap to every MINT and STAKE submit', async function () {
        const { calls } = await run({ broadcast: true }, { xchain: 0, coin: '0.001' })
        for (const call of [...calls.mint, ...calls.stake]) expect(call.opts.maxFeeSats).to.equal(480000)
    })

    it('passes an intentional absolute fee override to the submit', async function () {
        const { calls } = await run({ broadcast: true, maxFeeSats: '900000' }, { xchain: 25000, coin: '0.001' })
        expect(calls.stake[0].opts.maxFeeSats).to.equal(900000)
    })

    it('rejects invalid fee inputs before any transaction is submitted', async function () {
        for (const opts of [{ feePerKb: '25000' }, { feePerKb: 'abc' }, { maxFeeSats: '1.5' }]) {
            const result = await run({ broadcast: true, ...opts }, { xchain: 0, coin: '0.001' })
                .then(() => null, error => error)
            expect(result, JSON.stringify(opts)).to.be.an('error')
            expect(result.calls.mint).to.have.length(0)
            expect(result.calls.stake).to.have.length(0)
        }
    })

    it('stops a multi-send run before the next submit and names what was sent', async function () {
        let checks = 0
        const error = await run({ broadcast: true }, { xchain: 0, coin: '0.001' }, {}, {
            haltRefusal: () => ++checks >= 3 ? 'SPENDING IS HALTED: maintenance.' : null
        }).then(() => null, err => err)
        expect(error.message).to.include('Stopped before the MINT')
        expect(error.message).to.include('Already broadcast: MINT mint1')
    })

    it('checks the halt before reading the stake wallet', async function () {
        let walletReads = 0
        const error = await stakeValidator({ broadcast: true }, {
            settings: { enabled: true, pubkey: PUBKEY, network: 'testnet' },
            readWallets: () => { walletReads++; return null },
            haltRefusal: () => 'SPENDING IS HALTED: maintenance.'
        }).then(() => null, err => err)
        expect(error.message).to.include('SPENDING IS HALTED')
        expect(walletReads).to.equal(0)
    })

    it('keeps dry runs available while spending is halted', async function () {
        const { result } = await run({}, { xchain: 25000, coin: '0.001' }, {}, {
            haltRefusal: () => 'SPENDING IS HALTED: maintenance.'
        })
        expect(result.dryRun).to.equal(true)
    })
})
