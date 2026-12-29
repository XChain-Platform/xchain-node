'use strict'

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const { expect } = require('chai')
const { EventEmitter } = require('events')
const path = require('path')
const { PassThrough } = require('stream')
const { resetHubCheckpoints } = require('../../../src/cli/reset_hub_checkpoints')

const HUB_TABLES = ['state_checkpoints', 'snapshot_checkpoints', 'anchor_published_checkpoints']
const VALIDATOR_TABLES = [
    'validators', 'validator_capabilities', 'validator_rewards',
    'anchor_reward_attestations', 'anchor_published_archives', 'price_ingest_watermarks'
]

function row(name) {
    return { ID: name + '-id', Names: name, State: 'running' }
}

function memoryFs(events) {
    const files = new Map()
    return {
        files,
        promises: {
            mkdir: async () => {},
            writeFile: async (file, text, options) => {
                if (files.has(file)) throw Object.assign(new Error('exists'), { code: 'EEXIST' })
                events.push('backup-write')
                files.set(file, { text, mode: options.mode })
            },
            appendFile: async (file, text) => { files.get(file).text += text },
            chmod: async (file, mode) => { files.get(file).mode = mode },
            readFile: async file => files.get(file).text,
            stat: async file => ({
                isFile: () => true,
                size: Buffer.byteLength(files.get(file).text),
                mode: files.get(file).mode
            })
        },
        writeFileSync: (file, text, options) => {
            if (files.has(file)) throw Object.assign(new Error('exists'), { code: 'EEXIST' })
            files.set(file, { text, mode: options.mode })
            events.push('defaults-write')
        },
        chmodSync: (file, mode) => { files.get(file).mode = mode },
        statSync: file => ({ mode: files.get(file).mode }),
        unlinkSync: file => {
            if (!files.has(file)) throw new Error('missing defaults file')
            files.delete(file)
            events.push('defaults-unlink')
        }
    }
}

function completedProcess(stdout, code = 0, stderr = '') {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    process.nextTick(() => {
        child.stdout.end(stdout)
        child.stderr.end(stderr)
        child.emit('close', code, null)
    })
    return child
}

function externalContainers(extraMirrors) {
    return [
        row('rail-xchain-hub'),
        row('rail-bitcoin-mainnet-xchain-indexer'),
        ...extraMirrors.map(name => row('rail-' + name + '-xchain-indexer')),
        row('rail-xchain-explorer')
    ]
}

function externalEnvironments() {
    return {
        'rail-xchain-hub-id': ['HUB_DB_NAME=Rail_Hub'],
        'rail-bitcoin-mainnet-xchain-indexer-id': ['INDEXER_DB_NAME=Rail_Bitcoin_Mainnet_Indexer', HUB_SOURCE],
        'rail-dogecoin-mainnet-xchain-indexer-id': ['INDEXER_DB_NAME=Rail_Dogecoin_Mainnet_Indexer', HUB_SOURCE],
        'rail-litecoin-mainnet-xchain-indexer-id': ['INDEXER_DB_NAME=Rail_Litecoin_Mainnet_Indexer', HUB_SOURCE],
        'rail-bitcoin-testnet-xchain-indexer-id': ['INDEXER_DB_NAME=Rail_Bitcoin_Testnet_Indexer']
    }
}

