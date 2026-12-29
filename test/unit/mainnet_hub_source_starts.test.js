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

// A mainnet indexer that would follow the hub of its own node is started by no command of this tool.

// First, so the config module loads on a temporary directory when this file runs alone.
require('./00_config_directory_isolation.test')

const fs = require('fs')
const os = require('os')
const path = require('path')
const sinon = require('sinon')
const { expect } = require('chai')
const proxyquire = require('proxyquire').noCallThru()

const SRC = path.resolve(__dirname, '../../src')
const LOCAL = ['HUB_API_URL=http://xchain-node-xchain-hub:10000']
const SOURCE = ['HUB_SEED_URLS=http://records.invalid']
const NOW = Date.parse('2026-07-21T12:00:00Z')

function inspectAnswer(env) {
    return async (cmd, args) => ({ stdout: args.includes('{{json .State.Running}}') ? 'true' : JSON.stringify(env) })
}

function autohealTests() {
    let stateDir, stubs
    beforeEach(function () {
        stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoheal-source-'))
        process.env.XCHAIN_NODE_AUTOHEAL_STATE_DIR = stateDir
        for (const name of ['log', 'warn', 'error']) sinon.stub(console, name)
        stubs = { stop: sinon.stub().resolves({ stopped: true, seconds: 1, killed: false, exitCode: 0 }), start: sinon.stub().resolves(true) }
    })
    afterEach(function () { sinon.restore(); delete process.env.XCHAIN_NODE_AUTOHEAL_STATE_DIR; fs.rmSync(stateDir, { recursive: true, force: true }) })

    function pass(env, state, options = {}) {
        const service = proxyquire('../../src/services/autoheal_service', {
            '../state': { db: { assertReady: () => {}, getAllModuleContainers: async () =>
                [{ module: 'xchain-indexer', coin: 'bitcoin', network: 'mainnet', container_id: 'ix' }] } },
            './docker_service': { getStatusFromContainer: async () => ({ State: state, Config: { Env: env } }),
                stopContainer: stubs.stop, startContainer: stubs.start, getContainerStopSettings: async () => ({ stopTimeout: null, shutdownTimeoutMs: null }) },
            './module_service': { SERVICE_HEALTHCHECK: require('../../src/services/module_service').SERVICE_HEALTHCHECK }
        })
        return service.runAutoheal({ now: NOW, ...options })
    }
    const at = ago => new Date(NOW - ago * 60000).toISOString()
    const probe = (ago, code) => ({ Start: at(ago), End: at(ago), ExitCode: code, Output: '' })
    const unhealthy = { Status: 'running', Health: { Status: 'unhealthy', FailingStreak: 5, Log: [probe(11, 0), probe(10, 1), probe(5, 1), probe(1, 1)] } }

    it('autoheal neither stops nor starts an unhealthy one, and says why', async function () {
        const result = await pass(LOCAL, unhealthy)
        expect([stubs.stop.called, stubs.start.called]).to.deep.equal([false, false])
        expect(result.failed[0].reason).to.include('HUB_SEED_URLS').and.include('still running')
        expect((await pass(SOURCE, unhealthy)).restarted).to.have.length(1)
    })

    it('autoheal --resume-stopped does not start a stopped one', async function () {
        const state = { restarts: {}, unhealthySince: {}, restartCount: {}, stoppedByAutoheal: { ix: true }, resumeFailures: {} }
        const { getStateFilePath } = require('../../src/services/autoheal_service/restart_state')
        const file = getStateFilePath ? getStateFilePath() : path.join(stateDir, 'autoheal-state.json')
        fs.writeFileSync(file, JSON.stringify(state))
        const result = await pass(LOCAL, { Status: 'exited' }, { resumeStopped: true })
        expect(result.failed, JSON.stringify(result)).to.have.length(1)
        expect(result.failed[0].reason).to.include('HUB_SEED_URLS')
        expect(stubs.start.called).to.equal(false)
    })
}

