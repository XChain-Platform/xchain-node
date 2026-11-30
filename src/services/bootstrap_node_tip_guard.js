/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 * XChain Node - Bootstrap restore: coin-node tip guard
 *
 * A bootstrap restore puts a service at the archive's end height in minutes.
 * The coin node next to it, on a fresh mainnet install, is syncing from zero
 * and can be days below that height. Until the decoder and tracker learned to
 * wait out a node in initial block download, a service restored
 * above its node read the node's lower tip as a reorg the first time the RPC
 * answered, rolled back to the safe-depth ceiling, and wrote a durable halt.
 * That was the DEFAULT first-install path on mainnet, not a race.
 *
 * At restore time both numbers exist: the archive now carries its end height
 * (BootstrapArchiveMeta) and the coin node container answers
 * getblockchaininfo. This guard compares them BEFORE the restore touches the
 * store and gives one of four verdicts:
 *
 *   ok             the node is at or past the archive; nothing to say
 *   behind-wait    the node is below the archive and the service can safely wait
 *                  for its node or decoder: restore, and name that dependency
 *   behind-refuse  the node is below the archive and the service would read
 *                  its lower tip as a reorg, either because its image does
 *                  not wait (older than that fix) or because the node is not
 *                  in initial block download (the decoder and tracker wait
 *                  only then): refuse the restore, the service syncs forward
 *                  from its start height as the node catches up, and the
 *                  summary says how to take the restore later
 *   unknown        the archive carries no height, its bootstrap.json claims
 *                  another module, coin or network, or the node cannot be
 *                  asked: restore as before (the restore's own signature and
 *                  identity checks still decide), one line says why
 *
 * Whether the service waits is read from the service itself: an image with
 * the fix publishes `node_catching_up` on its status surface (null when not
 * waiting), so its presence is the capability. When the surface cannot be read,
 * the target container's package.json version decides. Platform-stream releases from 0.16.0
 * through 0.x carry the wait; legacy 1.x releases predate it. The indexer always passes because it follows its decoder.
 *
 * Escape hatch: XCHAIN_NODE_SKIP_NODE_TIP_GUARD=1 (loudly warned), matching
 * the other XCHAIN_NODE_SKIP_* gates.
 ********************************************************************/

const { execFile } = require('child_process')
const { promisify } = require('util')
const fs = require('fs')
const path = require('path')
const execFileAsync = promisify(execFile)

const { XChainService, NODE_MODULE_NAME } = require('../config')
const gate = require('./bootstrap_health_gate');
const archiveMeta = require('./bootstrap_archive_meta');
const config = require('../config');
const { sleep } = require('../utils/helpers')
const configService = require('./config_service')
const state = require('../state'), versionService = require('./version_service')
const { getLogger } = require('../observability/logger');
const logger = getLogger();

// How each coin image's CLI reaches its daemon. Mirrors the HEALTHCHECK line
// in crypto_nodes/<coin>/Dockerfile, which is the same call and the proof the
// arguments work inside the container.
const NODE_CLI_ARGS = {
    bitcoin:  ['bitcoin-cli', '-conf=/etc/bitcoin/bitcoin.conf', '-datadir=/root/.bitcoin/'],
    litecoin: ['litecoin-cli', '-conf=/etc/litecoin/litecoin.conf'],
    dogecoin: ['dogecoin-cli', '-conf=/etc/dogecoin/dogecoin.conf']
}

// First release whose decoder and utxo-tracker wait out a node in initial
// block download instead of reconciling a reorg that never happened.
const CATCH_UP_WAIT_SINCE = [0, 16, 0]
// Major 1 is the older legacy stream until a platform 1.0.0 release exists.
const PLATFORM_STREAM_BEFORE = [1, 0, 0]

// The service status surface is asked a few times: `install` starts the
// container and restores right after, so the API may still be coming up.
const STATUS_PROBE_ATTEMPTS = 3
const STATUS_PROBE_DELAY_MS = 5000
const VERDICT = Object.freeze({
    OK:            'ok',
    BEHIND_WAIT:   'behind-wait',
    BEHIND_REFUSE: 'behind-refuse',
    UNKNOWN:       'unknown',
    SKIPPED:       'skipped'
})

function guardSkipped() {
    const raw = String(config.XCHAIN_NODE_SKIP_NODE_TIP_GUARD).trim().toLowerCase()
    return raw === '1' || raw === 'true' || raw === 'yes'
}

function defaultRunner(cmd, args) {
    return execFileAsync(cmd, args, { timeout: 20000, maxBuffer: 4 * 1024 * 1024 })
}

