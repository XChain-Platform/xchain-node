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
 *********************************************************************
 * mainnet_hub_source.js - Which hub a mainnet indexer reads its records from.
 *
 * A mainnet indexer applies records that only validators sign: validator set
 * checkpoints, token rules and transfers between chains. The hub of a node that
 * is no validator does not hold them and still reports itself complete, so an
 * indexer following it goes on with wrong results. Refuse that deploy.
 ********************************************************************/

'use strict'

const path = require('path')
const { execFile } = require('child_process')
const { promisify } = require('util')
const config = require('../config')
const { XChainService, Network } = config
const { HUB_URL_FORMAT } = require('./config_service/database')
const { isLocalHubUrl, isHubAddress } = require('./hub_address')
const { noteStopped } = require('./hub_service/push_refusal')
const validatorService = require('./validator_service')
const { readContainerEnv, envFromList } = require('./module_service/carry_container_env')
const { getLogger } = require('../observability/logger')
const logger = getLogger()

// Address of a public read-only source of the complete records, such as 'https://host.example'.
// Once set, it is the default for every mainnet indexer whose operator named no source.
const PUBLIC_MAINNET_HUB_SOURCE = ''

const NO_HUB_SOURCE_ERROR_CODE = 'MAINNET_HUB_SOURCE_MISSING'
const UNREADABLE_ERROR_CODE = 'MAINNET_HUB_SOURCE_UNREADABLE'
const NOT_STOPPED_ERROR_CODE = 'MAINNET_HUB_SOURCE_NOT_STOPPED'

const MAINNET_INDEXER_NAME = new RegExp('-([a-z]+)-' + Network.MAINNET + '-' + XChainService.XCHAIN_INDEXER + '$')

function hasValue(value) {
    return value !== undefined && value !== null && String(value).trim() !== ''
}

function isMainnetIndexer(module, network) {
    return module === XChainService.XCHAIN_INDEXER && network === Network.MAINNET
}

// A mainnet validator's own hub takes the records from its peers, so its indexers may follow it.
function localHubIsMainnetValidator() {
    if (validatorService.validatorModeReport().mode !== 'validator') return false
    const hubNetwork = config.HUB_NETWORK || (validatorService.getValidatorSettings() || {}).network
    return !hasValue(hubNetwork) || String(hubNetwork).toLowerCase() === Network.MAINNET
}

// The seed list as the indexer reads it: empty items do not count.
function seedList(env) {
    return String(env.HUB_SEED_URLS || '').split(',').map(url => url.trim()).filter(Boolean)
}

// Which setting holds something that is no hub address, or null. Names the place, never the value,
// because an address may carry a password.
function invalidSetting(env) {
    if (hasValue(env.HUB_API_URL) && !isHubAddress(env.HUB_API_URL)) return 'HUB_API_URL'
    const index = seedList(env).findIndex(url => url !== 'default' && !isHubAddress(url))
    return index < 0 ? null : 'entry ' + (index + 1) + ' of HUB_SEED_URLS'
}

// The indexer mirrors HUB_API_URL first and goes to the seeds when that hub fails; with neither it
// runs with no mirror at all. So one address of this node anywhere among them is one too many.
function lacksHubSource(env) {
    const sources = seedList(env).concat(hasValue(env.HUB_API_URL) ? [env.HUB_API_URL] : [])
    return sources.length === 0 || invalidSetting(env) !== null || sources.some(isLocalHubUrl)
}

function describeMissingSource(coin, env, remedy) {
    const file = path.join(config.configDir, coin + '-mainnet'), invalid = invalidSetting(env)
    if (invalid) {
        return 'xchain-indexer (' + coin + ' mainnet) cannot use ' + invalid + ': it is not a hub address. Expected an ' +
            'address such as ' + HUB_URL_FORMAT + '. HUB_SEED_URLS takes several, separated by commas. ' +
            'Correct it in ' + file + ' or in the .env file of xchain-node. ' + remedy
    }
    return 'xchain-indexer (' + coin + ' mainnet) has no complete source of hub records. It would follow the xchain-hub of ' +
        'this node, which is not a validator and does not hold the records only validators sign (validator set ' +
        'checkpoints, token rules, transfers between chains), so its results would be wrong or it would stop. ' +
        'Set HUB_SEED_URLS to the address of a hub on another host that holds the complete mainnet records, and ' +
        'HUB_FEED_API_KEY if that hub asks for a key, in ' + file + '. Remove every address of this node from ' +
        'HUB_SEED_URLS and HUB_API_URL. The .env file of xchain-node works too on a host that runs mainnet only. ' + remedy
}

