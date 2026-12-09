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
 * XChain Node - Hub consensus environment groups
 ********************************************************************/

const { DEFAULT_CONFIRMATIONS } = require('../../coins')
const { SHARED_REGTEST_GATE_ARMS, HUB_ONLY_REGTEST_GATE_ARMS } = require('../../config/regtest_gate_arms')

// Mirror xchain-hub's default and MIN_LIVE_CONFIRMATIONS.
const LIVE_CHECKPOINT_CONFIRMATIONS_FLOOR = 6

const CONSENSUS_ENV_GROUPS = [
    {
        keys: ['HUB_NETWORK'],
        why: 'names the deployment network for consensus activation gating (STAKE_WEIGHTED_QUORUM); ' +
            'the hub itself refuses to boot without it in VALIDATOR mode, but silently runs network-unaware in standalone mode'
    },
    {
        keys: ['ORACLE_MIN_SUBMISSIONS'],
        why: 'oracle price-round finalization threshold (hub default 2); a single-source venue that ' +
            'loses its ORACLE_MIN_SUBMISSIONS=1 override reverts to the default and NO ROUND EVER FINALIZES again'
    },
    {
        keys: ['ORACLE_ROUND_INTERVAL', 'ORACLE_SUBMISSION_WINDOW'],
        // Honored only on regtest (oracle/round_cadence.js warns and ignores the
        // env value everywhere else), so guarded only on regtest.
        honoredOn: ['regtest'],
        why: 'oracle round cadence, CONSENSUS-UNIFORM across a federation and honored on regtest only; a ' +
            'regtest hub that loses its override reverts to the mainnet-length default while its venue ' +
            'peers may still run the shorter one'
    },
    {
        keys: ['ORACLE_ALLOW_UNVERIFIED_PAIRS'],
        // The hub reads this escape hatch on regtest only and fails closed elsewhere.
        honoredOn: ['regtest'],
        why: 'regtest single-fetcher co-sign escape hatch; a hub that loses it resumes withholding co-sign ' +
            'on pairs it cannot verify, so rounds containing a brand-new pair stop finalizing'
    },
    { keys: ['XCHAIN_CONFIRMATIONS_BTC', 'XCHAIN_CONFIRMATIONS_LTC', 'XCHAIN_CONFIRMATIONS_DOGE'],
        honoredOn: ['regtest'],
        honoredWhenRaisedOn: ['mainnet', 'testnet'],
        raisedFloor: key => DEFAULT_CONFIRMATIONS[key.replace('XCHAIN_CONFIRMATIONS_', '')],
        why: 'per-coin confirmation depth followers enforce; losing a regtest override reverts to deeper ' +
            'defaults, while losing a live-network raise returns this validator to a shallower default'
    },
    {
        keys: ['CHECKPOINT_INTERVAL_BLOCKS', 'ANCHOR_CHECKPOINT_EVERY_N', 'ANCHOR_ELECTION_TOLERANCE_BLOCKS'],
        honoredOn: ['regtest'],
        why: 'state-checkpoint cadence and election tolerance, honored on regtest only; losing an override ' +
            'makes the hub decline venue peers as off-cadence or not elected/unlocked'
    },
    {
        keys: ['CHECKPOINT_CONFIRMATIONS'],
        honoredOn: ['regtest'],
        honoredWhenRaisedOn: ['mainnet', 'testnet'],
        raisedFloor: () => LIVE_CHECKPOINT_CONFIRMATIONS_FLOOR,
        why: 'checkpoint confirmation depth; losing a regtest override changes its depth, while losing a ' +
            'live-network raise returns this validator to the hub default of 6 and shallower checkpoints'
    },
    {
        keys: [...SHARED_REGTEST_GATE_ARMS, ...HUB_ONLY_REGTEST_GATE_ARMS],
        // The hub reads each arm from the environment on regtest only; every
        // other network takes the literal activation height.
        honoredOn: ['regtest'],
        why: 'regtest consensus activation and time gate arms, honored on regtest only; a regtest hub that loses one is ' +
            'silently de-armed and applies different consensus rules than the hub it replaced, which an ' +
            'armed indexer on the same venue reports as a rules MISMATCH'
    },
    {
        keys: ['ATTEST_RESPONSE_FORWARD_S_OVERRIDE', 'ATTEST_BATCH_WINDOW_S_OVERRIDE'],
        // The hub reads both from the environment on regtest only and pins the
        // frozen 120s margin and 3600s window everywhere else.
        honoredOn: ['regtest'],
        why: 'attestation response forward margin and batch window, frozen protocol constants every ' +
            'follower recomputes to bound a leader proposal, honored on regtest only; a regtest hub that ' +
            'loses its override reverts to the protocol value and its peers refuse its attestation rounds ' +
            'and batches, so the venue stops finalizing attestations'
    },
    {
        keys: ['XDEX_SEED_LOCAL_VALIDATOR', 'XDEX_SNAPSHOT_BLOCK'],
        // The hub gates both on a strict regtest network and fails closed elsewhere.
        honoredOn: ['regtest'],
        why: 'the regtest snapshot seams, honored on regtest only: XDEX_SNAPSHOT_BLOCK fixes the snapshot-block ' +
            'anchor that feeds the signed checkpoint and XDEX_SEED_LOCAL_VALIDATOR seeds this hub\'s own ' +
            'validator so a venue with no BTC can finalize at all; a regtest hub that loses either stops ' +
            'matching the venue it was deployed into and may never finalize again'
    },
    {
        keys: [
            'XCHAIN_PRICE_INDEXER_DB_HOST', 'XCHAIN_PRICE_INDEXER_DB_PORT', 'XCHAIN_PRICE_INDEXER_DB_NAME',
            'XCHAIN_PRICE_INDEXER_DB_USER', 'XCHAIN_PRICE_INDEXER_DB_PASS', 'XCHAIN_PRICE_INDEXER_DB_COIN'
        ],
        why: 'feeds the derived XCHAIN/USD price; unset is a supported "abstain from the pair" state for a ' +
            'hub that never had it, but a hub that WAS deriving the pair losing this source changes what it submits'
    },
    {
        keys: [
            'XCHAIN_PRICE_WINDOW_BLOCKS', 'XCHAIN_PRICE_CONFIRMATION_BUFFER',
            'XCHAIN_PRICE_BOOTSTRAP_SATS', 'XCHAIN_PRICE_MIN_BTC_VOLUME'
        ],
        // Honored only on regtest, so guarded only on regtest. See NETWORK-GATED
        // KEYS in the header: on any other network the hub pins these to the
        // constants.js values and warns, which makes a drop unable to change
        // anything and a refusal over one pure obstruction.
        honoredOn: ['regtest'],
        why: 'the CONSENSUS-UNIFORM XCHAIN/BTC derivation parameters, honored on regtest only; on a regtest ' +
            'venue losing one silently retunes the window, buffer, bootstrap price or supersession threshold ' +
            'this hub derives the pair with, which is what an e2e drill is measuring'
    }
]

module.exports = { CONSENSUS_ENV_GROUPS }
