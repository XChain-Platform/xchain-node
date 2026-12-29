'use strict'

// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

// In-memory stand-in for the docker engine the pool resize drives. It records every
// mutating call and fails the run if two containers ever serve one datadir at once.

const fs = require('fs')
const os = require('os')
const path = require('path')
const zlib = require('zlib')

const DB = 'xchain-node-database'
const IMAGE_ID = 'sha256:' + '8'.repeat(64)
const PASSWORD = 'root-secret-value-0123456789abcd'
const DATABASES = ['XChain_BTC_Mainnet_Indexer', 'XChain_Hub', 'mysql', 'xchain_node']
const NOW = Date.parse('2026-01-10T12:00:00Z')
// Every coin service is handed these, whether or not it opens a database.
const COIN_DB_ENV = ['HUB_DB_HOST=mariadb', 'DECODER_DB_HOST=mariadb', 'INDEXER_DB_HOST=mariadb', 'DATABASE_URL=mariadb']

function databaseContainer(overrides = {}) {
    return {
        Id: 'd'.repeat(64),
        Name: '/' + DB,
        Image: IMAGE_ID,
        Config: {
            Image: DB, Hostname: 'mariadb', Cmd: ['--max-connections=500'], Entrypoint: ['docker-entrypoint.sh'],
            Env: ['MYSQL_ROOT_PASSWORD=' + PASSWORD, 'PATH=/usr/bin', 'MARIADB_VERSION=10.11.17'],
            Labels: { 'org.opencontainers.image.version': '10.11.17' }
        },
        HostConfig: {
            Binds: ['/var/lib/mysql:/var/lib/mysql'], NetworkMode: 'xchain-node', AutoRemove: false,
            RestartPolicy: { Name: 'unless-stopped', MaximumRetryCount: 0 },
            PortBindings: { '3306/tcp': [{ HostIp: '127.0.0.1', HostPort: '13306' }] },
            LogConfig: { Type: 'json-file', Config: { 'max-file': '3', 'max-size': '100m' } }
        },
        Mounts: [{ Type: 'bind', Source: '/var/lib/mysql', Destination: '/var/lib/mysql', Mode: '', RW: true, Propagation: 'rprivate' }],
        NetworkSettings: { Networks: {
            'xchain-node': { Aliases: ['mariadb'], IPAddress: '172.18.0.3' },
            'xchain-node-bitcoin-mainnet': { Aliases: ['mariadb'], IPAddress: '172.21.0.9' }
        } },
        State: { Status: 'running', Running: true, ExitCode: 0, OOMKilled: false },
        RestartCount: 0,
        ...overrides
    }
}

function client(name, ip, env = ['DECODER_DB_HOST=mariadb']) {
    return {
        Id: Buffer.from(name).toString('hex').padEnd(64, '0').slice(0, 64),
        Name: '/' + name,
        Config: { Env: env, StopTimeout: 30 },
        HostConfig: { NetworkMode: 'xchain-node', RestartPolicy: { Name: 'unless-stopped' } },
        NetworkSettings: { Networks: { 'xchain-node': { IPAddress: ip } } },
        State: { Status: 'running', Running: true, ExitCode: 0 },
        RestartCount: 0
    }
}

// Writes one gzipped dump per database the backup script would dump.
function writeBackups({ ageMinutes = 10, names = DATABASES.slice(0, 2), complete = true,
    headerName, bodyBytes = 0, mtimeAgeMinutes = ageMinutes } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-backup-'))
    const stamp = new Date(NOW - ageMinutes * 60000).toISOString().replace(/[-:]|\.\d+/g, '')
    for (const name of names) {
        const body = `-- Host: localhost    Database: ${headerName || name}\n` +
            'CREATE TABLE t (a INT);\n' + 'x'.repeat(bodyBytes) +
            (complete ? '\n-- Dump completed on 2026-01-10 11:50:00\n' : '')
        const file = path.join(dir, `${name}.${stamp}.sql.gz`)
        fs.writeFileSync(file, zlib.gzipSync(body))
        const mtime = new Date(NOW - mtimeAgeMinutes * 60000)
        fs.utimesSync(file, mtime, mtime)
    }
    return dir
}

function poolBytes(cmd) {
    const arg = (cmd || []).find((a) => a.startsWith('--innodb-buffer-pool-size='))
    if (!arg) return 128 * 1024 ** 2
    const match = /=(\d+)([KMG]?)$/.exec(arg)
    return Number(match[1]) * 1024 ** ({ '': 0, K: 1, M: 2, G: 3 }[match[2]])
}

