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
 * Config Service Database Defaults
 ********************************************************************/

'use strict'

const { assertContainerReachableDbHost } = require('./validation')

let crypto, XChainService, sidecars

const DEFAULT_HUB_ENDPOINTS = Object.freeze({
    mainnet: Object.freeze([
        'validator01.xchain.io:10021',
        'validator02.xchain.io:10022',
        'validator03.xchain.io:10023',
        'validator04.xchain.io:10024',
        'validator05.xchain.io:10025'
    ]),
    testnet: Object.freeze([
        'validator01.xchain.io:10002',
        'validator02.xchain.io:10002',
        'validator03.xchain.io:10002',
        'validator04.xchain.io:10002',
        'validator05.xchain.io:10002'
    ])
})

function configure(dependencies) {
    ({ crypto, XChainService, sidecars } = dependencies)
}

async function dbPasswordCanRotate() {
    return true
}

async function getOrCreateHubDbPass() {
    const hubLocalPath = sidecars.hubSidecarPath()
    const pass = await sidecars.readSidecarValue(hubLocalPath, "HUB_DB_PASS")
    if (pass) return pass
    return sidecars.adoptOrMintSidecarValues(
        hubLocalPath, ["HUB_DB_PASS"], () => crypto.randomBytes(24).toString('hex')
    ).values.HUB_DB_PASS
}

function generateDatabaseCredentials(defaultConfig, localFilePath) {
    const missing = ["DECODER_DB_PASS", "INDEXER_DB_PASS"].filter(key => !(key in defaultConfig))
    if (!missing.length) return
    const resolved = sidecars.adoptOrMintSidecarValues(
        localFilePath, missing, () => crypto.randomBytes(24).toString('hex'), value => value === undefined
    )
    Object.assign(defaultConfig, resolved.values)
}

function setIndexerHubPassword(defaultConfig, defaultValues, module) {
    if (module === XChainService.XCHAIN_INDEXER && !("HUB_DB_PASS" in defaultConfig)) {
        if (!defaultConfig["INDEXER_DB_PASS"]) throw new Error("INDEXER_DB_PASS was not generated")
        defaultConfig["HUB_DB_PASS"] = defaultConfig["INDEXER_DB_PASS"]
    }
}

function defaultHubUrls(network) {
    const normalized = typeof network === 'string' ? network.trim().toLowerCase() : ''
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_HUB_ENDPOINTS, normalized)) {
        throw new Error('HUB_SEED_URLS default is unavailable for network "' + (normalized || 'unset') + '"')
    }
    return DEFAULT_HUB_ENDPOINTS[normalized].map(endpoint => 'http://' + endpoint)
}

const HUB_URL_FORMAT = 'https://hub.example.com or http://hub.example.com:10000, with no path, user name or password'

// Without the parser's own error, which holds the whole address and with it any login written in it.
function invalidHubUrl() {
    return new Error('Invalid hub URL in HUB_API_URL or HUB_SEED_URLS; expected an address such as ' + HUB_URL_FORMAT)
}

function normalizeHubUrl(address) {
    let parsed
    try {
        parsed = new URL(typeof address === 'string' ? address.trim() : '')
    } catch {
        throw invalidHubUrl()
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname ||
        parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
        throw invalidHubUrl()
    }
    return parsed.origin
}

function validateHubApiSelection(defaultConfig, defaultValues, network) {
    if (!defaultConfig.HUB_API_URL) return
    const hubSeedUrls = "HUB_SEED_URLS" in defaultConfig
        ? defaultConfig.HUB_SEED_URLS
        : defaultValues.HUB_SEED_URLS
    if (!hubSeedUrls) return
    const seeds = []
    for (const item of String(hubSeedUrls).split(',')) {
        const value = item.trim()
        if (!value) continue
        if (value === 'default') seeds.push(...defaultHubUrls(network))
        else seeds.push(value)
    }
    const explicitUrl = normalizeHubUrl(defaultConfig.HUB_API_URL)
    if (!seeds.some(seed => normalizeHubUrl(seed) === explicitUrl)) {
        throw new Error('HUB_API_URL must also appear in HUB_SEED_URLS')
    }
}

function mergeDefaults(defaultConfig, defaultValues) {
    const hubSeedUrls = "HUB_SEED_URLS" in defaultConfig
        ? defaultConfig.HUB_SEED_URLS
        : defaultValues.HUB_SEED_URLS
    const hasHubSeedUrls = Boolean(hubSeedUrls)
    for (const key in defaultValues) {
        if (!(key in defaultConfig) && !(hasHubSeedUrls && key === "HUB_API_URL")) {
            defaultConfig[key] = defaultValues[key]
        }
    }
}

function applyExternalDatabase(defaultConfig, externalConfig) {
    const dbHostKeys = ['HUB_DB_HOST', 'DECODER_DB_HOST', 'INDEXER_DB_HOST', 'DATABASE_URL']
    const dbPortKeys = ['HUB_DB_PORT', 'DECODER_DB_PORT', 'INDEXER_DB_PORT', 'DATABASE_PORT']
    // Refuse a loopback host before it lands in a container env: every service container runs on a bridge network.
    if (dbHostKeys.some(key => key in defaultConfig)) assertContainerReachableDbHost(externalConfig.host)
    for (const key of dbHostKeys) {
        if (key in defaultConfig) defaultConfig[key] = externalConfig.host
    }
    for (const key of dbPortKeys) {
        if (key in defaultConfig) defaultConfig[key] = externalConfig.port
    }
}

module.exports = {
    configure, dbPasswordCanRotate, getOrCreateHubDbPass, generateDatabaseCredentials,
    setIndexerHubPassword, validateHubApiSelection, mergeDefaults, applyExternalDatabase,
    HUB_URL_FORMAT, normalizeHubUrl, defaultHubUrls
}
