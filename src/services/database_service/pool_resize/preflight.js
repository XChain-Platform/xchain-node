'use strict'

// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every read the pool resize makes before it changes anything, and every reason to stop there.

const { parseSizeBytes, configuredPoolBytes, endpointRefusals } = require('./container_spec')
const { backupRefusals } = require('./backup_gate')
const { assertInspectedHubSource } = require('../../mainnet_hub_source')

const DATADIR = '/var/lib/mysql'
const HOST_MEMORY_RESERVE_BYTES = 4 * 1024 ** 3
// Services that write through a connection pool; an idle one may hold no connection at the moment it is read.
const DB_CLIENT_SERVICE = /(?:xchain-(?:decoder|indexer|sync|explorer)|(?:xchain|service)-hub)$/
// Handed the database settings along with every coin service, and they never open it.
const NEVER_A_DB_CLIENT = /xchain-(?:utxo-tracker|encoder|regtest-miner)$/
const DB_HOST_KEYS = new Set(['HUB_DB_HOST', 'DECODER_DB_HOST', 'INDEXER_DB_HOST', 'DATABASE_URL'])
const BUSY_PROCESSES = ['mariadb-dump', 'mysqldump', 'mariadb-backup', 'mariabackup', 'mariadb-upgrade']

function rootPassword(container) {
    for (const name of ['MYSQL_ROOT_PASSWORD', 'MARIADB_ROOT_PASSWORD']) {
        const entry = (container.Config.Env || []).find((e) => e.startsWith(name + '='))
        if (entry && entry.length > name.length + 1) return entry.slice(name.length + 1)
    }
    return null
}

function containerRefusals(container) {
    const refusals = []
    if (!container.State.Running || container.State.Restarting) refusals.push('the database container is not running')
    if (container.HostConfig.AutoRemove) refusals.push('the container has AutoRemove set, so stopping it would delete it')
    const mounts = container.Mounts || []
    const [mount] = mounts
    if (mounts.length !== 1 || mount.Type !== 'bind' || mount.Destination !== DATADIR || mount.RW !== true) {
        refusals.push(`mount: expected exactly one writable bind mount at ${DATADIR}, found ` +
            (mounts.map((m) => m.Type + ':' + m.Destination).join(', ') || 'none'))
    }
    if (!container.NetworkSettings.Networks[container.HostConfig.NetworkMode]) {
        refusals.push('network mode ' + container.HostConfig.NetworkMode + ' is not one of its attached networks')
    }
    if (!rootPassword(container)) refusals.push('env: the container carries no MariaDB root password, so readiness cannot be checked')
    refusals.push(...endpointRefusals(container))
    return refusals
}

function namesDatabase(container, aliases) {
    return (container.Config.Env || []).some((entry) => {
        const separator = entry.indexOf('=')
        if (separator < 1 || !DB_HOST_KEYS.has(entry.slice(0, separator))) return false
        const value = entry.slice(separator + 1)
        if (aliases.some((alias) => value === alias || value.startsWith(alias + ':'))) return true
        try { return aliases.includes(new URL(value).hostname) } catch { return false }
    })
}

function knownWriter(container) {
    return DB_CLIENT_SERVICE.test(container.Name)
}

function sameComposeProject(container, database) {
    const key = 'com.docker.compose.project'
    const left = (container.Config.Labels || {})[key]
    const right = (database.Config.Labels || {})[key]
    return !left || !right || left === right
}

function databaseAliases(database) {
    const aliases = new Set([database.Name.slice(1)])
    for (const network of Object.values(database.NetworkSettings.Networks)) {
        for (const alias of network.Aliases || []) aliases.add(alias)
    }
    return [...aliases]
}

function writerBudgetSeconds(container) {
    return container.Config.StopTimeout || 120
}