function nativeExecutor(events, countOverrides) {
    const rows = new Map()
    const nativeCalls = []
    const executeNativeMariaDbCommand = async (external, sql) => {
        nativeCalls.push({ database: external.database, sql })
        if (Array.isArray(sql)) {
            const drop = sql.find(statement => statement.startsWith('DROP TABLE'))
            const match = drop.match(/DROP TABLE `([^`]+)`\.`([^`]+)`/)
            events.push(`rebuild:${match[1]}.${match[2]}`)
            rows.set(`${match[1]}.${match[2]}`, 0)
            return ['', '', '', '']
        }
        if (sql.includes('information_schema.TABLES')) return '1'
        if (sql.startsWith('SHOW CREATE TABLE')) {
            const table = sql.match(/`([^`]+)`/)[1]
            return `${table}\tCREATE TABLE \`${table}\` (\`id\` BIGINT)`
        }
        if (sql.includes('NOT EXISTS')) return '0'
        if (sql.startsWith('SELECT COUNT(*) FROM')) {
            const table = sql.match(/`([^`]+)`/)[1]
            const key = `${external.database}.${table}`
            if (Object.prototype.hasOwnProperty.call(countOverrides, key)) return String(countOverrides[key])
            if (!rows.has(key)) rows.set(key, 1)
            return String(rows.get(key))
        }
        throw new Error('unexpected native SQL: ' + sql)
    }
    return { executeNativeMariaDbCommand, nativeCalls }
}

function dockerExecutor(containers, environments, events) {
    const execFileAsync = async (command, args) => {
        expect(command).to.equal('docker')
        if (args[0] === 'ps') return { stdout: containers.map(value => JSON.stringify(value)).join('\n') }
        if (args[0] === 'inspect' && args[4] === '{{json .Config.Env}}') {
            return { stdout: JSON.stringify(environments[args[5]]) }
        }
        if (args[0] === 'inspect' && args[4] === '{{json .Mounts}}') {
            return { stdout: '[{"Type":"volume","Destination":"/XChainHub/data"}]' }
        }
        if (args[0] === 'inspect' && args[4] === '{{.Config.Image}}') return { stdout: 'rail-hub:latest\n' }
        if (args[0] === 'run') {
            events.push('move-files')
            return { stdout: '' }
        }
        throw new Error('unexpected docker call: ' + args.join(' '))
    }
    return execFileAsync
}

function dumpSpawner(fs, events, spawnCalls, failDump) {
    return (command, args) => {
        const defaultsPath = args[0].slice('--defaults-extra-file='.length)
        const defaults = fs.files.get(defaultsPath)
        spawnCalls.push({ command, args, defaultsPath, defaults: { ...defaults } })
        const database = args[8]
        const tables = args.slice(9)
        events.push(`backup-dump:${database}`)
        const output = tables.map(table => [
            `CREATE TABLE \`${table}\` (\`id\` BIGINT);`,
            `INSERT INTO \`${table}\` (\`id\`) VALUES (1);`
        ].join('\n')).join('\n') + '\n'
        return completedProcess(output, failDump ? 2 : 0, failDump ? 'forced dump failure' : '')
    }
}

// The mainnet indexers name a complete hub source, as every one that may run does.
const HUB_SOURCE = 'HUB_SEED_URLS=http://records.invalid'

function harness({ extraMirrors = [], failDump = false, countOverrides = {} } = {}) {
    const events = []
    const containers = externalContainers(extraMirrors)
    const environments = externalEnvironments()
    const fs = memoryFs(events)
    const { executeNativeMariaDbCommand, nativeCalls } = nativeExecutor(events, countOverrides)
    const execFileAsync = dockerExecutor(containers, environments, events)
    const spawnCalls = []
    const spawn = dumpSpawner(fs, events, spawnCalls, failDump)
    const dependencies = {
        NODE_PREFIX: 'rail',
        HUB_MODULE_NAME: 'xchain-hub',
        INDEXER_MODULE_NAME: 'xchain-indexer',
        EXTERNAL_DB: true,
        getExternalDbConfig: async () => ({
            host: 'db.example.test', port: 3306, root_user: 'root', root_password: 'test-only'
        }),
        executeNativeMariaDbCommand,
        execFileAsync,
        spawn,
        mariadbDumpPath: '/usr/bin/mariadb-dump',
        stopContainer: async id => { events.push('stop:' + id) },
        startContainer: async id => { events.push('start:' + id) },
        stopModuleContainer: (...args) => args[0](args[4]),
        getContainerStopSettings: async () => null,
        statusChanged: async () => {},
        fs,
        path,
        backupDir: '/backups',
        now: () => new Date('2026-12-15T12:00:00.000Z')
    }
    return { dependencies, events, fs, nativeCalls, spawnCalls }
}

async function quietReset(state, options) {
    const original = console.log
    console.log = () => {}
    try { return await resetHubCheckpoints(true, state.dependencies, options) }
    finally { console.log = original }
}

