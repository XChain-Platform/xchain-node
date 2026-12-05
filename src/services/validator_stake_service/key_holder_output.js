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
 * XChain Node - Validator Stake Holder Output
 ********************************************************************/

function heldKeyReason(judged, timing) {
    if (judged.tipError) {
        return 'could not read the chain tip (' + judged.tipError + '), so this run cannot tell whether the key has been released.'
    }
    if (judged.reuseHeight === null) {
        return 'this network does not yet release a signing key that has staked; stake under a new signing key.'
    }
    if (!judged.reuseActive) {
        return 'this network releases a withdrawn key only from block ' + judged.reuseHeight +
            ' (the explorer is at block ' + judged.tipBlock + '); re-run then, or stake under a new signing key.'
    }
    if (judged.freeFromBlock === null) {
        return 'a stake row for it has no readable deactivation block, so this run cannot tell when the key is released.'
    }
    return 'its ' + timing.cooldownBlocks + '-block cooldown still holds the key; a new STAKE on it is admitted from block ' +
        judged.freeFromBlock + ' (the explorer is at block ' + judged.tipBlock + '). Re-run then.'
}

function logForeignHolder(log, ownership, address, nothingSent) {
    if (ownership.ownerUnknown) log('  Refusing this pubkey because at least one holding address is unknown.')
    if (ownership.owners.length) {
        log('  Refusing this pubkey because it is held by ' + ownership.owners.join(', ') + ', not ' + address + '.')
    }
    log('  This validator is NOT staked by this session. Anyone can bind a signing pubkey they do not control.')
    log('  Generate a fresh signing key and stake under it.' + (nothingSent ? ' Nothing was sent.' : ''))
}

function logKeyHeld(log, state, ctx) {
    const { address, coins, pubkey, timing, explorerUrl, STAKE_TICK, nothingSent = true } = ctx
    log('')
    if (state.holderOwnership && state.holderOwnership.heldByOther) {
        logForeignHolder(log, state.holderOwnership, address, nothingSent)
    } else if (state.existing) {
        const judged = state.stakeJudgement
        if (judged.liveCount > 0) {
            const amount = judged.liveAmount === null ? '' : ' of ' + judged.liveAmount + ' ' + STAKE_TICK
            log('  This pubkey already carries a valid STAKE' + amount +
                ' (newest action ' + state.existing.action_index + ', activates at block ' + state.existing.activation_block + ').')
            log('  Nothing to do. Check it at ' + explorerUrl(coins, 'validator/' + pubkey))
        } else {
            log('  This pubkey\'s stake is withdrawn (an UNSTAKE or a ROLLCALL eviction), but the key is not free')
            log('  for a new STAKE: ' + heldKeyReason(judged, timing) + ' Nothing was sent.')
        }
    } else {
        const d = state.delegated[state.delegated.length - 1]
        log('  This pubkey is held by a delegation (action ' + d.action_index + ' from ' + d.source + '), so the indexer')
        log('  would reject a STAKE on it as already delegated. Revoke the delegation, or stake under a')
        log('  new signing key. Nothing was sent.')
    }
    log('')
}

function keyHeldResult(state, extra = {}) {
    const result = state.existing
        ? { staked: false, existing: state.existing }
        : { staked: false, delegated: state.delegated }
    const ownership = state.holderOwnership
    if (ownership && ownership.heldByOther) Object.assign(result, {
        heldByOther: true, owners: ownership.owners, ownerUnknown: ownership.ownerUnknown
    })
    return Object.assign(result, extra)
}

module.exports = { logKeyHeld, keyHeldResult }
