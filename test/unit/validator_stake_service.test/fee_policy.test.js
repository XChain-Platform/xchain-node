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
const { DEFAULTS, resolveStakeFeePolicy } =
    require('../../../src/services/validator_stake_service/fee_policy')

describe('validator stake fee policy', function () {
    it('sets the absolute and rate ceilings on every supported network', function () {
        for (const network of ['mainnet', 'testnet', 'regtest']) {
            expect(resolveStakeFeePolicy({}, network)).to.deep.equal({
                feePerKb: undefined, maxFeePerKb: 20000, maxFeeSats: 480000
            })
            expect(DEFAULTS[network]).to.be.frozen
        }
    })

    it('accepts intentional overrides within their declared ceilings', function () {
        expect(resolveStakeFeePolicy({ feePerKb: '25000', maxFeePerKb: '30000', maxFeeSats: '900000' }, 'mainnet'))
            .to.deep.equal({ feePerKb: 25000, maxFeePerKb: 30000, maxFeeSats: 900000 })
    })

    it('refuses malformed, coin-unit and over-ceiling rate values', function () {
        for (const raw of ['abc', '-1', '0', 'Infinity', '0.0001', '25000']) {
            expect(() => resolveStakeFeePolicy({ feePerKb: raw }, 'testnet'), raw).to.throw(/Nothing was sent/)
        }
    })

    it('refuses malformed absolute caps and unknown networks', function () {
        for (const raw of ['1.5', '0', 'abc']) {
            expect(() => resolveStakeFeePolicy({ maxFeeSats: raw }, 'testnet'), raw).to.throw(/Nothing was sent/)
        }
        expect(() => resolveStakeFeePolicy({}, 'unknown')).to.throw(/no fee policy/)
    })
})
