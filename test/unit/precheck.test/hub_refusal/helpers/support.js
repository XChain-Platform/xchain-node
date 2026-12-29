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

const sinon      = require('sinon')
const { configStub } = require('../../../../helpers/config_stub')
const proxyquire = require('proxyquire').noCallThru()
const pushRefusal = require('../../../../../src/services/hub_service/push_refusal')

const HUB = 'xchain-hub'
const NOT_LEADER = 'Not the leader for seq 447 (leader: 2543b92f)'
const pushError = answer => 'There was a problem trying to update a config in the xchain-hub module (last error: ' +
    'hub refused config push → ' + answer + '; if this is a connection failure, check `docker logs` for the module - the service is not starting)'

// Fails every push; an attach-only call succeeds.
const failingPush = error => sinon.spy(({ skipConfigPush } = {}) => skipConfigPush ? Promise.resolve() : Promise.reject(error))
// Refuses every push; an attach-only call succeeds.
const refusingHub = (answer = NOT_LEADER) => sinon.spy(async ({ skipConfigPush } = {}) => {
    if (!skipConfigPush) throw pushError(answer)
})

function loadPrecheck({ updateHub = refusingHub(), updateExplorer = sinon.stub().resolves(),
    installHubModule = sinon.stub().resolves(), hubId = 'old-hub', answering = true } = {}) {
    const getModuleContainerStrict = hubId instanceof Error ? sinon.stub().rejects(hubId) : sinon.stub().resolves(hubId)
    const precheck = proxyquire('../../../../../src/precheck.js', {
        'fs': { existsSync: () => true, mkdirSync: () => {} },
        './config': configStub({ dataDir: '/tmp/x', moduleDir: '/tmp/x', tmpDir: '/tmp/x', containersFilesDir: '/tmp/x', EXTERNAL_DB: false }),
        './state': { db: { createDatabase: sinon.stub().resolves(), getModuleContainerStrict }, isVerbose: () => false },
        './utils/helpers': { redactSecrets: e => e },
        './services/docker_service': {
            checkDockerInstalledAndReachable: sinon.stub().resolves(), createDockerNetwork: sinon.stub().resolves(),
            checkContainerdDataRootRelocation: sinon.stub().resolves(null), checkMemoryLimitSupport: sinon.stub().resolves(null)
        },
        './services/config_service': { getDockerNetwork: () => 'xchain', applyHubApiKeyFromSidecar: sinon.stub().resolves() },
        './services/version_service': { checkAllRemoteVersions: sinon.stub().resolves() },
        './services/status_service': { getStatus: sinon.stub().resolves() },
        './services/hub_service': { installHubModule, updateHub, isHubAnswering: sinon.stub().resolves(answering) },
        './services/explorer_service': { updateExplorer },
        './services/database_service': {
            buildDatabaseModule: sinon.stub().resolves(),
            ensureXchainNodeAccess: sinon.stub().resolves({ user: 'u', password: 'p', database: 'xchain_node' }),
            getDatabaseHostPort: sinon.stub().resolves(13306), getExternalDbConfig: sinon.stub().resolves({})
        },
        './services/discovery_service': { scanAndRegisterModules: sinon.stub().resolves() }
    })
    return { precheck, updateHub, updateExplorer }
}

// Everything the run printed since quiet().
const printed = []
function quiet() {
    printed.length = 0
    sinon.stub(console, 'log').callsFake((...a) => printed.push(a.join(' ')))
    sinon.stub(console, 'error').callsFake((...a) => printed.push(a.join(' ')))
    sinon.stub(console, 'warn').callsFake((...a) => printed.push(a.join(' ')))
}
function restore() {
    sinon.restore()
    pushRefusal.expectHubReplacement(null)
}

const run = (precheck, options = { replacesHub: true }) => precheck.preCheck(false, true, null, true, options)
const failure = promise => promise.then(() => null, err => err)

function loadStatusService(updateHub) {
    return proxyquire('../../../../../src/services/status_service', {
        './peer_services': { bindPeerServices: () => ({ hubService: { updateHub }, explorerService: { updateExplorer: async () => {} } }) }
    })
}

