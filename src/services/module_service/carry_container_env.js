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
 * XChain Node - Recreate Container Environment
 ********************************************************************/

'use strict'

const { execFile } = require('child_process')
const { promisify } = require('util')
const execFileAsync = promisify(execFile)
const { originIndexerNeverCarry } = require('../config_service/origin_indexer_env')

/**
 * Read a container's frozen environment as a plain object.
 *
 * @param {string} container Container id or name.
 * @param {{execFileAsync?: Function}} [deps]
 * @returns {Promise<Object<string,string>|null>}
 */
async function readContainerEnv(container, deps = {}) {
    if (!container) return null
    const runDocker = deps.execFileAsync || execFileAsync
    let stdout
    try {
        const result = await runDocker(
            'docker',
            ['inspect', '--type', 'container', '--format', '{{json .Config.Env}}', container]
        )
        stdout = result && typeof result === 'object' && 'stdout' in result ? result.stdout : result
    } catch {
        return null
    }
    let parsed
    try {
        parsed = JSON.parse(String(stdout).trim())
    } catch {
        return null
    }
    return envFromList(parsed)
}

// Docker's list of NAME=value entries as a plain object, or null when it is no list.
function envFromList(entries) {
    if (!Array.isArray(entries)) return null
    const env = {}
    for (const entry of entries) {
        const eqIndex = String(entry).indexOf('=')
        if (eqIndex <= 0) continue
        env[String(entry).substring(0, eqIndex)] = String(entry).substring(eqIndex + 1)
    }
    return env
}

/**
 * Merge a reused container's environment under the current configuration.
 *
 * @param {Object<string,*>} configuredEnv Current getDefaultConfig output.
 * @param {{reuseImage?: boolean, overwriteContainerId?: string|null, containerName?: string}} options
 * @param {{execFileAsync?: Function}} [deps]
 * @returns {Promise<Object<string,*>>}
 */
async function carryContainerEnv(configuredEnv, options = {}, deps = {}) {
    return (await carryContainerEnvWithProvenance(configuredEnv, options, deps)).env
}

function requestedDrops(value) {
    return new Set(String(value || '').split(',').map(name => name.trim()).filter(Boolean))
}

/**
 * Merge a reused container's environment and report which names were carried
 * from it. A requested drop applies only to a value absent from current config.
 */
async function carryContainerEnvWithProvenance(configuredEnv, options = {}, deps = {}) {
    const empty = { env: configuredEnv, carriedKeys: [], droppedKeys: [], unknownDropKeys: [] }
    if (options.reuseImage !== true) return empty
    const sources = [...new Set([options.overwriteContainerId, options.containerName].filter(Boolean))]
    for (const source of sources) {
        const carriedEnv = await readContainerEnv(source, deps)
        if (!carriedEnv) continue
        const drops = requestedDrops(deps.dropList)
        const neverCarry = new Set(Array.isArray(options.neverCarry) ? options.neverCarry : [])
        const carriedKeys = Object.keys(carriedEnv).filter(key => !(key in configuredEnv) && !drops.has(key) && !neverCarry.has(key))
        const droppedKeys = Object.keys(carriedEnv).filter(key => !(key in configuredEnv) && drops.has(key))
        const recognized = new Set([...Object.keys(carriedEnv), ...Object.keys(configuredEnv)])
        const unknownDropKeys = [...drops].filter(key => !recognized.has(key))
        const kept = Object.fromEntries(Object.entries(carriedEnv)
            .filter(([key]) => !droppedKeys.includes(key) && !neverCarry.has(key)))
        return { env: { ...kept, ...configuredEnv }, carriedKeys, droppedKeys, unknownDropKeys }
    }
    return empty
}

// Names a recreate never takes back from the old container: values the node derives on every run, and the
// origin indexer names a mainnet indexer must not inherit.
function neverCarryNames(module, network) {
    return ['SHUTDOWN_TIMEOUT_MS', 'HUB_ALLOW_UNAUTHENTICATED', 'HUB_API_KEY_PREVIOUS', ...originIndexerNeverCarry(module, network)]
}

module.exports = { readContainerEnv, envFromList, carryContainerEnv, carryContainerEnvWithProvenance, neverCarryNames }
