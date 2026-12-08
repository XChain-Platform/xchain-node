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
 * XChain Node - Validator Indexer Coverage
 ********************************************************************/

'use strict'

const INDEXER_MODULE = 'xchain-indexer'
const ORIGINS = [
    { coin: 'BTC', stackCoin: 'bitcoin', envNames: ['BTC_INDEXER_API_URL', 'BTC_INDEXER_URL'] },
    { coin: 'LTC', stackCoin: 'litecoin', envNames: ['LTC_INDEXER_URL'], colocatedFirst: true },
    { coin: 'DOGE', stackCoin: 'dogecoin', envNames: ['DOGE_INDEXER_URL', 'DOGE_INDEXER_API_URL'], colocatedFirst: true }
]

// Match the hub's non-empty host-value test without exposing the value.
function hasConfiguredEnv(env, names) {
    return names.some(name => env[name] !== undefined && env[name] !== '')
}

// Match the stack that composeColocatedIndexerUrls uses for Docker DNS.
function hasColocatedIndexer(registeredStacks, stackCoin, network) {
    return registeredStacks.some(stack => stack && stack.coin === stackCoin
        && stack.network === network && stack.module === INDEXER_MODULE)
}

// Report the URL source selected by hub configuration for every origin coin.
function indexerCoverage(env, registeredStacks, network) {
    const hostEnv = env || {}
    const stacks = Array.isArray(registeredStacks) ? registeredStacks : []
    const selectedNetwork = String(network || '').toLowerCase()

    return ORIGINS.map(origin => {
        const fromEnv = hasConfiguredEnv(hostEnv, origin.envNames)
        const colocated = hasColocatedIndexer(stacks, origin.stackCoin, selectedNetwork)
        const source = origin.colocatedFirst
            ? (colocated ? 'colocated' : fromEnv ? 'env' : 'none')
            : (fromEnv ? 'env' : colocated ? 'colocated' : 'none')
        return { coin: origin.coin, configured: source !== 'none', source }
    })
}

module.exports = { indexerCoverage }
