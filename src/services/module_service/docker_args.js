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
 * Clone, build, install and uninstall XChain modules
 ********************************************************************/

let fs = require('fs')
let path = require('path')
const { isIP } = require('net')
let { SERVICE_REGISTRY } = require('../../config')
let { getUtxoTrackerVolumeName, getHubDataVolumeName } = require('../config_service')
let { getPublishedHostPorts, getAllBoundHostPorts } = require('../docker_service')
const {
    configureDependencies: configureHealthchecks,
    SERVICE_HEALTHCHECK, resolveStartPeriod, buildHealthcheckArgs
} = require('./indexer_healthcheck')
const {
    claimFreeHostPorts, parsePortSpec, requestedHostPorts, reservedHostPorts
} = require('./host_port_claim')
const requiredGetUtxoTrackerVolumeName = getUtxoTrackerVolumeName
const requiredGetHubDataVolumeName = getHubDataVolumeName
const requiredGetPublishedHostPorts = getPublishedHostPorts
const requiredGetAllBoundHostPorts = getAllBoundHostPorts
let config = require('../../config');
let validatorService = require('../validator_service')
const { getPlainCapabilityMountDir, PLAIN_CAPS_CONTAINER_DIR } = require('../hub_service/plain_mainnet_hub')
const { getLogger } = require('../../observability/logger');
let logger = getLogger();

function configureDependencies(dependencies) {
    ({
        fs, path, SERVICE_REGISTRY,
        getUtxoTrackerVolumeName = requiredGetUtxoTrackerVolumeName,
        getHubDataVolumeName = requiredGetHubDataVolumeName,
        getPublishedHostPorts = requiredGetPublishedHostPorts,
        getAllBoundHostPorts = requiredGetAllBoundHostPorts, config, validatorService,
        logger
    } = dependencies)
    configureHealthchecks({ config, logger })
}

// Fail fast on host-port collisions before `docker run`, including duplicate
// bindings in one request. On a single-stack host this is otherwise a no-op; on
// a multi-stack host (two NODE_PREFIX stacks, or a
// service container hand-created outside xchain-node) two containers can request
// the same host port, which `docker run` only surfaces as a cryptic "port is
// already allocated" AFTER the image build wastes minutes. `selfName` is the
// container we're (re)creating (excluded so re-installs/updates of the same
// service don't flag themselves; the old container is still running when this
// check runs and is removed by name right before `docker run`, so its ports are
// also free for a replacement claim). `claim` lets buildAndUp move a busy
// on-request port (host_port_claim.js).
async function assertNoHostPortConflicts(portArgs, selfName, claim = null) {
    const requested = requestedHostPorts(portArgs)
    if (requested.length === 0) return
    const published = await getPublishedHostPorts()
    const conflicts = []
    for (const hostPort of requested) {
        const holders = published.get(hostPort)
        if (!holders) continue
        const others = [...holders].filter(n => n !== selfName)
        if (others.length > 0) conflicts.push({ hostPort, holders: others })
    }
    const claimContext = claim && {
        ...claim, selfName, registry: SERVICE_REGISTRY, logger,
        reserved: conflicts.length > 0 ? reservedHostPorts(await getAllBoundHostPorts(), selfName) : new Set()
    }
    if (claimFreeHostPorts(conflicts, portArgs, requested, published, claimContext).length > 0) {
        const lines = conflicts.map(c => `  host port ${c.hostPort} is already published by: ${c.holders.join(', ')}`)
        throw new Error(
            'Host port conflict: cannot publish the following port(s):\n' +
            lines.join('\n') + '\n' +
            'Another stack or container already binds them on this host. Override the colliding ' +
            'port(s) in config/<coin>-<network> (e.g. EXPLORER_PORT_HTTP/HTTPS, INDEXER_PORT, HUB_PORT, P2P_PORT, ' +
            'DECODER_PORT, ENCODER_PORT, UTXO_TRACKER_PORT, SYNC_PORT) and re-run, or stop the conflicting container first.'
        )
    }
}