describe('reset hub-checkpoints external MariaDB backup', function () {
    it('removes a newly-created defaults file when its mode setup fails', async function () {
        const state = harness()
        state.dependencies.fs.chmodSync = () => { throw new Error('forced chmod failure') }
        let failure
        try { await quietReset(state, {}) } catch (err) { failure = err }
        expect(failure.message).to.include('forced chmod failure')
        expect(state.events).to.include('defaults-unlink')
        expect([...state.fs.files.keys()].some(file => file.endsWith('.defaults-extra'))).to.equal(false)
    })

    it('does not remove a pre-existing defaults path after an exclusive-create refusal', async function () {
        const state = harness()
        const defaultsPath = '/backups/hub-checkpoints-20261215T120000000Z.sql.defaults-extra'
        state.fs.files.set(defaultsPath, { text: 'pre-existing', mode: 0o600 })
        let failure
        try { await quietReset(state, {}) } catch (err) { failure = err }
        expect(failure.code).to.equal('EEXIST')
        expect(state.fs.files.get(defaultsPath).text).to.equal('pre-existing')
        expect(state.events).to.not.include('defaults-unlink')
    })

    it('spawns the host dump with a temporary mode-600 defaults file and no password argv', async function () {
        const state = harness()
        expect(await quietReset(state, {})).to.equal(true)

        expect(state.spawnCalls).to.have.length(3)
        for (const call of state.spawnCalls) {
            expect(call.command).to.equal('/usr/bin/mariadb-dump')
            expect(call.args.slice(1, 8)).to.deep.equal([
                '--single-transaction', '--skip-extended-insert', '--no-create-info=false',
                '--complete-insert', '--hex-blob', '--skip-comments', '--skip-dump-date'
            ])
            expect(call.args.join(' ')).to.not.include('test-only')
            expect(call.defaults.mode).to.equal(0o600)
            expect(call.defaults.text).to.include('password="test-only"')
        }
        expect(state.events.filter(event => event === 'defaults-write')).to.have.length(1)
        expect(state.events.filter(event => event === 'defaults-unlink')).to.have.length(1)
        expect([...state.fs.files.keys()].some(file => file.endsWith('.defaults-extra'))).to.equal(false)
    })
})

describe('reset hub-checkpoints external MariaDB table set', function () {
    it('backs up before clearing the exact with-capabilities and validator-state table set', async function () {
        const state = harness()
        expect(await quietReset(state, { withCapabilities: true, withValidatorState: true })).to.equal(true)

        const firstRebuild = state.events.findIndex(event => event.startsWith('rebuild:'))
        expect(state.events.indexOf('backup-write')).to.be.lessThan(firstRebuild)
        expect(state.events.filter(event => event.startsWith('stop:'))).to.deep.equal([
            'stop:rail-xchain-hub-id',
            'stop:rail-bitcoin-mainnet-xchain-indexer-id',
            'stop:rail-xchain-explorer-id'
        ])
        expect(state.events.filter(event => event.startsWith('start:'))).to.deep.equal([
            'start:rail-xchain-hub-id',
            'start:rail-bitcoin-mainnet-xchain-indexer-id',
            'start:rail-xchain-explorer-id'
        ])

        const rebuilt = state.events.filter(event => event.startsWith('rebuild:')).map(event => event.slice(8))
        expect(rebuilt).to.have.members([
            ...HUB_TABLES.concat('capability_snapshots', VALIDATOR_TABLES).map(table => `Rail_Hub.${table}`),
            'Rail_Bitcoin_Mainnet_Indexer.state_checkpoints',
            'Rail_Bitcoin_Mainnet_Indexer.capability_snapshots',
            'Rail_Bitcoin_Mainnet_Indexer_HubMirror.state_checkpoints',
            'Rail_Bitcoin_Mainnet_Indexer_HubMirror.capability_snapshots'
        ])
        expect(state.fs.files.size).to.equal(1)
        const [backupPath, backup] = [...state.fs.files.entries()][0]
        expect(backupPath).to.equal('/backups/hub-checkpoints-20261215T120000000Z.sql')
        expect(backup.mode).to.equal(0o600)
        expect(state.nativeCalls.every(call => !/litecoin|testnet/i.test(call.database))).to.equal(true)
    })

    it('keeps opt-in tables out of the default external reset', async function () {
        const state = harness()
        expect(await quietReset(state, {})).to.equal(true)

        const rebuilt = state.events.filter(event => event.startsWith('rebuild:')).join('\n')
        expect(rebuilt).to.include('Rail_Hub.state_checkpoints')
        expect(rebuilt).to.not.match(/capability|validator|reward|archive|watermark/)
        expect(state.events).to.include('backup-write')
    })
})

