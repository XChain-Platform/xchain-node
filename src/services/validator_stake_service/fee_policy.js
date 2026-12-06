/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 * XChain Node - Validator Stake Fee Policy
 ********************************************************************/

const DEFAULTS = Object.freeze({
    mainnet: Object.freeze({ maxFeePerKb: 20000, maxFeeSats: 480000 }),
    testnet: Object.freeze({ maxFeePerKb: 20000, maxFeeSats: 480000 }),
    regtest: Object.freeze({ maxFeePerKb: 20000, maxFeeSats: 480000 })
})

function positiveNumber(raw, flag) {
    const value = Number(raw)
    if (!Number.isFinite(value) || value <= 0) {
        throw new Error(flag + ' must be a finite number above 0. Nothing was sent.')
    }
    return value
}

function resolveStakeFeePolicy(opts, network) {
    const defaults = DEFAULTS[network]
    if (!defaults) throw new Error('validator network has no fee policy: ' + network + '. Nothing was sent.')
    const maxFeePerKb = opts.maxFeePerKb === undefined
        ? defaults.maxFeePerKb : positiveNumber(opts.maxFeePerKb, '--max-fee-per-kb')
    const maxFeeSats = opts.maxFeeSats === undefined
        ? defaults.maxFeeSats : positiveNumber(opts.maxFeeSats, '--max-fee-sats')
    if (!Number.isSafeInteger(maxFeeSats)) {
        throw new Error('--max-fee-sats must be a whole safe integer above 0. Nothing was sent.')
    }
    if (opts.feePerKb === undefined) return { feePerKb: undefined, maxFeePerKb, maxFeeSats }
    const feePerKb = positiveNumber(opts.feePerKb, '--fee-per-kb')
    if (feePerKb < 1) {
        throw new Error('--fee-per-kb is in satoshis per kB (2000 means 2 sat/vB), not coin units. Nothing was sent.')
    }
    if (feePerKb > maxFeePerKb) {
        throw new Error('--fee-per-kb ' + feePerKb + ' exceeds the ' + maxFeePerKb +
            ' sat/kB ceiling; raise --max-fee-per-kb only if intended. Nothing was sent.')
    }
    return { feePerKb, maxFeePerKb, maxFeeSats }
}

module.exports = { DEFAULTS, resolveStakeFeePolicy }
