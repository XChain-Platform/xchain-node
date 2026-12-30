/*********************************************************************
 * Copyright © 2025–2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 ********************************************************************/

'use strict'

const {
    commandOutput, dockerName, safeDatabaseName, tablePresent
} = require('./reset_hub_checkpoint_database')
const { prepareHubStateStorage } = require('./reset_hub_validator_state')
const { assertInspectedHubSource } = require('../services/mainnet_hub_source')

const DOWN_STATES = new Set(['created', 'dead', 'exited'])

function live(container) {
    return !DOWN_STATES.has(String(container.State || '').toLowerCase())
}

function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function parseContainerList(result) {
    return commandOutput(result).split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line))
}

function parseMirrorChains(value) {
    if (value === undefined || value === null) return null
    const pairs = String(value).split(',').map(item => item.trim()).filter(Boolean)
    if (!pairs.length || pairs.some(pair => !/^(?:bitcoin|litecoin|dogecoin):(?:mainnet|testnet|regtest)$/.test(pair))) {
        throw new Error('reset hub-checkpoints: --mirror-chains must be comma-separated chain:network pairs')
    }
    return new Set(pairs)
}

function railStack(containers, hub, deps, mirrorChains) {
    const prefix = deps.NODE_PREFIX
    const database = containers.find(container => dockerName(container) === prefix + '-database')
    if (!database && !deps.EXTERNAL_DB) {
        throw new Error(`reset hub-checkpoints: no database container found for ${dockerName(hub)}`)
    }
    const escaped = escapeRegExp(prefix)
    const indexer = new RegExp('^' + escaped
        + '-(bitcoin|litecoin|dogecoin)-(mainnet|testnet|regtest)-xchain-indexer$')
    const indexers = containers.filter((container) => {
        const match = dockerName(container).match(indexer)
        return match && (!mirrorChains || mirrorChains.has(`${match[1]}:${match[2]}`))
    })
    const explorer = containers.find(container => dockerName(container) === prefix + '-xchain-explorer')
    const mirrors = indexers.concat(explorer && (!mirrorChains || indexers.length) ? [explorer] : [])
    const suffix = '-' + deps.HUB_MODULE_NAME
    const peer = new RegExp('^' + escaped + escapeRegExp(suffix) + '-[a-z]$')
    const peers = containers.filter(container => peer.test(dockerName(container)))
    return { hub, peers, database, mirrors }
}

function railStacks(containers, deps, mirrorChains) {
    const ownHub = deps.NODE_PREFIX + '-' + deps.HUB_MODULE_NAME
    const hubs = containers.filter(container => dockerName(container) === ownHub)
    const stacks = hubs.map(hub => railStack(containers, hub, deps, mirrorChains))
    if (!stacks.length) throw new Error(`reset hub-checkpoints: no rail hub container named ${ownHub} was found`)
    if (mirrorChains) {
        const matched = new Set()
        for (const stack of stacks) {
            for (const mirror of stack.mirrors) {
                const match = dockerName(mirror).match(/-(bitcoin|litecoin|dogecoin)-(mainnet|testnet|regtest)-xchain-indexer$/)
                if (match) matched.add(`${match[1]}:${match[2]}`)
            }
        }
        const unmatched = [...mirrorChains].filter(pair => !matched.has(pair))
        if (unmatched.length) {
            throw new Error(`reset hub-checkpoints: no mirror target found for ${unmatched.join(', ')}`)
        }
    }
    return stacks
}

async function containerEnvironment(container, deps) {
    const id = container.ID || dockerName(container)
    const result = await deps.execFileAsync('docker', [
        'inspect', '--type', 'container', '--format', '{{json .Config.Env}}', id
    ])
    const entries = JSON.parse(commandOutput(result).trim())
    if (!Array.isArray(entries)) throw new Error(`container ${id} returned no environment array`)
    return Object.fromEntries(entries.map((entry) => {
        const separator = String(entry).indexOf('=')
        return separator < 1 ? null : [String(entry).slice(0, separator), String(entry).slice(separator + 1)]
    }).filter(Boolean))
}

async function prepareHubDatabases(stack, tables, deps) {
    stack.hubDatabases = []
    stack.hubStateStorage = []
    for (const hub of [stack.hub].concat(stack.peers)) {
        const env = await containerEnvironment(hub, deps)
        const database = safeDatabaseName(env.HUB_DB_NAME, `${dockerName(hub)} HUB_DB_NAME`)
        stack.hubDatabases.push(database)
        if (tables.withValidatorState) {
            stack.hubStateStorage.push(await prepareHubStateStorage(hub, env, deps))
        }
    }
}

async function prepareMirrorDatabases(stack, deps) {
    const candidates = new Set()
    for (const mirror of stack.mirrors.filter(item => dockerName(item).endsWith('-xchain-indexer'))) {
        const env = await containerEnvironment(mirror, deps)
        // The reset stops a live indexer and starts it again, so check it while nothing is stopped or dropped.
        if (live(mirror)) assertInspectedHubSource(dockerName(mirror), Object.entries(env).map(pair => pair.join('=')), true)
        const database = safeDatabaseName(env.INDEXER_DB_NAME, `${dockerName(mirror)} INDEXER_DB_NAME`)
        candidates.add(database)
        candidates.add(safeDatabaseName(database + '_HubMirror', `${dockerName(mirror)} HubMirror`))
    }
    stack.mirrorDatabases = candidates
}

async function prepareHubTables(stack, tables, deps) {
    for (const database of stack.hubDatabases) {
        for (const table of tables.hub) {
            if (!(await tablePresent(stack, database, table, deps))) {
                throw new Error(`reset hub-checkpoints: ${database}.${table} does not exist`)
            }
        }
    }
}

async function prepareMirrorTables(stack, tables, deps) {
    stack.mirrorTables = []
    for (const database of stack.mirrorDatabases) {
        for (const table of tables.mirror) {
            if (await tablePresent(stack, database, table, deps)) stack.mirrorTables.push({ database, table })
        }
    }
}

async function prepareCheckpointTargets(stacks, tables, deps) {
    for (const stack of stacks) {
        await prepareHubDatabases(stack, tables, deps)
        await prepareMirrorDatabases(stack, deps)
    }
    for (const stack of stacks) {
        await prepareHubTables(stack, tables, deps)
        await prepareMirrorTables(stack, tables, deps)
    }
}

function checkpointPlan(stacks, tables) {
    const plan = []
    for (const stack of stacks) {
        for (const database of stack.hubDatabases) {
            for (const table of tables.hub) plan.push({ stack, database, table })
        }
        for (const { database, table } of stack.mirrorTables) plan.push({ stack, database, table })
    }
    return plan
}

module.exports = {
    live,
    checkpointPlan,
    parseContainerList,
    parseMirrorChains,
    prepareCheckpointTargets,
    railStacks
}