function restoreTests() {
    it('restore-dump refuses before it stops the service or touches the database', async function () {
        const { config, harness, makeFile } = require('./dump_restore_service.test/helpers')
        const { assertContainerHasHubSource } = require('../../src/services/mainnet_hub_source')
        for (const [env, refused] of [[LOCAL, true], [SOURCE, false]]) {
            const h = harness({ assertContainerHasHubSource: (target, id) => assertContainerHasHubSource(target, id, { execFileAsync: inspectAnswer(env) }) })
            const file = makeFile(h.directory, 'XChain_BTC_Testnet_Indexer.20261122T120000Z.sql.gz')
            const err = await h.restoreDump(config.XChainService.XCHAIN_INDEXER, 'bitcoin', 'mainnet', { file, yes: true, allowMainnet: true }).then(() => null, e => e)
            expect(/HUB_SEED_URLS/.test(err && err.message), String(err)).to.equal(refused)
            expect(h.events.includes('restart')).to.equal(!refused)
            if (refused) expect(h.events).to.deep.equal([])
        }
    })

    it('a bootstrap restore refuses before it stops the service or drops the database', async function () {
        const { makeStubs, stubVerifiedInner, loadBootstrapService } = require('./bootstrap_service.test/helpers/support')
        const stubs = makeStubs()
        stubVerifiedInner(stubs, { archivePath: '/data/bitcoin/mainnet/xchain-indexer/bootstrap/dump.sql.gz',
            innerName: 'dump.sql.gz', checksumName: 'dump.sha256', initiallyPresent: true })
        stubs.databaseService.getDatabaseContainerId.resolves('db-container')
        stubs.databaseService.askMariadbRootPassword.resolves('rootpass')
        stubs.db.getModuleContainer.resolves('ix')
        stubs.fs.promises.stat.resolves({ size: 1024 })
        stubs.containerEnv = LOCAL
        const saved = process.env.XCHAIN_NODE_REQUIRE_SIGNED_BOOTSTRAP
        process.env.XCHAIN_NODE_REQUIRE_SIGNED_BOOTSTRAP = '0'
        let err = null
        try {
            await loadBootstrapService(stubs).restoreBootstrap('bitcoin', 'mainnet', 'xchain-indexer', 'dump.sql.gz').catch(e => { err = e })
        } finally {
            if (saved === undefined) delete process.env.XCHAIN_NODE_REQUIRE_SIGNED_BOOTSTRAP
            else process.env.XCHAIN_NODE_REQUIRE_SIGNED_BOOTSTRAP = saved
        }
        expect(String(err && err.message)).to.include('HUB_SEED_URLS')
        expect([stubs.dockerService.stopContainer.called, stubs.dockerService.startContainer.called]).to.deep.equal([false, false])
        expect(stubs.execFile.args.map(([, args]) => args.join(' ')).join('\n')).to.not.include('DROP DATABASE')
    })
}

function resetTests() {
    it('an aborted reset does not start it again and gives the reason', async function () {
        const repoRefs = proxyquire('../../src/operations/module_operations/repo_refs', {})
        const startContainer = sinon.stub().resolves(true), said = []
        const { warn } = console
        console.warn = text => said.push(text)
        try {
            repoRefs.configure({ startContainer, db: {}, execFileAsync: inspectAnswer(LOCAL) })
            const failed = await repoRefs.restartStoppedModules([{ module: 'xchain-indexer', containerId: 'ix' },
                { module: 'xchain-decoder', containerId: 'dec' }], 'bitcoin', 'mainnet')
            expect(failed).to.deep.equal(['xchain-indexer'])
            expect(startContainer.args).to.deep.equal([['dec']])
            expect(said.join()).to.include('HUB_SEED_URLS')
        } finally { console.warn = warn }
    })

    it('reset hub-checkpoints refuses before it stops anything', async function () {
        const { resetHubCheckpoints } = require('../../src/cli/reset_hub_checkpoints')
        const row = name => JSON.stringify({ ID: name, Names: name, State: 'running' })
        const events = []
        const err = await resetHubCheckpoints(true, {
            NODE_PREFIX: 'rail', HUB_MODULE_NAME: 'xchain-hub', INDEXER_MODULE_NAME: 'xchain-indexer', EXTERNAL_DB: false,
            execFileAsync: async (cmd, args) => {
                if (args[0] === 'ps') return { stdout: ['rail-xchain-hub', 'rail-database', 'rail-bitcoin-mainnet-xchain-indexer'].map(row).join('\n') }
                if (args[0] === 'inspect') return { stdout: JSON.stringify(['HUB_DB_NAME=Hub', 'INDEXER_DB_NAME=Ix', 'HUB_API_URL=http://rail-xchain-hub:10000']) }
                return { stdout: '1\n' }
            },
            stopModuleContainer: async (stop, module, coin, network, id) => { events.push('stop ' + id) },
            startContainer: async id => { events.push('start ' + id) },
            stopContainer: async () => {}, getContainerStopSettings: async () => null, statusChanged: async () => {}, rootPassword: async () => 'x'
        }).then(() => null, e => e)
        expect(String(err && err.message)).to.include('HUB_SEED_URLS').and.include('still running')
        expect(events).to.deep.equal([])
    })
}

