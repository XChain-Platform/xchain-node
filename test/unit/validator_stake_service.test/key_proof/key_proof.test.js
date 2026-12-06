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

const { keyProofMessage, signKeyProof } = require('../../../../src/services/validator_stake_service/key_proof')
const { ADDRESS, KEY_PROOF, run } = require('../../../helpers/stake_harness')

describe('validator stake key proof', function () {
    it('matches the protocol test vector', function () {
        const fields = {
            network: 'regtest', coin: 'BTC',
            source: 'bcrt1qtestsource0000000000000000000000000', action: 'STAKE', version: 1
        }
        expect(keyProofMessage(fields)).to.equal(
            'XCHAIN-KEY-PROOF|1|regtest|BTC|bcrt1qtestsource0000000000000000000000000|STAKE|1')
        expect(signKeyProof('01'.repeat(32), fields)).to.equal(
            '2ba151b683ee137e1cc6add5ee8f621862fb7eafa5fc5f74226c3c244093e1df' +
            'c25991f6dc666d8c7093dd452c176236f2e5fb59717e9df3d0cd9a9be94b7d08')
    })

    it('signs the exact STAKE v1 domain and appends the proof', async function () {
        let signed = null
        const { calls } = await run({ broadcast: true }, { xchain: 25000, coin: '0.001' },
            { network: 'regtest', P2P_PORT: 10003 }, {
                signKeyProof: fields => { signed = fields; return KEY_PROOF }
            })
        expect(signed).to.deep.equal({
            network: 'regtest', coin: 'BTC', source: ADDRESS, action: 'STAKE', version: 1
        })
        expect(calls.stake[0].params.KEY_PROOF).to.equal(KEY_PROOF)
    })
})