class FakeDocker {
    constructor(behavior = {}) {
        this.behavior = behavior
        this.clock = NOW
        this.calls = []
        // Stops the daemon is still carrying out for a command that is gone.
        this.stopping = new Set()
        this.containers = [behavior.database || databaseContainer(),
            client('xchain-node-bitcoin-mainnet-xchain-indexer', '172.18.0.10', ['DECODER_DB_HOST=mariadb', 'HUB_SEED_URLS=http://records.invalid']),
            client('custom-service-hub', '172.18.0.11', ['HUB_DB_HOST=mariadb']),
            client('xchain-node-bitcoin-mainnet-xchain-utxo-tracker', '172.18.0.12', COIN_DB_ENV),
            client('xchain-node-bitcoin-mainnet-xchain-encoder', '172.18.0.14', COIN_DB_ENV),
            client('xchain-node-bitcoin-regtest-xchain-regtest-miner', '172.18.0.15', COIN_DB_ENV),
            client('xchain-node-bitcoin-mainnet-node', '172.18.0.13', ['CHAIN=btc'])]
        this.original = this.containers[0]
        this.connected = behavior.connected || ['172.18.0.10', '172.18.0.11']
    }
    beginStop(ref) { this.stopping.add(this.find(ref)) }
    finishStops() {
        for (const c of this.stopping) c.State = { Status: 'exited', Running: false, ExitCode: 0, OOMKilled: false }
        this.stopping.clear()
    }
    find(ref) { return this.containers.find((c) => c.Id === ref || c.Name === '/' + ref) }
    isDb(c) { return !!c.Mounts }
    async inspect(ref) { const c = this.find(ref); return c ? structuredClone(c) : null }
    async imageId() { return this.behavior.tagImageId || IMAGE_ID }
    async availableMemory() { return this.behavior.available === undefined ? 40 * 1024 ** 3 : this.behavior.available }
    async runningContainers() { return structuredClone(this.containers.filter((c) => c.State.Running)) }
    async establishedPeers() {
        // A stopped container holds no connection; an address no container owns always does.
        const holder = (ip) => this.containers.find((c) => Object.values(c.NetworkSettings.Networks)[0].IPAddress === ip)
        const held = this.connected.filter((ip) => !holder(ip) || holder(ip).State.Running)
        return this.behavior.lingering && this.did('stop') ? [...held, this.behavior.lingering] : held
    }
    async processNames() { return this.behavior.processes || ['mariadbd'] }
    async ping(ref, password) {
        const c = this.find(ref)
        if (!c || !c.State.Running || password !== (this.behavior.realPassword || PASSWORD)) return false
        return c === this.original ? !this.behavior.oldNeverReady : !this.behavior.newNeverReady
    }
    async databases() { return DATABASES }
    async bufferPoolBytes(ref) { return poolBytes(this.find(ref).Config.Cmd) }
    async stop(ref) {
        const c = this.find(ref)
        this.calls.push(['stop', c.Name.slice(1)])
        this.stopping.delete(c)
        if (c !== this.original && this.isDb(c) && this.behavior.newWontStop) return
        const forced = (c === this.original && this.behavior.uncleanStop) || (this.behavior.writerKilled === c.Name.slice(1))
        const code = (this.behavior.exitCodes || {})[c.Name.slice(1)] || 0
        c.State = { Status: 'exited', Running: false, ExitCode: forced ? 137 : code, OOMKilled: false }
    }
    async logsSince() {
        if (this.behavior.logsFail) throw new Error('log transport failed')
        return this.behavior.uncleanStop ? '' : 'mariadbd: Shutdown complete'
    }
    async start(ref) {
        const c = this.find(ref)
        this.calls.push(['start', c.Name.slice(1)])
        if (this.isDb(c) && this.containers.some((o) => o !== c && this.isDb(o) && o.State.Running)) throw new Error('two servers on one datadir')
        const crash = this.isDb(c) && c !== this.original && this.behavior.newCrashes
        c.State = { Status: crash ? 'restarting' : 'running', Running: true, ExitCode: 0, OOMKilled: false, Restarting: !!crash }
        c.RestartCount = crash ? 5 : 0
    }
    async rename(ref, name) {
        const c = this.find(ref)
        this.calls.push(['rename', c.Name.slice(1), name])
        if (this.behavior.renameFails && c === this.original && name.includes('-pre-resize-')) throw new Error('rename refused')
        if (this.find(name)) throw new Error('name taken: ' + name)
        c.Name = '/' + name
    }
    async setRestartPolicy(ref, policy) {
        const c = this.find(ref)
        this.calls.push(['restart-policy', c.Name.slice(1), policy.Name])
        c.HostConfig.RestartPolicy = { ...policy }
    }
    async create(name, body) {
        this.calls.push(['create', name])
        if (this.behavior.createFails) throw new Error('create refused')
        const { HostConfig, NetworkingConfig, ...Config } = structuredClone(body)
        const [network] = Object.keys(NetworkingConfig.EndpointsConfig)
        if (this.behavior.newEnv) Config.Env = this.behavior.newEnv
        const made = {
            Id: 'e'.repeat(64), Name: '/' + name, Image: this.behavior.newImageId || IMAGE_ID, Config,
            HostConfig: { ...HostConfig, ...this.behavior.newHostConfig },
            Mounts: structuredClone(this.behavior.newMounts || this.original.Mounts),
            NetworkSettings: { Networks: { [network]: { ...NetworkingConfig.EndpointsConfig[network], IPAddress: '172.18.0.30' } } },
            State: { Status: 'created', Running: false, ExitCode: 0, OOMKilled: false }, RestartCount: 0
        }
        this.containers.push(made)
        return made.Id
    }
    async connect(network, ref, endpoint) {
        this.calls.push(['connect', network])
        this.find(ref).NetworkSettings.Networks[network] = structuredClone(endpoint)
    }
    now() { return this.clock }
    async sleep(ms) { this.clock += ms }
    did(verb, name) { return this.calls.some((c) => c[0] === verb && (name === undefined || c[1] === name)) }
    mutated() { return this.calls.length > 0 }
}

module.exports = { FakeDocker, databaseContainer, client, writeBackups, DB, IMAGE_ID, PASSWORD, NOW, COIN_DB_ENV }
