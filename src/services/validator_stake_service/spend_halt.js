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
 * XChain Node - Validator Spend Halt
 ********************************************************************/

const fs = require('fs')
const path = require('path')

function markerRefusal(marker, statSync, readFileSync) {
    try {
        statSync(marker)
    } catch (err) {
        if (err && err.code === 'ENOENT') return null
        return 'SPENDING IS HALTED: cannot verify marker ' + marker + ' (' + (err && err.message || err) + ').'
    }
    let reason = ''
    try { reason = String(readFileSync(marker, 'utf8') || '').trim().slice(0, 500) } catch (err) {
        return 'SPENDING IS HALTED: cannot read marker ' + marker + ' (' + (err && err.message || err) + ').'
    }
    return 'SPENDING IS HALTED by ' + marker + (reason ? ': ' + reason : '.') + ' Delete the marker to resume.'
}

function haltRefusal({ env = {}, configDir, statSync = fs.statSync, readFileSync = fs.readFileSync }) {
    const envReason = String(env.XCHAIN_SPEND_HALT || '').trim()
    if (envReason) {
        return 'SPENDING IS HALTED by XCHAIN_SPEND_HALT' + (envReason ? ': ' + envReason.slice(0, 500) : '') +
            '. Unset it to resume.'
    }
    const markers = [path.join(configDir, 'SPEND-HALT')]
    const extra = String(env.XCHAIN_SPEND_HALT_FILE || '').trim()
    if (extra && !markers.includes(extra)) markers.push(extra)
    for (const marker of markers) {
        const refusal = markerRefusal(marker, statSync, readFileSync)
        if (refusal) return refusal
    }
    return null
}

module.exports = { haltRefusal }
