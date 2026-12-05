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
 * XChain Node - Validator Stake Timing Display
 ********************************************************************/

const BLOCK_MINUTES = { bitcoin: 10, litecoin: 2.5, dogecoin: 1 }

// Approximate a block count for operator display without affecting behavior.
function roughDuration(blocks, fullName, network) {
    const perBlock = BLOCK_MINUTES[fullName]
    if (network === 'regtest' || !(perBlock > 0) || !(blocks > 0)) return ''
    const minutes = blocks * perBlock
    if (minutes < 90) return 'roughly ' + Math.round(minutes) + ' minutes'
    const hours = minutes / 60
    if (hours < 36) return 'roughly ' + Math.round(hours) + ' hours'
    return 'roughly ' + Math.round(hours / 24) + ' days'
}

module.exports = { roughDuration }
