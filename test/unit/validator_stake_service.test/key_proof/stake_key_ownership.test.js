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

const { PUBKEY, ADDRESS, run } = require('../../../helpers/stake_harness')

const stake = (source) => ({
    status: 'valid', signing_pubkey: PUBKEY, source, amount: '25000',
    action_index: '44', activation_block: '150313', deactivation_block: null
})

describe('ValidatorStakeService key-holder ownership', function () {
    it('keeps Nothing to do only for a stake owned by the session address', async function () {
        const { result, logged } = await run({ broadcast: true },
            { xchain: 25000, coin: '0.001', existing: stake(ADDRESS) })
        expect(result.heldByOther).to.not.equal(true)
        expect(logged.join('\n')).to.include('Nothing to do')
    })

    it('refuses a stake held by another address and names its owner', async function () {
        const { result, calls, logged } = await run({ broadcast: true },
            { xchain: 0, coin: '0.001', existing: stake('mAttacker') })
        expect(result).to.include({ staked: false, heldByOther: true })
        expect(result.owners).to.deep.equal(['mAttacker'])
        expect(calls.mint).to.have.length(0)
        expect(calls.stake).to.have.length(0)
        const out = logged.join('\n')
        expect(out).to.include('mAttacker')
        expect(out).to.include('fresh signing key')
        expect(out).to.include('Nothing was sent')
        expect(out).to.not.include('Nothing to do')
    })

    it('refuses a holding row whose source is missing', async function () {
        const { result, logged } = await run({ broadcast: true },
            { xchain: 25000, coin: '0.001', existing: stake(null) })
        expect(result).to.include({ staked: false, heldByOther: true, ownerUnknown: true })
        expect(logged.join('\n')).to.include('holding address is unknown')
        expect(logged.join('\n')).to.include('fresh signing key')
    })

    it('does not advise revoking a delegation held by another address', async function () {
        const delegation = { status: 'valid', signing_pubkey: PUBKEY, source: 'mDelegator',
            action_index: '50', deactivation_block: null }
        const { result, logged } = await run({ broadcast: true },
            { xchain: 25000, coin: '0.001', delegations: [delegation] })
        expect(result).to.include({ staked: false, heldByOther: true })
        expect(result.owners).to.deep.equal(['mDelegator'])
        expect(logged.join('\n')).to.not.include('Revoke the delegation')
    })

    it('refuses a foreign holder found after MINTs and leaves XCHAIN at the stake address', async function () {
        const { result, calls, logged } = await run(
            { broadcast: true, serialize: true, balancePollMs: 5 },
            { xchain: 0, coin: '0.001', existingAfterMint: stake('mFrontRunner') })
        expect(calls.mint).to.have.length(3)
        expect(calls.stake).to.have.length(0)
        expect(result).to.include({ staked: false, heldByOther: true })
        expect(result.owners).to.deep.equal(['mFrontRunner'])
        const out = logged.join('\n')
        expect(out).to.include('Already broadcast: MINT')
        expect(out).to.include('XCHAIN stays in the stake address ' + ADDRESS)
        expect(out).to.not.include('Nothing was sent')
    })
})
