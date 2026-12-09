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
 * XChain Node - Hub Consensus Env Guard
 *
 * Protects consensus-shaped hub settings from silent changes. Install and
 * update write the composed host config, so the guard refuses when that env
 * changes or drops a value the running container carries. Recreate carries
 * old values by default; XCHAIN_NODE_RECREATE_DROP_ENV can omit named carried
 * values, and this guard then requires the normal drift override for a
 * consensus-shaped removal.
 *
 * Values are never logged, only compared: XCHAIN_PRICE_INDEXER_DB_PASS is a credential.
 *
 * NETWORK-GATED KEYS
 * ------------------
 * Some of the passthrough vars are consensus-shaped only on the network where
 * the hub actually honors them. The four XCHAIN/BTC derivation parameters
 * (XCHAIN_PRICE_WINDOW_BLOCKS, _CONFIRMATION_BUFFER, _BOOTSTRAP_SATS,
 * _MIN_BTC_VOLUME) are the case that forced this: XchainPriceSource's
 * pinOffRegtest honors them ONLY when HUB_NETWORK is regtest, and pins them to
 * the constants.js values (with a "set but IGNORED" warning) on mainnet,
 * testnet and standalone alike. The round-cadence pair (ORACLE_ROUND_INTERVAL,
 * ORACLE_SUBMISSION_WINDOW), checkpoint cadence controls (CHECKPOINT_INTERVAL_BLOCKS,
 * ANCHOR_CHECKPOINT_EVERY_N, ANCHOR_ELECTION_TOLERANCE_BLOCKS), the attestation timing seams
 * (ATTEST_RESPONSE_FORWARD_S_OVERRIDE, ATTEST_BATCH_WINDOW_S_OVERRIDE), the
 * unverified-pair co-sign hatch (ORACLE_ALLOW_UNVERIFIED_PAIRS), the
 * snapshot seams (XDEX_SEED_LOCAL_VALIDATOR, XDEX_SNAPSHOT_BLOCK),
 * XCHAIN_CONFIRMATIONS_*, and the XC_*_ACTIVATION and XC_*_TIME gate arms
 * follow the same rule: the hub reads them from the environment on regtest.
 * Confirmation depths below the defaults are ignored on mainnet/testnet, but raised
 * XCHAIN_CONFIRMATIONS_* and CHECKPOINT_CONFIRMATIONS values are guarded there.
 * Standalone has no validator peers, so its values remain unguarded.
 *
 * Listing them unconditionally would be worse than leaving them out: this guard
 * counts a DROP as drift, so a mainnet hub whose container still carries a
 * stale, already-ignored XCHAIN_PRICE_BOOTSTRAP_SATS would have every future
 * recreate REFUSED over a value that cannot change anything.
 *
 * So the honored set is DERIVED from the network: a group may carry
 * `honoredOn`, and its keys enter the comparison only when the deploy's
 * effective network is in that list. The effective network is read from
 * HUB_NETWORK alone (this deploy's, else the running container's), never from
 * the coin/network the node command operates on, because HUB_NETWORK is what
 * the hub's own gate reads; the node's network would make the guard protect
 * keys a standalone hub (HUB_NETWORK unset) already ignores.
 ********************************************************************/