// Running containers to stop: the holders of a connection, plus known writer services configured for this server.
// Only containers on one of the database's own networks count: another stack on the host may call its database
// by the same alias, and none of its containers can reach this one.
async function discoverWriters(engine, database) {
    const shared = Object.keys(database.NetworkSettings.Networks)
    const running = (await engine.runningContainers()).filter((c) => c.Id !== database.Id &&
        shared.some((name) => name in (c.NetworkSettings.Networks || {})))
    const owners = new Map()
    for (const container of running) {
        for (const name of shared) {
            const address = (container.NetworkSettings.Networks[name] || {}).IPAddress
            if (address) owners.set(address, container)
        }
    }
    const writers = new Map()
    const unknown = new Set()
    const aliases = databaseAliases(database)
    const qualifies = (container) => knownWriter(container) && sameComposeProject(container, database) &&
        namesDatabase(container, aliases)
    for (const peer of await engine.establishedPeers(database.Id)) {
        const owner = owners.get(peer)
        if (owner && qualifies(owner)) writers.set(owner.Id, owner)
        else unknown.add(owner ? owner.Name.slice(1) : peer)
    }
    for (const container of running) {
        if (!namesDatabase(container, aliases)) continue
        if (knownWriter(container) && sameComposeProject(container, database)) writers.set(container.Id, container)
        else if (!NEVER_A_DB_CLIENT.test(container.Name)) unknown.add(container.Name.slice(1))
    }
    const list = [...writers.values()].map((c) => ({ id: c.Id, name: c.Name.slice(1), budget: writerBudgetSeconds(c) }))
    return { writers: list, unknown: [...unknown], refusals: [...writers.values()].flatMap(hubSourceRefusals) }
}

// The resize starts every writer again, and a mainnet indexer without a complete hub source must not be started.
function hubSourceRefusals(container) {
    try {
        assertInspectedHubSource(container.Name, container.Config.Env, true)
        return []
    } catch (err) {
        return ['hub source: ' + err.message]
    }
}

function memoryRefusals(available, targetBytes, currentBytes) {
    if (available === null || available === undefined) return ['memory: cannot read the free memory of this host']
    const needed = Math.max(0, targetBytes - currentBytes) + HOST_MEMORY_RESERVE_BYTES
    if (available >= needed) return []
    const gib = (bytes) => (bytes / 1024 ** 3).toFixed(1)
    return [`memory: ${gib(available)} GiB is free and the change needs ${gib(needed)} GiB with its reserve`]
}

// The gates that need the running server: its password, its databases' backups and its clients.
async function serverRefusals(engine, database, password, options) {
    if (!(await engine.ping(database.Id, password))) {
        return { refusals: ['env: the root password in the container env does not authenticate against the running server'] }
    }
    const databases = await engine.databases(database.Id, password)
    const refusals = await backupRefusals({
        dir: options.backupDir, databases, maxAgeMinutes: options.backupMaxAgeMinutes, now: engine.now()
    })
    const { writers, unknown, refusals: sourceRefusals } = await discoverWriters(engine, database)
    refusals.push(...sourceRefusals)
    for (const peer of unknown) refusals.push(`client: ${peer} points at the database but is not a known writer`)
    const busy = (await engine.processNames(database.Id)).filter((name) => BUSY_PROCESSES.includes(name))
    if (busy.length) refusals.push('client: ' + busy.join(', ') + ' is running inside the database container')
    return { refusals, databases, writers }
}

// { refusals } when the run must not start, { unchanged } when there is nothing to do, else the plan.
async function preflight(engine, options) {
    const database = await engine.inspect(options.container)
    if (!database) return { refusals: ['no container named ' + options.container] }
    const targetBytes = parseSizeBytes(options.size)
    if (!targetBytes || targetBytes < 128 * 1024 ** 2) {
        return { refusals: [`size: "${options.size}" is not a pool size of at least 128M, such as 8G`] }
    }
    const refusals = containerRefusals(database)
    const currentBytes = configuredPoolBytes(database.Config.Cmd)
    if (!refusals.length && currentBytes === targetBytes) return { refusals, unchanged: true }
    if ((await engine.imageId(database.Config.Image)) !== database.Image) {
        refusals.push(`image: ${database.Config.Image} no longer names the image the container runs`)
    }
    refusals.push(...memoryRefusals(await engine.availableMemory(), targetBytes, currentBytes))
    if (refusals.length) return { refusals }
    const password = rootPassword(database)
    const server = await serverRefusals(engine, database, password, options)
    return { database, password, targetBytes, ...server }
}

module.exports = { preflight, rootPassword, discoverWriters }