function poolResizeTests() {
    const { FakeDocker, writeBackups, DB } = require('./database_service.test/pool_resize/helpers/fake_docker')
    const FOLLOWER = 'xchain-node-bitcoin-mainnet-xchain-indexer'

    it('db pool resize refuses before it changes any container', async function () {
        const { resizePool } = require('../../src/services/database_service/pool_resize/resize')
        const docker = new FakeDocker()
        docker.find(FOLLOWER).Config.Env = ['INDEXER_DB_HOST=mariadb', ...LOCAL]
        const result = await resizePool(docker, { container: DB, size: '8G', backupDir: writeBackups(), log: () => {} })
        expect(result.ok).to.equal(false)
        expect(docker.mutated()).to.equal(false)
        expect((result.refusals || []).join()).to.include('HUB_SEED_URLS')
    })

    it('its recovery leaves one stopped and does not suggest docker start', async function () {
        const { startWriters } = require('../../src/services/database_service/pool_resize/writers')
        const said = [], start = sinon.stub()
        const container = { State: { Running: false }, Config: { Env: LOCAL } }
        const complete = await startWriters({ writers: [{ id: 'ix', name: FOLLOWER }], log: line => said.push(line),
            engine: { inspect: async () => container, start } })
        expect([complete, start.called]).to.deep.equal([false, false])
        expect(said.join()).to.include('HUB_SEED_URLS').and.not.include('docker start')
    })
}

// Modules that start containers none of which is an indexer, with what they start.
const NO_INDEXER = {
    'services/docker_service.js': 'defines the calls',
    'services/hub_service.js': 'the hub',
    'services/bootstrap_service/tracker_archive.js': 'the utxo tracker',
    'services/database_service/pool_resize/docker_engine.js': 'called by writers.js, and for the database',
    // Its targets come from reset_hub_checkpoint_targets.js, which checks them.
    'cli/reset_hub_checkpoints.js': 'checked targets'
}

function everyStartTest() {
    it('no other module starts a container without the check', function () {
        const files = fs.readdirSync(SRC, { recursive: true }).map(file => file.split(path.sep).join('/')).filter(file => file.endsWith('.js'))
        const starts = /\b(?:re)?startContainer\(|\brestartModuleContainer\(\w|\['(?:re)?start',/
        const unchecked = files.filter((file) => {
            const text = fs.readFileSync(path.join(SRC, file), 'utf8').replace(/^\s*(?:\/\/|\*).*$/gm, '').replace(/async function \w+\(/g, '')
            return starts.test(text) && !/HubSource\(/.test(text) && !NO_INDEXER[file]
        })
        expect(files.length).to.be.greaterThan(100)
        expect(unchecked).to.deep.equal([])
    })
}

describe('starts of a mainnet indexer that follows the hub of its own node', function () {
    autohealTests()
    restoreTests()
    resetTests()
    poolResizeTests()
    everyStartTest()
})
