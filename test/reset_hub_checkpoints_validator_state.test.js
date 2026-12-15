'use strict'

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('node:assert/strict')
const path = require('node:path')
const { test } = require('node:test')
const { resetHubCheckpoints } = require('../src/cli/reset_hub_checkpoints')

const VALIDATOR_TABLES = [
    'validators', 'validator_capabilities', 'validator_rewards',
    'anchor_reward_attestations', 'anchor_published_archives', 'price_ingest_watermarks'
]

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
            chmod: async (file, mode) => { files.get(file).mode = mode },
            readFile: async (file) => files.get(file).text,
            stat: async (file) => ({
                isFile: () => true,
                size: Buffer.byteLength(files.get(file).text),
                mode: files.get(file).mode
            })
        }
    }
}

function dockerExecutor(state) {
    return async (command, args) => {
        assert.equal(command, 'docker')
        if (args[0] === 'ps') return { stdout: state.containers.map(row => JSON.stringify(row)).join('\n') }
        if (args[0] === 'inspect') {
            if (args[4] === '{{json .Config.Env}}') return { stdout: '["HUB_DB_NAME=Hub_A"]' }
            if (args[4] === '{{json .Mounts}}') {
                return { stdout: '[{"Type":"volume","Destination":"/XChainHub/data"}]' }
            }
            if (args[4] === '{{.Config.Image}}') return { stdout: 'rail-xchain-hub:latest\n' }
        }
        if (args[0] === 'exec') {
            const script = args[6], database = args[8], table = args[9], query = args[10]
            state.databaseCalls.push({ script, database, table, query })
            if (query && query.includes('information_schema.TABLES')) return { stdout: '1\n' }
            if (script.includes('single-transaction')) {
                state.events.push('backup-dump')
                return { stdout: VALIDATOR_TABLES.map(name => `CREATE TABLE \`${name}\` (id BIGINT);`).join('\n') }
            }
            if (query && query.includes('NOT EXISTS')) return { stdout: String(state.unarchived) + '\n' }
            if (query && query.startsWith('SELECT COUNT(*) FROM `')) {
                return { stdout: String(state.rows.get(table)) + '\n' }
            }
            if (script.includes('mariadb-dump')) {
                state.events.push('clear:' + table)
                if (state.rows.has(table)) state.rows.set(table, 0)
                return { stdout: '' }
            }
        }
        if (args[0] === 'run') {
            state.runCalls.push(args)
            state.events.push('move-files')
            return { stdout: [
                '/XChainHub/data/anchor-publish.deadletter.jsonl -> /XChainHub/data/anchor-publish.deadletter.jsonl.pre-validator-reset-20261214T120000000Z',
                '/XChainHub/data/spend-state/StateAnchorPublisher.json -> /XChainHub/data/spend-state/StateAnchorPublisher.json.pre-validator-reset-20261214T120000000Z'
            ].join('\n') + '\n' }
        }
        throw new Error('unexpected docker call: ' + args.join(' '))
    }
}

function harness({ unarchived = 0 } = {}) {
    const events = []
    const databaseCalls = []
    const runCalls = []
    const rows = new Map(VALIDATOR_TABLES.map((table, index) => [table, index + 1]))
    const fs = memoryFs(events)
    const containers = [
        { ID: 'rail-hub-id', Names: 'rail-xchain-hub', State: 'running' },
        { ID: 'rail-db-id', Names: 'rail-database', State: 'running' }
    ]
    const execFileAsync = dockerExecutor({
        containers, databaseCalls, events, rows, runCalls, unarchived
    })
    const dependencies = {
        NODE_PREFIX: 'rail',
        HUB_MODULE_NAME: 'xchain-hub',
        INDEXER_MODULE_NAME: 'xchain-indexer',
        EXTERNAL_DB: false,
        execFileAsync,
        stopContainer: async (id) => { events.push('stop:' + id); return true },
        startContainer: async (id) => { events.push('start:' + id); return true },
        stopModuleContainer: (...args) => args[0](args[4]),
        getContainerStopSettings: async () => null,
        statusChanged: async () => {},
        rootPassword: async () => 'root-pw',
        fs,
        path,
        backupDir: '/backups',
        now: () => new Date('2026-12-14T12:00:00.000Z')
    }
    return { databaseCalls, dependencies, events, fs, rows, runCalls }
}

async function quietReset(state, options) {
    const original = console.log
    console.log = () => {}
    try { return await resetHubCheckpoints(true, state.dependencies, options) }
    finally { console.log = original }
}

test('flag off keeps the checkpoint-only reset unchanged', async () => {
    const state = harness()
    assert.equal(await quietReset(state), true)

    assert.equal(state.events.includes('backup-dump'), false)
    assert.equal(state.events.includes('backup-write'), false)
    assert.equal(state.events.includes('move-files'), false)
    assert.deepEqual(state.events.filter(event => event.startsWith('clear:')), [
        'clear:state_checkpoints', 'clear:snapshot_checkpoints', 'clear:anchor_published_checkpoints'
    ])
    assert.equal(state.databaseCalls.some(call => VALIDATOR_TABLES.includes(call.table)), false)
})

test('flag on verifies a mode-600 backup before it clears validator state', async () => {
    const state = harness()
    assert.equal(await quietReset(state, { withValidatorState: true }), true)

    const firstClear = state.events.findIndex(event => event.startsWith('clear:'))
    assert.ok(state.events.indexOf('backup-write') < firstClear)
    for (const table of VALIDATOR_TABLES) assert.ok(state.events.includes('clear:' + table))
    assert.deepEqual([...state.rows.values()], VALIDATOR_TABLES.map(() => 0))
    const backups = [...state.fs.files.entries()]
    assert.equal(backups.length, 1)
    assert.equal(backups[0][1].mode, 0o600)
    for (const table of VALIDATOR_TABLES) assert.match(backups[0][1].text, new RegExp('`' + table + '`'))
})

test('row counts pass the hub database as the mariadb client default', async () => {
    const state = harness()
    assert.equal(await quietReset(state, { withValidatorState: true }), true)

    const counts = state.databaseCalls.filter(call => call.query && call.query.startsWith('SELECT COUNT(*) FROM `'))
    assert.ok(counts.length > 0)
    for (const call of counts) {
        assert.equal(call.database, 'Hub_A')
        assert.match(call.script, /mariadb -u root -N -B "\$1" -e "\$3"/)
    }
})

test('flag on refuses a counted validator reward batch missing from the archive', async () => {
    const state = harness({ unarchived: 3 })
    await assert.rejects(
        quietReset(state, { withValidatorState: true }),
        /refusing --with-validator-state because 3 validator_rewards row\(s\)/
    )

    assert.equal(state.events.includes('backup-write'), true)
    assert.equal(state.events.some(event => event.startsWith('clear:')), false)
    assert.equal(state.events.includes('move-files'), false)
    assert.ok(state.events.includes('start:rail-hub-id'))
})

test('flag on renames both persisted files without deleting either source', async () => {
    const state = harness()
    assert.equal(await quietReset(state, { withValidatorState: true }), true)

    assert.equal(state.runCalls.length, 1)
    const helperScript = state.runCalls[0][10]
    assert.match(helperScript, /mv -- "\$source" "\$target"/)
    assert.doesNotMatch(helperScript, /\brm\b|unlink/)
    assert.ok(state.runCalls[0].includes('/XChainHub/data/anchor-publish.deadletter.jsonl'))
    assert.ok(state.runCalls[0].includes('/XChainHub/data/spend-state/StateAnchorPublisher.json'))
})
