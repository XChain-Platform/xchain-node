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
 * XChain Node - Module Service
 * Refuse the unprefixed default database name on a shared external database
 ********************************************************************/

// Decoder/indexer DB names carry no NODE_PREFIX. On an external MariaDB a non-default-prefix
// stack still on the unprefixed default name would share the default stack's data; refuse early.
function assertNoLegacyDbNameCollision(config, module, coin, network, environmentVariables) {
    const key = { 'xchain-decoder': 'DECODER_DB_NAME', 'xchain-indexer': 'INDEXER_DB_NAME' }[module]
    if (!key || !config.EXTERNAL_DB || config.NODE_PREFIX === config.DEFAULT_NODE_PREFIX) return
    if (!coin || !network || config.CoinTickerSymbol[coin] === undefined) return
    const cap = (str) => str.charAt(0).toUpperCase() + str.slice(1)
    const legacy = ['XChain', config.CoinTickerSymbol[coin], cap(network), cap(module.slice(7))].join(config.DB_SEP)
    if (environmentVariables[key] !== legacy) return
    throw new Error(`${key}=${legacy} is the unprefixed default database name, but NODE_PREFIX is "${config.NODE_PREFIX}" ` +
        `and the database is external, so this stack would share it with the default "${config.DEFAULT_NODE_PREFIX}" stack. ` +
        `Set ${key} to a name unique to this stack.`)
}

module.exports = { assertNoLegacyDbNameCollision }