// LOG_LEVEL / LOG_FORMAT / METRICS_ENABLED / XCHAIN_LOG_PATCH are read by every
// service's observability shim, and nothing carries them from the deploy host
// into a container unless they are named here: they appear in no module config
// store, so the shim stands on its compiled defaults and an operator has no way
// to raise a single box to debug, switch it to NDJSON, or expose /metrics
// without editing code.
//
// Resolution is narrowest-first: a value already in the per-install module
// config store wins, so an operator who pinned LOG_LEVEL for one coin keeps it;
// otherwise the deploy host's own environment supplies it. When neither sets a
// name nothing is fabricated, keeping the container env as small as it is today
// and leaving the shim defaults (LOG_LEVEL=info, LOG_FORMAT=text,
// METRICS_ENABLED=false, XCHAIN_LOG_PATCH=1) in force. Values ride the same
// bare `--env NAME` path as every other key, so none of them reach argv.
const OBSERVABILITY_ENV_KEYS = ['LOG_LEVEL', 'LOG_FORMAT', 'METRICS_ENABLED', 'XCHAIN_LOG_PATCH']

function resolveObservabilityEnv(environmentVariables, hostEnv = config.OBSERVABILITY_ENV) {
    const overlay = {}
    for (const key of OBSERVABILITY_ENV_KEYS) {
        if (environmentVariables && key in environmentVariables) continue
        const raw = hostEnv[key]
        if (raw === undefined || raw === '') continue
        overlay[key] = String(raw)
    }
    return overlay
}

// Build the per-service docker-run port/volume/ulimit args from the
// table-driven SERVICE_REGISTRY (constants.js) instead of a hand-maintained
// switch/case. A module with no `docker` facet (or no registry entry, e.g.
// the one-shot e2e-test runner) yields empty arg arrays. `singleton` tells the
// caller to clear coin/network before container-name and network resolution
// (shared hub/explorer/sync containers). Preserves the previous exact
// semantics: `always` ports push unconditionally, other ports push only when
// both env keys are present, the hub data mount uses its config-service name,
// and the two hub-only conditional mounts (validator capability config and
// operator signer dir) resolve here where ValidatorService and the filesystem
// are available.
function appendDockerPorts(portArgs, docker, environmentVariables) {
    for (const p of docker.ports || []) {
        if (p.always || (p.host in environmentVariables && p.container in environmentVariables)) {
            portArgs.push('-p', `${environmentVariables[p.host]}:${environmentVariables[p.container]}`)
        }
    }
}

function bindPublishedPortToHost(portArgs, hostPort, containerPort, bindHost, label = 'Published port') {
    if (isIP(String(bindHost)) !== 4) {
        throw new Error(`Invalid ${label} bind host: ${bindHost} (must be an IPv4 address)`)
    }
    const pair = `${hostPort}:${containerPort}`
    for (let i = 1; i < portArgs.length; i++) {
        if (portArgs[i - 1] !== '-p' || portArgs[i] !== pair) continue
        portArgs[i] = `${bindHost}:${pair}`
        return
    }
    throw new Error(`${label} mapping was not found: ${pair}`)
}

function bindPublishedPortToLoopback(portArgs, hostPort, containerPort) {
    bindPublishedPortToHost(portArgs, hostPort, containerPort, '127.0.0.1', 'Hub API port')
}

function appendCapabilityVolume(volumeArgs, environmentVariables) {
    // Validator mode: mount the capability config (read-only) so the
    // hub's HUB_CAPABILITY_CONFIG path resolves inside the container.
    // No-op for a standalone hub (no validator configured).
    //
    // The DIRECTORY holding capabilities.json is what gets mounted, not
    // the file. A single-file bind mount permanently breaks `docker cp`
    // against this container - Docker recreates each mount destination
    // as a directory during a copy, collides with the file and aborts
    // with "mkdirat validator/capabilities.json: file exists" for EVERY
    // path, not just the mounted one. ValidatorService keeps that
    // directory holding nothing but the capability config, so the
    // validator's signing.key never enters the container.
    // A plain mainnet hub mounts its own directory by the same rule.
    const plainCapsDir = getPlainCapabilityMountDir(environmentVariables)
    if (plainCapsDir) {
        volumeArgs.push('-v', `${plainCapsDir}:${PLAIN_CAPS_CONTAINER_DIR}:ro`)
    } else if ('HUB_CAPABILITY_CONFIG' in environmentVariables) {
        const { getCapabilityConfigMountDir, CAPS_CONTAINER_DIR } = validatorService
        const capsHostDir = getCapabilityConfigMountDir()
        if (capsHostDir) {
            volumeArgs.push('-v', `${capsHostDir}:${CAPS_CONTAINER_DIR}:ro`)
        }
    }
}