function refusal(message, code = NO_HUB_SOURCE_ERROR_CODE) {
    const error = new Error('REFUSING to run: ' + message)
    error.code = code
    return error
}

function unreadableRefusal(coin) {
    return refusal('docker did not say which hub xchain-indexer (' + coin + ' mainnet) reads its records from, so it is not ' +
        'known whether its results would be right. Check that docker answers, then run the same command again.', UNREADABLE_ERROR_CODE)
}

function notStoppedRefusal(coin) {
    return refusal('docker could not stop xchain-indexer (' + coin + ' mainnet), which would go on with wrong results once ' +
        'the hub of this node is up. The hub was left as it was. Stop that indexer with `xchain-node stop xchain-indexer ' +
        coin + ' mainnet`, then run the same command again.', NOT_STOPPED_ERROR_CODE)
}

/**
 * Settle the address a mainnet indexer about to be created reads its hub records from.
 *
 * `configured` is the env composed from the config files, `env` the same with the values
 * carried over from a container being recreated.
 *
 * @param {{module: string, network: string, configured: object, env: object, publicSource?: string}} deploy
 * @returns {object} the env to deploy, the same object when nothing changes
 */
function applyMainnetHubSource({ module, network, configured, env, publicSource = PUBLIC_MAINNET_HUB_SOURCE }) {
    if (!isMainnetIndexer(module, network)) return env
    const { HUB_API_URL: address, ...withoutAddress } = env
    // The config files name no HUB_API_URL, so the one the old container holds is not wanted
    // any more. The indexer would mirror it ahead of the seeds the operator just set.
    if (hasValue(address) && !('HUB_API_URL' in configured)) {
        logger.info('HUB_API_URL of the old indexer container is not in the config files and is not carried over')
        return withoutAddress
    }
    const seeds = seedList(env)
    // A seed list only the old container held: the composed default address would outrank it.
    if (seeds.length) return !hasValue(configured.HUB_SEED_URLS) && isLocalHubUrl(address) ? withoutAddress : env
    if (!hasValue(publicSource) || !lacksHubSource(env) || localHubIsMainnetValidator()) return env
    return { ...withoutAddress, HUB_SEED_URLS: publicSource }
}

function needsSource(module, network, env) {
    return isMainnetIndexer(module, network) && lacksHubSource(env) && !localHubIsMainnetValidator()
}

// Refuse before the first module of an install is built, not after a node and a decoder.
async function assertInstallHasHubSource(servicesList, { db, getDefaultConfig }) {
    for (const coin in servicesList) {
        for (const network in servicesList[coin]) {
            const module = servicesList[coin][network].find(name => isMainnetIndexer(name, network))
            if (!module || await db.getModuleContainer(module, coin, network)) continue
            const env = await getDefaultConfig(module, coin, network)
            const deployed = applyMainnetHubSource({ module, network, configured: env, env })
            if (!needsSource(module, network, deployed)) continue
            throw refusal(describeMissingSource(coin, deployed, 'Then run the same command again. No ' + coin + ' service was ' +
                'installed. The other services do not need the source: install node, xchain-utxo-tracker, xchain-decoder ' +
                'and xchain-encoder by name to start the chain download already.'))
        }
    }
}

function recreateRemedy(coin) {
    return 'Then run `xchain-node recreate xchain-indexer ' + coin + ' mainnet`.'
}

// xchain-node leaves a wrong indexer that already runs to its operator, so the refusal has to name it.
function describeRunning(coin, running) {
    if (running === false) return ''
    const stop = '`xchain-node stop xchain-indexer ' + coin + ' mainnet`'
    if (running) return ' The indexer that is already installed is still running. Do not trust its results. Stop it with ' + stop + '.'
    return ' If the indexer that is already installed is still running, do not trust its results. Stop it with ' + stop + '.'
}