const { HUB_MODULE_NAME, HUB_CONSENSUS_DRIFT_ENV } = require('../config')
const { getDockerContainerImageName } = require('./config_service')
const { readContainerEnv } = require('./db_credential_drift')
const { CONSENSUS_ENV_GROUPS } = require('./hub_consensus_env_guard/consensus_env_groups')
const { getLogger } = require('../observability/logger');
const logger = getLogger();
// Escape hatch, shaped like DbCredentialDrift's, for an operator deliberately
// changing one of these values on a live hub rather than losing it by accident.
const DRIFT_OVERRIDE_ENV = 'XCHAIN_NODE_ALLOW_HUB_CONSENSUS_ENV_DRIFT'
// Tags the refusal, distinguishing it from an unrelated docker failure.
const DRIFT_ERROR_CODE = 'HUB_CONSENSUS_ENV_DRIFT'
const CONSENSUS_ENV_KEYS = CONSENSUS_ENV_GROUPS.flatMap(g => g.keys)
// The key whose value decides which of the network-gated groups apply. Guarded
// in its own right (the first group), so a deploy that would drop it is refused
// on that ground before any of its gating consequences matter.
const NETWORK_KEY = 'HUB_NETWORK'
/**
 * The network this deploy's hub will actually run as, lowercased, for deciding
 * which network-gated keys are in force. '' means standalone/unset, which every
 * gated group treats the same as a non-regtest network (the hub's own seams all
 * fail closed to the consensus pin there).
 *
 * @param {Object<string,string>} intended The env this deploy is about to write.
 * @param {Object<string,string>|null} [liveEnv] The running container's frozen env, if any.
 * @returns {string}
 */
function resolveHubNetwork(intended, liveEnv) {
    const fromIntended = (intended || {})[NETWORK_KEY]
    if (fromIntended !== undefined && fromIntended !== null && String(fromIntended) !== '') {
        return String(fromIntended).toLowerCase()
    }
    // The shell that invoked this deploy did not export it. The running
    // container's value is the next best evidence of what this hub IS: a
    // regtest hub whose recreate lost HUB_NETWORK still had its price knobs
    // honored a moment ago, and dropping one alongside is real drift.
    const fromLive = (liveEnv || {})[NETWORK_KEY]
    if (fromLive !== undefined && fromLive !== null && String(fromLive) !== '') {
        return String(fromLive).toLowerCase()
    }
    return ''
}
/**
 * Whether a consensus-shaped key is honored by a hub running on `network`.
 * An ungated group (no `honoredOn`) is honored everywhere.
 *
 * @param {string} key
 * @param {string} network Lowercased network name, '' for standalone/unset.
 * @param {string|number} [value] Value to test for groups with value-aware gates.
 * @returns {boolean}
 */
function isConsensusEnvKeyHonoredOn(key, network, value) {
    const group = CONSENSUS_ENV_GROUPS.find(g => g.keys.includes(key))
    if (!group || !group.honoredOn) return true
    const normalizedNetwork = String(network || '').toLowerCase()
    if (group.honoredOn.includes(normalizedNetwork)) return true
    if (!group.honoredWhenRaisedOn || !group.honoredWhenRaisedOn.includes(normalizedNetwork)) return false
    const parsed = parseInt(String(value), 10)
    const floor = group.raisedFloor && group.raisedFloor(key)
    return Number.isFinite(parsed) && Number.isFinite(floor) && parsed > floor
}
/**
 * The consensus-shaped keys in force on `network`: the flat list minus every
 * network-gated key this hub would ignore. Everything the guard walks (drift
 * comparison and the supply log alike) comes from here, so a key the hub
 * ignores is never reported as missing and never counted as drift when dropped.
 *
 * @param {string} network Lowercased network name, '' for standalone/unset.
 * @returns {string[]}
 */
function consensusEnvKeysForNetwork(network) {
    return CONSENSUS_ENV_KEYS.filter(key => isConsensusEnvKeyHonoredOn(key, network))
}
/**
 * Which of the consensus-shaped keys this deploy supplies vs. leaves for the
 * hub's own default. Pure: reads only the objects passed in.
 *
 * Scoped to the keys the deploy's network actually honors, so a mainnet deploy
 * is never told it "did not supply" a regtest-only derivation override.
 *
 * @param {Object<string,string>} intended The env this deploy is about to write.
 * @param {string} [network] Effective network; defaults to this deploy's own HUB_NETWORK.
 * @param {string[]} [carriedKeys] Names copied from the running container.
 * @returns {{supplied: string[], carried: string[], defaulted: string[]}}
 */
