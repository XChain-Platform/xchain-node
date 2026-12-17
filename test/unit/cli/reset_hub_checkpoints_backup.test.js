'use strict'

// Copyright © 2025–2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

const { expect } = require('chai')
const { EventEmitter } = require('events')
const path = require('path')
const { PassThrough } = require('stream')
const { resetHubCheckpoints } = require('../../../src/cli/reset_hub_checkpoints')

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

function harness({ failDump = false, mismatch = null } = {}) {
    const events = []
    const fs = memoryFs(events)
    const execFileAsync = async (command, args) => {
        expect(command).to.equal('docker')
        if (args[0] === 'ps') {
            return { stdout: [
                { ID: 'hub-id', Names: 'rail-xchain-hub', State: 'running' },
                { ID: 'db-id', Names: 'rail-database', State: 'running' }
            ].map(row => JSON.stringify(row)).join('\n') }
        }
        if (args[0] === 'inspect') return { stdout: '["HUB_DB_NAME=Rail_Hub"]' }
        if (args[0] === 'exec') {
            const script = args[6], database = args[8], table = args[9], query = args[10]
            if (query && query.includes('information_schema.TABLES')) return { stdout: '1\n' }
            if (query && query.startsWith('SELECT COUNT(*)')) {
                return { stdout: String(table === mismatch ? 2 : 1) + '\n' }
            }
            if (script.includes('mariadb-dump')) {
                events.push('rebuild:' + database + '.' + table)
                return { stdout: '' }
            }
        }
        throw new Error('unexpected docker call: ' + args.join(' '))
    }
    const spawnCalls = []
    const spawn = (command, args, options) => {
        spawnCalls.push({ command, args, options })
        events.push('dump:Rail_Hub')
        const tables = args.slice(args.indexOf('Rail_Hub') + 1)
        const output = tables.map(table => [
            `CREATE TABLE \`${table}\` (\`id\` BIGINT);`,
            `INSERT INTO \`${table}\` (\`id\`) VALUES (1);`
        ].join('\n')).join('\n') + '\n'
        return completedProcess(output, failDump ? 2 : 0, failDump ? 'forced dump failure' : '')
    }
    const dependencies = {
        NODE_PREFIX: 'rail', HUB_MODULE_NAME: 'xchain-hub', INDEXER_MODULE_NAME: 'xchain-indexer',
        EXTERNAL_DB: false, execFileAsync, spawn, rootPassword: async () => 'root-pw',
        stopContainer: async id => { events.push('stop:' + id) },
        startContainer: async id => { events.push('start:' + id) },
        stopModuleContainer: (...args) => args[0](args[4]),
        getContainerStopSettings: async () => null,
        statusChanged: async () => {},
        fs, path, backupDir: '/backups',
        now: () => new Date('2026-12-15T12:00:00.000Z')
    }
    return { dependencies, events, fs, spawnCalls }
}

async function runQuietly(state) {
    const original = console.log
    console.log = () => {}
    try { return await resetHubCheckpoints(true, state.dependencies) }
    finally { console.log = original }
}

describe('reset hub-checkpoints complete Docker backup', function () {
    it('writes and verifies one mode-600 backup before the first rebuild', async function () {
        const state = harness()
        expect(await runQuietly(state)).to.equal(true)
        const firstRebuild = state.events.findIndex(event => event.startsWith('rebuild:'))
        expect(state.events.indexOf('backup-write')).to.be.lessThan(firstRebuild)
        expect(state.events.filter(event => event.startsWith('dump:'))).to.have.length(1)
        expect(state.fs.files.size).to.equal(1)
        const [file, saved] = [...state.fs.files.entries()][0]
        expect(file).to.equal('/backups/hub-checkpoints-20261215T120000000Z.sql')
        expect(saved.mode).to.equal(0o600)
        expect(saved.text).to.include('VALUES (1)')
        for (const table of ['state_checkpoints', 'snapshot_checkpoints', 'anchor_published_checkpoints']) {
            expect(saved.text).to.include(`INSERT INTO \`${table}\` (\`id\`) VALUES (1);`)
        }
        const call = state.spawnCalls[0]
        expect(call.command).to.equal('docker')
        expect(call.args).to.deep.equal([
            'exec', '-e', 'MYSQL_PWD', 'db-id', 'mariadb-dump', '-u', 'root',
            '--single-transaction', '--skip-extended-insert', '--no-create-info=false',
            '--complete-insert', '--hex-blob', '--skip-comments', '--skip-dump-date',
            'Rail_Hub', 'state_checkpoints', 'snapshot_checkpoints', 'anchor_published_checkpoints'
        ])
        expect(call.args.join(' ')).to.not.include('root-pw')
    })

    it('restarts without rebuilding when a dump fails or a count mismatches', async function () {
        for (const state of [harness({ failDump: true }), harness({ mismatch: 'snapshot_checkpoints' })]) {
            let failure = null
            try { await runQuietly(state) } catch (err) { failure = err }
            expect(failure).to.be.an('error')
            expect(state.events.some(event => event.startsWith('rebuild:'))).to.equal(false)
            expect(state.events).to.include('start:hub-id')
        }
    })
})