// { blocks, headers, initialblockdownload } from the coin node container's own
// CLI. Throws with a reason when the container is missing or the daemon does
// not answer (still loading, RPC not up yet).
async function readCoinNodeChainInfo(coin, network, { runner = defaultRunner, getModuleContainer } = {}) {
    const cliArgs = NODE_CLI_ARGS[coin]
    if (!cliArgs) throw new Error(`no node CLI known for coin ${coin}`)
    const lookup = getModuleContainer || state.db.getModuleContainer.bind(state.db)
    const containerId = await lookup(NODE_MODULE_NAME, coin, network)
    if (!containerId) throw new Error(`no ${coin}/${network} node container is registered`)
    const { stdout } = await runner('docker', ['exec', containerId, ...cliArgs, 'getblockchaininfo'])
    let info
    try {
        info = JSON.parse(String(stdout))
    } catch {
        throw new Error('getblockchaininfo did not return JSON')
    }
    const blocks = Number(info && info.blocks)
    if (!Number.isFinite(blocks) || blocks < 0) throw new Error('getblockchaininfo carried no usable block height')
    return {
        blocks,
        headers: Number.isFinite(Number(info.headers)) ? Number(info.headers) : null,
        initialblockdownload: info.initialblockdownload === true
    }
}

function parseSemver(version) {
    const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version || '').trim())
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

function versionAtLeast(version, floor) {
    const v = parseSemver(version)
    if (!v) return false
    for (let i = 0; i < 3; i++) {
        if (v[i] > floor[i]) return true
        if (v[i] < floor[i]) return false
    }
    return true
}

// Does this service wait out a catching-up node? The status surface is the
// authority when it can be read; the version is the fallback.
function serviceWaitsOutCatchUp(module, { statusPayload = null, version = null } = {}) {
    if (module === XChainService.XCHAIN_INDEXER) return true
    if (statusPayload && typeof statusPayload === 'object') {
        return Object.prototype.hasOwnProperty.call(statusPayload, 'node_catching_up')
    }
    return versionAtLeast(version, CATCH_UP_WAIT_SINCE) && !versionAtLeast(version, PLATFORM_STREAM_BEFORE)
}

// Pure comparison; everything above feeds it.
function evaluateNodeTipAgainstArchive({ archiveHeight, chainInfo, serviceWaits, module }) {
    if (!Number.isInteger(archiveHeight)) {
        return { verdict: VERDICT.UNKNOWN, detail: 'the archive carries no end height (published before bootstrap.json existed), so it cannot be compared with the node' }
    }
    if (!chainInfo || !Number.isFinite(chainInfo.blocks)) {
        return { verdict: VERDICT.UNKNOWN, detail: `the coin node did not answer, so its tip cannot be compared with the archive height ${archiveHeight}` }
    }
    const nodeHeight = chainInfo.blocks
    if (nodeHeight >= archiveHeight) return { verdict: VERDICT.OK, archiveHeight, nodeHeight, gap: 0 }
    const gap = archiveHeight - nodeHeight
    const ibd = chainInfo.initialblockdownload === true
    const position = `the coin node is at ${nodeHeight}${ibd ? ' (initial block download)' : ''}, ${gap} blocks below the archive's ${archiveHeight}`
    const later = `it now syncs forward from its start height as the node catches up. To take the restore later, wait for the node to pass ${archiveHeight} ` +
                  `and re-run install with XCHAIN_NODE_FORCE_BOOTSTRAP=1, or pass --no-bootstrap to install to stop it trying`
    if (!serviceWaits) {
        return {
            verdict: VERDICT.BEHIND_REFUSE, archiveHeight, nodeHeight, gap, ibd,
            detail: `${position}, and this ${module} image does not wait out a catching-up node (it would read the node's lower tip as a reorg and halt); ${later}`
        }
    }
    // The decoder and tracker wait only while the node reports initial block
    // download. The indexer follows its decoder in either node state.
    if (ibd || module === XChainService.XCHAIN_INDEXER) {
        const indexer = module === XChainService.XCHAIN_INDEXER
        const waitsOn = indexer && !ibd ? 'decoder' : 'node'
        const waitDetail = !indexer ? `the ${module} waits until the node passes ${archiveHeight} and then continues`
            : ibd ? `its xchain-decoder waits out the node's initial block download, and the indexer waits for that decoder to pass ${archiveHeight}`
                : `the node is not in initial block download, so its xchain-decoder does not wait for it; the indexer starts above the node and waits for that decoder to pass ${archiveHeight}`
        const psDetail = waitsOn === 'node' ? ', which `xchain-node ps` shows as WAITING FOR NODE' : ''
        return { verdict: VERDICT.BEHIND_WAIT, archiveHeight, nodeHeight, gap, ibd, waitsOn,
            detail: `${position}; ${waitDetail}${psDetail}`
        }
    }
    return {
        verdict: VERDICT.BEHIND_REFUSE, archiveHeight, nodeHeight, gap, ibd,
        detail: `${position}, and the node is not in initial block download, so the ${module} would read its lower tip as a rollback rather than wait; ${later}`
    }
}