function describeConsensusEnvSupply(intended, network, carriedKeys = []) {
    const src = intended || {}
    const effectiveNetwork = network === undefined ? resolveHubNetwork(src, null) : network
    const scope = CONSENSUS_ENV_KEYS.filter(key =>
        isConsensusEnvKeyHonoredOn(key, effectiveNetwork, src[key]))
    const supplied = []
    const carried = []
    const defaulted = []
    const carriedSet = new Set(carriedKeys)
    for (const key of scope) {
        const v = src[key]
        if (v === undefined || v === null || v === '') defaulted.push(key)
        else if (carriedSet.has(key)) carried.push(key)
        else supplied.push(key)
    }
    return { supplied, carried, defaulted }
}
/**
 * Compare the env a deploy is about to write against the env a running hub
 * container already carries. Pure: no docker, no logging.
 *
 * A key only counts as drift when the LIVE container already carries a
 * non-empty value for it and the new deploy would write something different
 * (including nothing at all). A key the live container never carried is not
 * drift: that hub was already running without it, so there is nothing to lose.
 *
 * A key this hub's network does not honor is not drift either, whatever the
 * live container carries. Unsetting a variable the hub already throws away is
 * housekeeping, not a consensus change, and the guard must not stand in front
 * of it (see NETWORK-GATED KEYS in the header).
 *
 * @param {Object<string,string>} intended The env this deploy is about to write.
 * @param {Object<string,string>|null} liveEnv The running container's frozen env, or null.
 * @returns {Array<{key: string}>}
 */
function findHubConsensusEnvDrift(intended, liveEnv) {
    const drift = []
    if (!liveEnv) return drift
    const next = intended || {}
    const network = resolveHubNetwork(next, liveEnv)
    for (const key of CONSENSUS_ENV_KEYS) {
        const live = liveEnv[key]
        if (!isConsensusEnvKeyHonoredOn(key, network, live)) continue
        if (live === undefined || live === null || live === '') continue
        const nextValue = (next[key] === undefined || next[key] === null) ? '' : String(next[key])
        if (nextValue !== String(live)) drift.push({ key })
    }
    return drift
}
/**
 * Render the refusal. Names the KEYS only, never the values (one of them,
 * XCHAIN_PRICE_INDEXER_DB_PASS, is a credential).
 *
 * @param {Array<{key: string}>} drift
 * @returns {string}
 */
function formatHubConsensusEnvDriftError(drift) {
    const keys = drift.map(d => d.key)
    const lines = keys.map(k => `  - ${k}`)
    return (
        'Refusing to deploy xchain-hub: the RUNNING container already carries a value for the ' +
        'following consensus-shaped setting(s), and this deploy would silently change or drop them ' +
        "because they are missing (or different) in the invoking shell's environment:\n" +
        lines.join('\n') + '\n' +
        'Nothing has been changed. Export the SAME values this hub was deployed with before (check ' +
        '`docker inspect --format \'{{json .Config.Env}}\'` on the running container if unsure), or set ' +
        `${DRIFT_OVERRIDE_ENV}=1 to deploy with the new value(s) anyway (an intentional oracle re-tune).`
    )
}

/**
 * Print, on every hub deploy, exactly which consensus-shaped vars this run
 * supplies from the host env and which it leaves for the hub's own default.
 * Runs regardless of whether a container is already running, so a first
 * install gets the same observability a recreate does.
 *
 * @param {Object<string,string>} intended The env this deploy is about to write.
 * @param {string} [network] Effective network; defaults to this deploy's own HUB_NETWORK.
 */