function appendDockerVolumes(volumeArgs, docker, environmentVariables, coin, network) {
    for (const v of docker.volumes || []) {
        if (v.hostKey) {
            volumeArgs.push('-v', `${environmentVariables[v.hostKey]}:${v.container}`)
        } else if (v.hostFn === 'utxoTrackerVolume') {
            // Volume name derivation lives in one place (ConfigService), consumed
            // here and by resetModules + BootstrapService, so a non-default
            // NODE_PREFIX can never drift between them.
            volumeArgs.push('-v', `${getUtxoTrackerVolumeName(coin, network)}:${v.container}`)
        } else if (v.hostFn === 'hubDataVolume') {
            volumeArgs.push('-v', `${getHubDataVolumeName()}:${v.container}`)
        } else if (v.type === 'hubCapabilityConfig') {
            appendCapabilityVolume(volumeArgs, environmentVariables)
        } else if (v.type === 'hubSignerDir') {
            // Operator signer for the on-chain DOGE publishers (PRICE v0 / ANCHOR).
            // The directory carries the operator's signer.js plus its own
            // node_modules and key file, so the whole directory is mounted
            // read-only; ConfigService sets HUB_SIGNER_MODULE to the matching
            // in-container path. No-op when unconfigured.
            if (config.XCHAIN_NODE_HUB_SIGNER_DIR && fs.existsSync(config.XCHAIN_NODE_HUB_SIGNER_DIR)) {
                volumeArgs.push('-v', `${config.XCHAIN_NODE_HUB_SIGNER_DIR}:/XChainHub/operator-signer:ro`)
            } else {
                // The signer `validator init` wrote. Its signer.js requires the
                // SDK, resolved from a node_modules mounted beside it: this
                // package's own node_modules, so init never has to run npm and
                // the container sees exactly the SDK the CLI uses. The SDK mount
                // lands INSIDE the read-only signer mount, which docker can only
                // do when the mountpoint already exists on the host (otherwise
                // container creation fails outright); getSignerMountDir()
                // guarantees that directory before naming the mount.
                const { getSignerMountDir, SIGNER_CONTAINER_DIR } = validatorService
                const signerDir = getSignerMountDir()
                if (signerDir) {
                    const nodeModules = path.join(__dirname, '../../../node_modules')
                    volumeArgs.push('-v', `${signerDir}:${SIGNER_CONTAINER_DIR}:ro`)
                    volumeArgs.push('-v', `${nodeModules}:${SIGNER_CONTAINER_DIR}/node_modules:ro`)
                }
            }
        }
    }
}

function appendDockerUlimits(ulimitArgs, docker) {
    for (const u of docker.ulimits || []) {
        ulimitArgs.push('--ulimit', u)
    }
}

function buildModuleDockerArgs(module, environmentVariables, coin, network) {
    const portArgs = []
    const volumeArgs = []
    const ulimitArgs = []
    const docker = (SERVICE_REGISTRY[module] || {}).docker
    if (!docker) return { portArgs, volumeArgs, ulimitArgs, singleton: false }

    appendDockerPorts(portArgs, docker, environmentVariables)
    appendDockerVolumes(volumeArgs, docker, environmentVariables, coin, network)
    appendDockerUlimits(ulimitArgs, docker)
    return { portArgs, volumeArgs, ulimitArgs, singleton: !!docker.singleton }
}

module.exports = {
    configureDependencies,
    SERVICE_HEALTHCHECK,
    resolveStartPeriod,
    OBSERVABILITY_ENV_KEYS,
    resolveObservabilityEnv,
    buildHealthcheckArgs,
    buildModuleDockerArgs,
    bindPublishedPortToHost,
    bindPublishedPortToLoopback,
    parsePortSpec,
    assertNoHostPortConflicts
}
