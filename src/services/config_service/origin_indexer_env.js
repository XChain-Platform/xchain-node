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
 * Config Service Origin Indexer Host Env
 ********************************************************************/

'use strict'

const { Network, XChainService } = require('../../config/module_names')

// The URL and key an indexer uses to reach another chain's indexer. A host value for these names says
// nothing about which network it belongs to, so it is scoped here. DOGE_INDEXER_API_KEY rides the rollcall rail.
const ORIGIN_INDEXER_HOST_VARS = [
    "BTC_INDEXER_URL", "LTC_INDEXER_URL", "DOGE_INDEXER_URL",
    "BTC_INDEXER_API_KEY", "LTC_INDEXER_API_KEY"
]

// Only these networks have a suffixed host name (BTC_INDEXER_URL_TESTNET); regtest is a local rail.
function networkScopedName(name, network) {
    return network === Network.TESTNET || network === Network.MAINNET ? name + "_" + network.toUpperCase() : null
}

function hasValue(value) {
    return value !== undefined && value !== ""
}

// The value an indexer on `network` may take from the host env. The suffixed name for its own network
// wins. The plain name is a default for testnet and regtest only: a mainnet indexer never takes it, because
// the same host can run a testnet stack the plain value was written for. `skipped` is set when that happened.
function pickOriginIndexerHostValue(name, network, readHostEnv) {
    const scopedName = networkScopedName(name, network)
    const scoped = scopedName ? readHostEnv(scopedName) : undefined
    if (hasValue(scoped)) return { value: scoped, skipped: false }
    const plain = readHostEnv(name)
    if (!hasValue(plain)) return { value: undefined, skipped: false }
    if (network === Network.MAINNET) return { value: undefined, skipped: true }
    return { value: plain, skipped: false }
}

// A recreate keeps the old container's env for names the current config no longer sets. For a mainnet
// indexer that would bring back the plain host value this module refuses to pass, so those names are not carried.
function originIndexerNeverCarry(module, network) {
    return module === XChainService.XCHAIN_INDEXER && network === Network.MAINNET ? [...ORIGIN_INDEXER_HOST_VARS] : []
}

module.exports = { ORIGIN_INDEXER_HOST_VARS, networkScopedName, pickOriginIndexerHostValue, originIndexerNeverCarry }