function logConsensusEnvSupplyState(intended, network, carriedKeys = []) {
    const { supplied, carried, defaulted } = describeConsensusEnvSupply(intended, network, carriedKeys)
    if (defaulted.length > 0) {
        logger.warn(
            'WARNING: hub consensus-shaped settings NOT supplied by the invoking shell (the hub will use ' +
            `its own built-in default for each): ${defaulted.join(', ')}. If this hub previously ran with ` +
            'different values (a single-source regtest ORACLE_MIN_SUBMISSIONS=1, a shortened ' +
            'ORACLE_ROUND_INTERVAL/ORACLE_SUBMISSION_WINDOW or ANCHOR_ELECTION_TOLERANCE_BLOCKS, a shortened ATTEST_RESPONSE_FORWARD_S_OVERRIDE/' +
            'ATTEST_BATCH_WINDOW_S_OVERRIDE, XDEX_SEED_LOCAL_VALIDATOR, an explicit HUB_NETWORK, or a configured ' +
            'XCHAIN_PRICE_INDEXER_DB_* source), export them in THIS shell before deploying.'
        )
    }
    if (supplied.length > 0) {
        logger.info(`hub consensus-shaped settings supplied from the host env: ${supplied.join(', ')}`)
    }
    if (carried.length > 0) {
        logger.warn('WARNING: hub consensus-shaped settings carried from the running container and NOT supplied ' +
            `by the invoking shell: ${carried.join(', ')}. To remove one during recreate, name it in ` +
            'XCHAIN_NODE_RECREATE_DROP_ENV and set XCHAIN_NODE_ALLOW_HUB_CONSENSUS_ENV_DRIFT=1.')
    }
}

/**
 * Fail closed when a running hub container would silently lose a
 * consensus-shaped setting to this deploy. Always logs the supplied/defaulted
 * split first (observability for the no-running-container case too).
 *
 * @param {Object<string,string>} environmentVariables The env this deploy is about to write (getDefaultConfig output).
 * @param {{execFileAsync?: Function, env?: Object, containerName?: string}} [deps]
 * @returns {Promise<Array<{key: string}>>} the drift rows (empty when clean, or when overridden)
 */
async function assertNoHubConsensusEnvDrift(environmentVariables, deps = {}) {
    const env = deps.env || HUB_CONSENSUS_DRIFT_ENV

    const containerName = deps.containerName || getDockerContainerImageName(HUB_MODULE_NAME, null, null)
    const liveEnv = await readContainerEnv(containerName, deps)

    // Read the container BEFORE logging so the supply report is scoped to the
    // same network the drift comparison uses: a recreate whose shell dropped
    // HUB_NETWORK still resolves regtest from the running container, and its
    // regtest-only derivation overrides belong in the report. readContainerEnv
    // returns null rather than throwing, so this still logs on a fresh install.
    logConsensusEnvSupplyState(environmentVariables, resolveHubNetwork(environmentVariables, liveEnv), deps.carriedKeys)

    if (!liveEnv) return [] // no running hub container: fresh install, nothing to drift against

    const drift = findHubConsensusEnvDrift(environmentVariables, liveEnv)
    if (drift.length === 0) return drift

    if (env[DRIFT_OVERRIDE_ENV] === '1') {
        logger.info(formatHubConsensusEnvDriftError(drift))
        logger.info(`${DRIFT_OVERRIDE_ENV}=1 is set; deploying anyway.`)
        return drift
    }
    const error = new Error(formatHubConsensusEnvDriftError(drift))
    error.code = DRIFT_ERROR_CODE
    error.drift = drift
    throw error
}

/**
 * Whether an error came from this guard. Callers use it to suppress their own
 * fallback diagnosis, which would otherwise blame the wrong layer.
 *
 * @param {*} err
 * @returns {boolean}
 */
function isHubConsensusEnvDriftError(err) {
    return !!err && err.code === DRIFT_ERROR_CODE
}
module.exports = {
    DRIFT_OVERRIDE_ENV,
    DRIFT_ERROR_CODE,
    NETWORK_KEY,
    CONSENSUS_ENV_GROUPS,
    CONSENSUS_ENV_KEYS,
    resolveHubNetwork,
    isConsensusEnvKeyHonoredOn,
    consensusEnvKeysForNetwork,
    describeConsensusEnvSupply,
    findHubConsensusEnvDrift,
    formatHubConsensusEnvDriftError,
    logConsensusEnvSupplyState,
    assertNoHubConsensusEnvDrift,
    isHubConsensusEnvDriftError
}