describe('reset hub-checkpoints external MariaDB safeguards', function () {
    it('dry-runs with row counts without stopping, backing up, or changing data', async function () {
        const state = harness()
        expect(await quietReset(state, {
            dryRun: true, withCapabilities: true, withValidatorState: true
        })).to.equal(true)

        expect(state.nativeCalls.some(call => String(call.sql).startsWith('SELECT COUNT(*)'))).to.equal(true)
        expect(state.nativeCalls.some(call => Array.isArray(call.sql))).to.equal(false)
        expect(state.events.some(event => /^(?:stop|start|rebuild):/.test(event))).to.equal(false)
        expect(state.events).to.not.include('backup-write')
        expect(state.events).to.not.include('move-files')
        expect(state.nativeCalls.every(call => !/litecoin|testnet/i.test(call.database))).to.equal(true)
    })

    it('retains the --yes gate before any external database mutation', async function () {
        const state = harness()
        let failure = null
        try { await resetHubCheckpoints(false, state.dependencies, {}) } catch (err) { failure = err }

        expect(failure && failure.message).to.equal(
            'reset hub-checkpoints requires --yes on a non-interactive terminal')
        expect(state.nativeCalls.some(call => Array.isArray(call.sql))).to.equal(false)
        expect(state.events.some(event => /^(?:stop|start|rebuild):/.test(event))).to.equal(false)
    })

    it('aborts before every rebuild when a dump fails or its INSERT count mismatches COUNT(*)', async function () {
        for (const state of [
            harness({ failDump: true }),
            harness({ countOverrides: { 'Rail_Hub.snapshot_checkpoints': 2 } })
        ]) {
            let failure = null
            try { await quietReset(state, {}) } catch (err) { failure = err }
            expect(failure).to.be.an('error')
            expect(state.events.some(event => event.startsWith('rebuild:'))).to.equal(false)
            expect(state.events).to.include('start:rail-xchain-hub-id')
            expect(state.events).to.include('defaults-unlink')
            expect([...state.fs.files.keys()].some(file => file.endsWith('.defaults-extra'))).to.equal(false)
        }
    })
})

describe('reset hub-checkpoints external MariaDB mirror scope', function () {
    it('refuses every unmatched requested mirror before querying or mutating targets', async function () {
        const state = harness({ extraMirrors: ['dogecoin-mainnet'] })
        let failure
        try {
            await quietReset(state, { mirrorChains: 'bitcoin:mainnet,litecoin:testnet' })
        } catch (err) { failure = err }
        expect(failure.message).to.include('litecoin:testnet')
        expect(state.nativeCalls).to.deep.equal([])
        expect(state.events.filter(event => /^(?:stop|start|rebuild):/.test(event))).to.deep.equal([])
    })

    it('--mirror-chains limits indexers and databases while retaining the scoped explorer', async function () {
        const state = harness({ extraMirrors: [
            'dogecoin-mainnet', 'litecoin-mainnet', 'bitcoin-testnet'
        ] })
        expect(await quietReset(state, {
            mirrorChains: 'bitcoin:mainnet,dogecoin:mainnet'
        })).to.equal(true)

        const activity = state.events.join('\n')
        expect(activity).to.include('rail-bitcoin-mainnet-xchain-indexer-id')
        expect(activity).to.include('rail-dogecoin-mainnet-xchain-indexer-id')
        expect(activity).to.include('rail-xchain-explorer-id')
        expect(activity).to.not.include('rail-litecoin-mainnet-xchain-indexer-id')
        expect(activity).to.not.include('rail-bitcoin-testnet-xchain-indexer-id')
        expect(state.nativeCalls.map(call => call.database).join('\n')).to.not.match(/Litecoin|Testnet/)
    })

    it('scoped dry run lists exact services and tables and writes nothing', async function () {
        const state = harness({ extraMirrors: [
            'dogecoin-mainnet', 'litecoin-mainnet', 'bitcoin-testnet'
        ] })
        const lines = []
        const original = console.log
        console.log = value => lines.push(String(value))
        try {
            expect(await resetHubCheckpoints(true, state.dependencies, {
                dryRun: true, mirrorChains: 'bitcoin:mainnet,dogecoin:mainnet'
            })).to.equal(true)
        } finally {
            console.log = original
        }
        const output = lines.join('\n')
        expect(output).to.include('rail-bitcoin-mainnet-xchain-indexer')
        expect(output).to.include('rail-dogecoin-mainnet-xchain-indexer')
        expect(output).to.not.include('rail-litecoin-mainnet-xchain-indexer')
        expect(output).to.not.include('rail-bitcoin-testnet-xchain-indexer')
        expect(output).to.include('Rail_Dogecoin_Mainnet_Indexer.state_checkpoints')
        expect(state.events).to.deep.equal([])
        expect(state.fs.files.size).to.equal(0)
    })
})