// The service's own status payload, or null when it cannot be read within the
// attempts. Rides the same probe the health gate and `ps` use.
async function probeServiceCapability(module, coin, network, { runner = defaultRunner, getModuleContainer, getDefaultConfig, probeServiceStatus, attempts = STATUS_PROBE_ATTEMPTS, delayMs = STATUS_PROBE_DELAY_MS } = {}) {
    const probe = probeServiceStatus || gate.probeServiceStatus
    const portKey = gate.MODULE_API_PORT_KEY[module]
    if (!portKey) return null
    const cfg = getDefaultConfig || configService.getDefaultConfig
    const lookup = getModuleContainer || state.db.getModuleContainer.bind(state.db)
    let containerId
    let port
    try {
        containerId = await lookup(module, coin, network)
        const config = await cfg(module, coin, network)
        port = config && config[portKey]
    } catch {
        return null
    }
    if (!containerId || !port) return null
    for (let i = 0; i < attempts; i++) {
        try {
            const payload = await probe(containerId, port, runner)
            if (payload && typeof payload === 'object') return payload
        } catch { /* not up yet */ }
        if (i + 1 < attempts) await sleep(delayMs)
    }
    return null
}

// The archive's claimed end height, or a detail naming the target its claimed
// identity contradicts. Both come from the unsigned bootstrap.json, so a
// mismatch only ever stops the comparison; it never refuses or retires anything.
async function readArchiveClaim(archivePath, target, deps) {
    const meta = deps.readBootstrapArchiveMeta || archiveMeta.readBootstrapArchiveMeta
    let parsed = null
    try {
        parsed = await meta(archivePath)
    } catch { /* no metadata is "unknown", handled by the caller */ }
    let mismatch = null
    try {
        const identity = (deps.compareArchiveIdentity || archiveMeta.compareArchiveIdentity)(parsed, target)
        if (identity && identity.status === 'mismatch') {
            const fields = identity.mismatches.map((m) => `${m.field} ${m.archive}`).join(', ')
            mismatch = `the archive's bootstrap.json declares ${fields} (unverified), not this ${target.module} ${target.coin}/${target.network} restore, ` +
                       `so its height is not compared with the coin node; the restore's signature and identity checks decide whether it is used`
        }
    } catch { /* an unreadable identity compares the height as before */ }
    return { archiveHeight: parsed ? parsed.height : null, mismatch }
}

// Whether the service waits out this node. Asked only when the answer can
// change the verdict: the indexer always passes, and a node out of initial
// block download is refused whatever the image can do.
async function readServiceWaits({ coin, network, module }, archiveHeight, chainInfo, deps) {
    if (module === XChainService.XCHAIN_INDEXER || !Number.isInteger(archiveHeight) || !chainInfo) return true
    if (chainInfo.blocks >= archiveHeight || chainInfo.initialblockdownload !== true) return true
    const payload = await (deps.probeServiceCapability || probeServiceCapability)(module, coin, network, deps)
    let version = null
    if (!payload) {
        try {
            const lookup = deps.getModuleContainer || state.db.getModuleContainer.bind(state.db)
            const containerId = await lookup(module, coin, network)
            const readVersion = deps.getContainerModuleVersion || versionService.getContainerModuleVersion
            if (containerId) version = await readVersion(module, coin, network, containerId)
        } catch { /* unknown version reads as "does not wait" */ }
    }
    return serviceWaitsOutCatchUp(module, { statusPayload: payload, version })
}
// The whole assessment for one restore, never throwing: reads the archive
// height, asks the node, asks the service, compares, prints the verdict
// (all but a refusal, which the caller prints once the archive is verified).
// Returns { verdict, refuse, detail, archiveHeight, nodeHeight, gap, ibd, waitsOn }.
async function assessNodeTipForRestore({ coin, network, module, archivePath }, deps = {}) {
    if (guardSkipped()) {
        logger.info('WARNING: XCHAIN_NODE_SKIP_NODE_TIP_GUARD is set: the archive height is NOT compared with the coin node tip.')
        return { verdict: VERDICT.SKIPPED, refuse: false, detail: 'node tip guard skipped by XCHAIN_NODE_SKIP_NODE_TIP_GUARD' }
    }
    const { archiveHeight, mismatch } = await readArchiveClaim(archivePath, { module, coin, network }, deps)
    if (mismatch) {
        logger.info(`Note: ${mismatch}.`)
        return { verdict: VERDICT.UNKNOWN, refuse: false, detail: mismatch }
    }

    let chainInfo = null
    let nodeProblem = null
    if (Number.isInteger(archiveHeight)) {
        try {
            chainInfo = await (deps.readCoinNodeChainInfo || readCoinNodeChainInfo)(coin, network, deps)
        } catch (err) {
            nodeProblem = err && err.message ? err.message : String(err)
        }
    }

    const serviceWaits = await readServiceWaits({ coin, network, module }, archiveHeight, chainInfo, deps)
    const result = evaluateNodeTipAgainstArchive({ archiveHeight, chainInfo, serviceWaits, module })
    if (result.verdict === VERDICT.UNKNOWN && nodeProblem) result.detail = `${result.detail} (${nodeProblem})`
    result.refuse = result.verdict === VERDICT.BEHIND_REFUSE

    switch (result.verdict) {
        case VERDICT.OK:
            logger.info(`Coin node tip ${result.nodeHeight} is at or past the archive height ${result.archiveHeight}.`)
            break
        case VERDICT.BEHIND_WAIT:
            logger.info(`WARNING: ${result.detail}.`)
            break
        case VERDICT.BEHIND_REFUSE:
            // Printed by the caller after the signature check: the archive height is only a claim here.
            break
        default:
            logger.info(`Note: ${result.detail}.`)
    }
    return result
}