// What docker says about one container. `gone` only when docker itself says there is none.
async function inspectIndexer(containerId, { execFileAsync = promisify(execFile) } = {}) {
    let gone = false
    const ask = (...args) => execFileAsync(...args).catch((err) => {
        gone = gone || /no such (container|object)/i.test(String((err && (err.message || err.stderr)) || err))
        throw err
    })
    const env = await readContainerEnv(containerId, { execFileAsync: ask })
    async function running() {
        try {
            const out = await ask('docker', ['inspect', '--type', 'container', '--format', '{{json .State.Running}}', containerId])
            return { true: true, false: false }[String(out && typeof out === 'object' ? out.stdout : out).trim()]
        } catch { return gone ? false : undefined }
    }
    return { env, gone, running }
}

// Refuse a mainnet indexer that would read an incomplete hub, before anything is torn down.
// `containers` are the names the indexer being replaced may go by.
async function assertDeployHasHubSource({ module, coin, network }, env, containers, deps = {}) {
    if (!needsSource(module, network, env)) return
    let note = ''
    for (const containerId of new Set(containers.filter(Boolean))) {
        const old = await inspectIndexer(containerId, deps)
        if (old.gone) continue
        note = old.env && !lacksHubSource(old.env) ? ' The indexer that is already installed was left as it is.'
            : describeRunning(coin, await old.running())
        break
    }
    throw refusal(describeMissingSource(coin, env, 'Then run the same command again.' + note))
}

// Refuse to start a container that was created without a source, as an older xchain-node did.
async function assertContainerHasHubSource({ module, coin, network }, containerId, deps = {}) {
    if (!isMainnetIndexer(module, network) || !containerId || localHubIsMainnetValidator()) return
    const { env, gone, running } = await inspectIndexer(containerId, deps)
    if (gone) return
    if (!env) throw unreadableRefusal(coin)
    if (lacksHubSource(env)) throw refusal(describeMissingSource(coin, env, recreateRemedy(coin) + describeRunning(coin, await running())))
}

/**
 * The same check on what `docker inspect` already returned, for callers that know a container by its
 * name only. A container that is no mainnet indexer passes.
 *
 * @param {string} name container name, with or without the leading slash
 * @param {string[]|null} envList its `.Config.Env`
 * @param {boolean} [running]
 */
function assertInspectedHubSource(name, envList, running) {
    const match = MAINNET_INDEXER_NAME.exec(String(name))
    if (!match || localHubIsMainnetValidator()) return
    const env = envFromList(envList), coin = match[1]
    if (!env) throw unreadableRefusal(coin)
    if (lacksHubSource(env)) throw refusal(describeMissingSource(coin, env, recreateRemedy(coin) + describeRunning(coin, running)))
}

// A dead hub holds its indexers still. Before that hub is brought up, stop the mainnet
// indexers that would go on from it with wrong results.
async function stopFollowersOfLocalHub({ db, stopIndexer, ...deps }) {
    const rows = (await db.getAllModuleContainers(null, null)).filter(row => isMainnetIndexer(row.module, row.network))
    for (const { module, coin, network, container_id: containerId } of rows) {
        const { env, gone, running } = await inspectIndexer(containerId, deps)
        if (gone) continue
        if (!env) throw unreadableRefusal(coin)
        if (!lacksHubSource(env)) continue
        const wasRunning = await running() !== false
        // docker_service answers a failed stop with stopped: false and does not throw.
        const outcome = await stopIndexer(module, coin, network, containerId)
        if (outcome.stopped === false) throw notStoppedRefusal(coin)
        if (!wasRunning) continue
        noteStopped({ module, coin, network })
        logger.warn('Stopped the indexer before the hub comes up. ' + describeMissingSource(coin, env, recreateRemedy(coin)))
    }
}

module.exports = {
    PUBLIC_MAINNET_HUB_SOURCE, NO_HUB_SOURCE_ERROR_CODE, UNREADABLE_ERROR_CODE,
    applyMainnetHubSource, assertInstallHasHubSource, assertDeployHasHubSource, assertContainerHasHubSource,
    assertInspectedHubSource, stopFollowersOfLocalHub
}
