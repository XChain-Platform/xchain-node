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
const { unstakeValidator } = require('../../../src/services/validator_stake_service')

const PUBKEY = 'ab'.repeat(32)
const ADDRESS = 'mStakeAddress'
const STAKED = { status: 'valid', signing_pubkey: PUBKEY, source: ADDRESS, amount: '25000',
    action_index: '44', activation_block: '150313' }

function fixture(haltRefusal) {
    const submits = []
    const sdk = {
        explorer: {
            getValidators: async () => ({ data: [STAKED] }),
            getStatus: async () => ({ last_block: { TBTC: 150400 } }),
            getSleeps: async () => ({ total: 0, data: [] })
        },
        session: () => ({
            address: ADDRESS,
            submit: async (action, enc, opts) => {
                submits.push({ action, enc, opts })
                return { txid: 'unstaketx' }
            }
        })
    }
    const deps = {
        settings: { enabled: true, pubkey: PUBKEY, network: 'testnet' },
        wallets: { NETWORK: 'testnet', STAKE_ADDRESS: ADDRESS, STAKE_WIF_SECRET: 'cFakeWif' },
        makeSdk: () => sdk,
        sdk: {},
        log() {},
        haltRefusal
    }
    return { deps, submits }
}

describe('validator unstake effector safety', function () {
    it('passes the absolute fee cap to UNSTAKE', async function () {
        const { deps, submits } = fixture(() => null)
        await unstakeValidator({ broadcast: true }, deps)
        expect(submits).to.have.length(1)
        expect(submits[0].opts.maxFeeSats).to.equal(480000)
    })

    it('rechecks the halt immediately before UNSTAKE submit', async function () {
        let checks = 0
        const { deps, submits } = fixture(() => ++checks === 2 ? 'SPENDING IS HALTED: maintenance.' : null)
        const error = await unstakeValidator({ broadcast: true }, deps).then(() => null, err => err)
        expect(error.message).to.include('Stopped before the UNSTAKE')
        expect(submits).to.have.length(0)
    })

    it('keeps the unstake dry run available while halted', async function () {
        const { deps, submits } = fixture(() => 'SPENDING IS HALTED: maintenance.')
        const result = await unstakeValidator({}, deps)
        expect(result.dryRun).to.equal(true)
        expect(submits).to.have.length(0)
    })
})