// The real push, against a connector that answers as told.
function pushToHub(updateConfig, clock = {}) {
    const { updateHubOrExplorer } = require('../../../../../src/services/hub_service/update_hub_or_explorer')
    class HubConnector { async updateConfig() { return updateConfig(this) } }
    return updateHubOrExplorer(HUB, {
        HUB_MODULE_NAME: HUB, EXPLORER_MODULE_NAME: 'xchain-explorer', EXTERNAL_DB: false, XChainService: { XCHAIN_INDEXER: 'xchain-indexer' },
        getDefaultConfig: async () => ({}), getStatus: async () => {}, isStatusUpdated: () => true, getLastStatus: () => ({}),
        isCheckpointSelfSyncEnabled: async () => false, HubConnector, redactSecrets: s => s, logger: { info() {}, warn() {} },
        sleep: async () => {}, ...clock
    })
}

function commandRun(deps) {
    const { Command } = require('commander')
    const { registerPrimaryCommands } = require('../../../../../src/cli/commands/primary_commands')
    const program = new Command()
    program.exitOverride()
    registerPrimaryCommands(program, {
        filterCommandParameters: () => ({}), resolveArgs: () => ({ service: HUB }), redactSecrets: s => s,
        getStatus: async () => {}, config: {}, ...deps
    })
    return program
}

async function preCheckOptions(argv) {
    const { Command } = require('commander')
    const { installDispatch } = require('../../../../../src/cli/dispatch')
    const deps = {
        config: {}, setVerbose: sinon.stub(), maybeSelfUpdateBeforeUpdate: sinon.stub().resolves(), redactSecrets: s => s,
        acquireCommandLock: sinon.stub().returns(sinon.stub()), preCheck: sinon.stub().resolves(),
        refForPreCheck: sinon.stub().returns(null), commandRepairsHub: sinon.stub().returns(true),
        maybeReportTelemetry: sinon.stub().resolves(), noticeNewerRelease: sinon.stub().resolves(), validateRestoreDumpArgs: () => {},
        resolveNoRefInstallTarget: async () => null
    }
    const program = new Command()
    program.exitOverride()
    program.option('--verbose').option('--no-telemetry')
    installDispatch(program, deps)
    program.command(argv[0]).argument('[args...]').action(() => {})
    await program.parseAsync(argv, { from: 'user' })
    return deps.preCheck.firstCall.args[4]
}

// A fake clock and a hub that always gives one answer; only sleeping moves the time.
function timedHub(answer = 'hub refused config push → ' + NOT_LEADER) {
    const seen = { attempts: 0, clock: 0 }
    seen.push = () => pushToHub((connector) => {
        seen.attempts++
        connector.lastFailures = ['http://127.0.0.1:1 → ' + answer]
        connector.lastFailureStatuses = [200]
        return false
    }, { sleep: async (ms) => { seen.clock += ms }, now: () => seen.clock })
    seen.updateHub = ({ skipConfigPush } = {}) => skipConfigPush ? Promise.resolve() : seen.push()
    return seen
}

// Stand in for process.exit and the registry row of the hub; returns the exit stub's getter.
function commandHooks(before = () => {}) {
    const { db } = require('../../../../../src/state')
    let exit, hadLookup
    beforeEach(function () {
        quiet()
        exit = sinon.stub(process, 'exit')
        hadLookup = Object.getOwnPropertyDescriptor(db, 'getModuleContainer')
        db.getModuleContainer = async () => 'new-hub'
        before()
    })
    afterEach(function () {
        if (hadLookup) Object.defineProperty(db, 'getModuleContainer', hadLookup)
        else delete db.getModuleContainer
        restore()
    })
    return { db, exitCode: () => exit.firstCall.args[0] }
}

module.exports = {
    HUB, NOT_LEADER, pushError, failingPush, refusingHub, loadPrecheck, printed, quiet, restore, run, failure,
    loadStatusService, pushToHub, commandRun, preCheckOptions, timedHub, commandHooks, pushRefusal
}
