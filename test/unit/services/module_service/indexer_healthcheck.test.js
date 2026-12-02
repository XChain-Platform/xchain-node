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
 ********************************************************************/

'use strict'

const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const config = require('../../../../src/config')
const logger = require('../../../../src/observability/logger').getLogger()
const { XChainService } = config
const {
    configureDependencies,
    resolveStartPeriod,
    buildHealthcheckArgs
} = require('../../../../src/services/module_service/indexer_healthcheck')

function findIndexerRoot() {
    const roots = [
        path.resolve(__dirname, '../../../../..', 'xchain-indexer'),
        path.resolve(__dirname, '../../../../../../../../', 'xchain-indexer')
    ]
    const found = roots.find(root => fs.existsSync(path.join(root, 'src/api/status_endpoint.js')))
    assert.ok(found, 'xchain-indexer sibling checkout is required')
    return found
}

function makeHaltedIndexer() {
    const now = Date.now()
    return {
        decoderReorgHalted: false,
        indexerDb: { getLatestBlockIndex: async () => 100 },
        decoderDb: { getBlockIndex: async () => 101 },
        lastBlockCommittedAt: now,
        lastPollAt: now,
        readyNoCommitMs: 200,
        isSynced: () => false
    }
}

function installWget(scratchDir) {
    const fakeBin = fs.mkdtempSync(path.join(scratchDir, 'indexer-health-'))
    fs.writeFileSync(path.join(fakeBin, 'fetch.js'), [
        "const http = require('node:http')",
        'global.fetch = (url, options = {}) => new Promise((resolve, reject) => {',
        "    const request = http.get(url, { agent: false, headers: { connection: 'close' }, signal: options.signal }, response => {",
        '        const chunks = []',
        "        response.on('data', chunk => chunks.push(chunk))",
        "        response.on('end', () => resolve({",
        '            status: response.statusCode,',
        '            text: async () => Buffer.concat(chunks).toString()',
        '        }))',
        '    })',
        "    request.on('error', reject)",
        '})'
    ].join('\n'))
    fs.writeFileSync(path.join(fakeBin, 'wget'), [
        `#!${process.execPath}`,
        "const http = require('node:http')",
        'const url = process.argv[process.argv.length - 1]',
        "const request = http.get(url, { agent: false, headers: { connection: 'close' } }, response => {",
        '    response.resume()',
        "    response.on('end', () => process.exit(response.statusCode >= 200 && response.statusCode < 300 ? 0 : 1))",
        '})',
        "request.on('error', () => process.exit(1))"
    ].join('\n'), { mode: 0o755 })
    return fakeBin
}

function runHealthcheck(command, fakeBin) {
    const env = {
        PATH: `${fakeBin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
        NODE_OPTIONS: `--require=${path.join(fakeBin, 'fetch.js')}`
    }
    return new Promise(resolve => spawn('sh', ['-c', command], { env }).on('close', resolve))
}

async function listenWithStatusRoute(indexer, requests) {
    const app = express()
    app.use((request, response, next) => { requests.push(request.url); next() })
    mountStatusRoute(app, { indexer, XChainIndexer })
    return new Promise(resolve => {
        const listener = app.listen(0, '127.0.0.1', () => resolve(listener))
    })
}

async function expectDatabaseHealthcheckFailure(server, fakeBin, requests) {
    const port = String(server.address().port)
    const args = buildHealthcheckArgs(XChainService.XCHAIN_INDEXER, { INDEXER_API_PORT: port })
    const command = args[args.indexOf('--health-cmd') + 1]

    assert.equal(await runHealthcheck(command, fakeBin), 1)
    assert.ok(requests.length >= 1)
    assert.ok(requests.every(request => request === '/status'))
}

const indexerRoot = findIndexerRoot()
const express = require(path.join(indexerRoot, 'node_modules/express'))
const { mountStatusRoute } = require(path.join(indexerRoot, 'src/api/status_endpoint.js'))
const stallHealth = require(path.join(indexerRoot, 'src/XChainIndexer/stall_health.js'))
const { hubConfigStaleness } = require(path.join(indexerRoot, 'src/XChainIndexer/hub_config_poll.js'))
const XChainIndexer = { ...stallHealth, hubConfigStaleness }

describe('indexer Docker healthcheck', function () {
    let server = null
    let fakeBin = null

    afterEach(async function () {
        configureDependencies({ config, logger })
        if (server) await new Promise(resolve => server.close(resolve))
        if (fakeBin) fs.rmSync(fakeBin, { recursive: true, force: true })
        server = null
        fakeBin = null
    })

    it('falls back to the process environment when the config map is absent', function () {
        const key = 'XCHAIN_NODE_HEALTH_START_PERIOD_XCHAIN_INDEXER'
        const previous = process.env[key]
        try {
            process.env[key] = '17s'
            configureDependencies({ config: {}, logger })
            assert.equal(resolveStartPeriod(XChainService.XCHAIN_INDEXER, '60s'), '17s')
        } finally {
            if (previous === undefined) delete process.env[key]
            else process.env[key] = previous
        }
    })

    it('turns unhealthy within the real indexer readiness stall window when halted', async function () {
        const requests = []
        server = await listenWithStatusRoute(makeHaltedIndexer(), requests)
        const port = String(server.address().port)
        assert.equal((await fetch(`http://127.0.0.1:${port}/ready`)).status, 200)
        await new Promise(resolve => setTimeout(resolve, 250))
        assert.equal((await fetch(`http://127.0.0.1:${port}/ready`)).status, 503)
        assert.ok(requests.every(request => request === '/ready'))
    })

    it('keeps the Docker probe healthy while only readiness is failing', async function () {
        const requests = []
        server = await listenWithStatusRoute(makeHaltedIndexer(), requests)
        fakeBin = installWget(os.tmpdir())
        const port = String(server.address().port)
        const args = buildHealthcheckArgs(XChainService.XCHAIN_INDEXER, { INDEXER_API_PORT: port })
        const command = args[args.indexOf('--health-cmd') + 1]

        assert.equal(await runHealthcheck(command, fakeBin), 0)
        await new Promise(resolve => setTimeout(resolve, 250))
        assert.equal(await runHealthcheck(command, fakeBin), 0)
        assert.equal((await fetch(`http://127.0.0.1:${port}/ready`)).status, 503)
        assert.deepEqual(requests.filter(request => request === '/status'), ['/status', '/status'])
    })

    it('turns the Docker probe unhealthy when the indexer database is unreachable', async function () {
        const indexer = makeHaltedIndexer()
        indexer.indexerDb.getLatestBlockIndex = async () => { throw new Error('database offline') }
        const requests = []
        server = await listenWithStatusRoute(indexer, requests)
        fakeBin = installWget(os.tmpdir())
        await expectDatabaseHealthcheckFailure(server, fakeBin, requests)
    })
})
