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
 * XChain Node - Plain Mainnet Hub
 *
 * A mainnet hub refuses to start without an API key and without a
 * capability file. `validator init` writes both; this supplies them for a
 * hub that is no validator, at deploy time only, so no read command writes.
 ********************************************************************/

'use strict'

const fs = require('fs')
const path = require('path')
const config = require('../../config')
const { ensureHubApiKey, applyHubApiKeyFromSidecar } = require('../config_service')
const validatorService = require('../validator_service')
const { getLogger } = require('../../observability/logger')
const logger = getLogger()

// Outside config/validator/, so this file never makes a host look half initialized
// and a later `validator init` starts from its own file.
const PLAIN_CAPS_DIR = path.join(config.configDir, 'hub-capabilities')
const PLAIN_CAPS_CONTAINER_DIR = '/hub-capabilities'
const DEFAULT_CAPS_BASENAME = 'capabilities.json'
const OPERATOR_CAPS_BASENAME = 'operator-capabilities.json'

function hasValue(value) {
    return value !== undefined && value !== ''
}

// A hub declared keyless by its operator keeps refusing to start on mainnet: with a
// capability file it would come up with open write methods on a published port.
function isDeclaredKeyless(env) {
    return !hasValue(env.HUB_API_KEY) && String(env.HUB_ALLOW_UNAUTHENTICATED || '').toLowerCase() === 'true'
}

// A half present or disabled validator state is not plain, and neither is a host whose
// running hub is a validator while its state directory is missing: those stay refused.
function isPlainMainnetHub(env, containerEnv) {
    return String(env.HUB_NETWORK || '').toLowerCase() === config.Network.MAINNET
        && !hasValue(env.P2P_VALIDATOR_ADDR)
        && !hasValue((containerEnv || {}).P2P_VALIDATOR_ADDR)
        && validatorService.validatorModeReport().mode === 'standalone'
}

function isPlainCapabilityPath(value) {
    return String(value || '').startsWith(PLAIN_CAPS_CONTAINER_DIR + '/')
}

// The host directory to mount for the file named in the hub's env, or null when the
// file is not one of ours. A directory, because a mounted single file breaks `docker cp`.
function getPlainCapabilityMountDir(env) {
    return isPlainCapabilityPath(env.HUB_CAPABILITY_CONFIG) ? PLAIN_CAPS_DIR : null
}

// Put the capability file in place and return the path the hub reads. A file named by
// the operator is copied at every deploy; the default is written once, and only its mode is ever changed.
function placeCapabilityFile() {
    fs.mkdirSync(PLAIN_CAPS_DIR, { recursive: true })
    const operatorFile = config.hostEnv().HUB_CAPABILITY_CONFIG
    if (hasValue(operatorFile)) {
        let content
        try { content = fs.readFileSync(operatorFile, 'utf8') } catch (err) {
            throw new Error('HUB_CAPABILITY_CONFIG names ' + operatorFile + ', which cannot be read on this host (' +
                err.code + '). Correct the path, or remove the variable to use the default file.', { cause: err })
        }
        const target = path.join(PLAIN_CAPS_DIR, OPERATOR_CAPS_BASENAME), partial = target + '.' + process.pid + '.part'
        fs.writeFileSync(partial, content, { mode: 0o600 })
        // The mode of the operator's file, never wider than 0600. Renamed, so a read-only copy can be replaced.
        fs.chmodSync(partial, (fs.statSync(operatorFile).mode & 0o600) | 0o400)
        fs.renameSync(partial, target)
        return PLAIN_CAPS_CONTAINER_DIR + '/' + OPERATOR_CAPS_BASENAME
    }
    const defaultFile = path.join(PLAIN_CAPS_DIR, DEFAULT_CAPS_BASENAME)
    if (!fs.existsSync(defaultFile)) {
        fs.writeFileSync(defaultFile, JSON.stringify(validatorService.defaultCapabilityConfig([], null), null, 2), { mode: 0o600 })
        logger.info('Wrote the default hub capability file, with every duty switched off, to ' + defaultFile)
    }
    fs.chmodSync(defaultFile, 0o600)
    return PLAIN_CAPS_CONTAINER_DIR + '/' + DEFAULT_CAPS_BASENAME
}

// Give the hub a key, and this process the same one: the config push that follows the
// deploy reads it from the host env. The key of a container being replaced is kept,
// because the services already running on this host present that one.
async function supplyHubApiKey(env, containerEnv, droppedKeys) {
    const known = droppedKeys.includes('HUB_API_KEY') ? undefined : (containerEnv || {}).HUB_API_KEY
    const key = await ensureHubApiKey(known)
    await applyHubApiKeyFromSidecar(env)
    await applyHubApiKeyFromSidecar(config.hostEnv())
    if (key.generated) {
        logger.info('Generated the hub API key into ' + key.path + ' (mode 0600). Services installed from now on ' +
            'receive it; run `xchain-node update all` for any that were installed before.')
    }
}

/**
 * Complete the env of a plain mainnet hub. Every other hub env comes back untouched.
 *
 * @param {Object<string,*>} env the env this deploy is about to write
 * @param {Object<string,string>|null} containerEnv env of the container being replaced, if any
 * @param {{droppedKeys?: string[]}} [options] names the operator asked not to carry over
 * @returns {Promise<Object<string,*>>}
 */
async function completePlainMainnetHubEnv(env, containerEnv, { droppedKeys = [] } = {}) {
    if (!isPlainMainnetHub(env, containerEnv)) return env
    if (isDeclaredKeyless(env)) {
        logger.warn('WARNING: HUB_ALLOW_UNAUTHENTICATED=true is set for a mainnet hub with no HUB_API_KEY, so no ' +
            'capability file is supplied and the hub will refuse to start. Remove HUB_ALLOW_UNAUTHENTICATED to ' +
            'have a key generated, or set HUB_API_KEY.')
        return env
    }
    const completed = { ...env }
    if (!hasValue(completed.HUB_API_KEY)) await supplyHubApiKey(completed, containerEnv, droppedKeys)
    if (!hasValue(completed.HUB_CAPABILITY_CONFIG) || isPlainCapabilityPath(completed.HUB_CAPABILITY_CONFIG)) {
        completed.HUB_CAPABILITY_CONFIG = placeCapabilityFile()
    }
    return completed
}

// Whether an existing plain mainnet hub container was created without what it needs to
// start. Restarting it cannot help, because a container keeps the env it was created with.
function lacksPlainMainnetSettings(env, containerEnv) {
    if (!containerEnv) return false
    const effective = { ...env, HUB_NETWORK: env.HUB_NETWORK || containerEnv.HUB_NETWORK }
    if (!isPlainMainnetHub(effective, containerEnv) || isDeclaredKeyless(effective)) return false
    return !hasValue(containerEnv.HUB_API_KEY) || !hasValue(containerEnv.HUB_CAPABILITY_CONFIG)
}

// Whether this deploy turns a plain mainnet hub that is absent, or cannot start, into one that runs.
function startsPlainMainnetHub(env, containerEnv) {
    return isPlainMainnetHub(env, containerEnv) && !isDeclaredKeyless(env) &&
        (!containerEnv || lacksPlainMainnetSettings(env, containerEnv))
}

module.exports = {
    PLAIN_CAPS_DIR, PLAIN_CAPS_CONTAINER_DIR,
    completePlainMainnetHubEnv, getPlainCapabilityMountDir, lacksPlainMainnetSettings, startsPlainMainnetHub
}