function movedPortTarget(environmentVariables, constants) {
    const ticker = String(environmentVariables.INDEXER_COIN || '')
    const network = String(environmentVariables.INDEXER_NETWORK || '')
    const coin = Object.entries(constants.CoinTickerSymbol || {})
        .find(([, value]) => String(value) === ticker)?.[0]
    return coin && network ? { coin, network } : null
}

function configuredPortKeys(...fileContents) {
    const keys = new Set()
    for (const contents of fileContents) {
        for (const line of String(contents || '').split(/\r?\n/)) {
            const at = line.indexOf('=')
            if (at > 0) keys.add(line.substring(0, at))
        }
    }
    return keys
}

function createMovedPortClaim(baseClaimFreeHostPorts, deps = {}) {
    return function claimFreeHostPortsWithFollowups(conflicts, portArgs, requested, published, claim) {
        if (!claim || conflicts.length === 0) {
            return baseClaimFreeHostPorts(conflicts, portArgs, requested, published, claim)
        }

        const constants = deps.constants || config
        const target = movedPortTarget(claim.environmentVariables, constants)
        const configDir = deps.configDir || constants.configDir
        const configPath = target && configDir
            ? path.resolve(configDir, `${target.coin}-${target.network}`)
            : null
        const readConfigFile = deps.readConfigFile || ((file) => {
            try { return fs.readFileSync(file, 'utf8') } catch { return '' }
        })
        const explicitKeys = configuredPortKeys(
            configPath ? readConfigFile(configPath) : '',
            configPath ? readConfigFile(configPath + '.local') : '')
        const ports = claim.registry?.[claim.module]?.docker?.ports || []
        const originalConflicts = conflicts.slice()
        const movable = conflicts.filter(({ hostPort }) => ports.some((entry) =>
            hostPortClaim.isMovablePort(entry) && !explicitKeys.has(entry.host) &&
            String(claim.environmentVariables[entry.host]) === hostPort))
        const candidates = new Set(movable)
        const before = new Map(ports.map(entry => [entry.host, claim.environmentVariables[entry.host]]))

        baseClaimFreeHostPorts(movable, portArgs, requested, published, claim)
        const unresolved = new Set(movable)
        conflicts.splice(0, conflicts.length,
            ...originalConflicts.filter(conflict => !candidates.has(conflict) || unresolved.has(conflict)))

        const movedValues = {}
        for (const entry of ports) {
            if (before.get(entry.host) !== claim.environmentVariables[entry.host]) {
                movedValues[entry.host] = claim.environmentVariables[entry.host]
            }
        }
        if (target && Object.keys(movedValues).length > 0) {
            const service = deps.configService || configService
            service.upsertSidecarValues(configPath + '.local', movedValues)
        }
        return conflicts
    }
}

function installMovedPortClaim(hostPortClaim, deps = {}) {
    const current = hostPortClaim.claimFreeHostPorts
    const base = current.baseClaimFreeHostPorts || current
    if (!current.baseClaimFreeHostPorts) {
        hostPortClaim.claimFreeHostPorts = createMovedPortClaim(base, deps)
        hostPortClaim.claimFreeHostPorts.baseClaimFreeHostPorts = base
    }
    return hostPortClaim.claimFreeHostPorts
}

const hostPortClaim = require('./module_service/host_port_claim')
installMovedPortClaim(hostPortClaim)

module.exports = {
    VERDICT,
    NODE_CLI_ARGS,
    CATCH_UP_WAIT_SINCE,
    PLATFORM_STREAM_BEFORE,
    readCoinNodeChainInfo,
    serviceWaitsOutCatchUp,
    evaluateNodeTipAgainstArchive,
    probeServiceCapability,
    assessNodeTipForRestore,
    // Exported for tests
    parseSemver,
    versionAtLeast,
    guardSkipped
}
