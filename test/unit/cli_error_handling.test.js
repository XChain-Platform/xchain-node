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
const { expect } = require('chai')
const path       = require('path')
const proxyquire = require('proxyquire')

const { installUnhandledRejectionHandler } = require('../../src/cli')

const CLI_PATH = path.join(__dirname, '../../src/cli.js')

// Builds the CLI's command handlers with moduleOperations stubbed, so the exit
// code the CLI chooses can be observed without a live stack.
function loadCli(opsOverrides = {}) {
    const { Command } = require('commander')
    const captured = new Command()
    const cli = proxyquire(CLI_PATH, {
        'commander': { Command: function () { captured.parse = sinon.stub(); return captured } },
        './precheck': { preCheck: sinon.stub().resolves() },
        './state': { setVerbose: sinon.stub(), db: {} },
        './utils/command_lock': { acquireCommandLock: sinon.stub().returns(function release() {}) },
        './services/telemetry_service': { maybeReportTelemetry: sinon.stub().resolves() },
        './services/config_service': {
            filterCommandParameters: sinon.stub().returns({ bitcoin: { regtest: ['xchain-indexer'] } }),
            resolveArgs: sinon.stub().returns({ service: 'xchain-indexer', chain: 'bitcoin', network: 'regtest', branch: 'master' })
        },
        './operations/module_operations': {
            installModules: sinon.stub().resolves(),
            updateModules: sinon.stub().resolves({ updated: [{}], skipped: [] }),
            uninstallModules: sinon.stub().resolves({ uninstalled: [{}], skipped: [] }),
            recreateModules: sinon.stub().resolves({ recreated: [{}], skipped: [] }),
            logModules: sinon.stub().resolves(),
            monitorModules: sinon.stub().resolves(),
            restartModules: sinon.stub().resolves(),
            stopModules: sinon.stub().resolves(),
            startModules: sinon.stub().resolves(),
            execModules: sinon.stub().resolves(true),
            shellModule: sinon.stub().resolves(),
            runE2ETest: sinon.stub().resolves({ logFile: '', exitCode: 0 }),
            resetModules: sinon.stub().resolves(),
            listServedBootstrapCombos: sinon.stub().resolves([]),
            ...opsOverrides
        },
        './services/status_service': { getStatus: sinon.stub().resolves(), statusChanged: sinon.stub().resolves() }
    })
    cli.parseCommand()
    return captured
}

function loadUpdateAction(updateModulesStub) {
    return loadCli({ updateModules: updateModulesStub })
}

async function runUpdate(program) {
    await program.parseAsync(['update', 'xchain-indexer', 'bitcoin', 'regtest', 'master'], { from: 'user' })
}

async function verifyRegistryFailureExit(exitStub, errorStub) {
    const program = loadUpdateAction(sinon.stub().resolves({
        updated: [], skipped: [],
        failed: [{ module: 'xchain-indexer', coin: 'bitcoin', network: 'regtest', reason: 'module registry unreadable (pool closed)' }]
    }))
    await runUpdate(program)
    expect(errorStub.calledWithMatch(/xchain-indexer \(bitcoin regtest\).*registry unreadable/)).to.be.true
    expect(exitStub.calledWith(1)).to.be.true
    expect(exitStub.calledWith(0)).to.be.false
}

// The row this covers: `update` printed a refusal / did nothing and still left
// the shell with a success code, so every `&& echo ok`, CI step and deploy
// script concluded the redeploy had landed.
describe('CLI `update` exit code', function () {

    let exitStub, errorStub

    beforeEach(function () {
        exitStub  = sinon.stub(process, 'exit')
        errorStub = sinon.stub(console, 'error')
    })

    afterEach(function () { sinon.restore() })

    it('exits NON-ZERO when the update throws (skew-guard refusal)', async function () {
        const refusal = new Error('update refused: xchain-indexer requires hub >= 2.2.0')
        const program = loadUpdateAction(sinon.stub().rejects(refusal))
        await runUpdate(program)
        expect(errorStub.calledWithMatch(/update failed: update refused/)).to.be.true
        expect(exitStub.calledWith(1)).to.be.true
        expect(exitStub.calledWith(0)).to.be.false
    })

    it('exits NON-ZERO when the update changed nothing (silent no-op redeploy)', async function () {
        const program = loadUpdateAction(sinon.stub().resolves({
            updated: [],
            skipped: [{ module: 'xchain-indexer', coin: 'bitcoin', network: 'regtest', reason: 'not-installed' }]
        }))
        await runUpdate(program)
        expect(errorStub.calledWithMatch(/nothing was updated/)).to.be.true
        expect(errorStub.calledWithMatch(/not-installed/)).to.be.true
        expect(exitStub.calledWith(1)).to.be.true
        expect(exitStub.calledWith(0)).to.be.false
    })

    it('exits ZERO when a module was actually updated', async function () {
        const program = loadUpdateAction(sinon.stub().resolves({
            updated: [{ module: 'xchain-indexer', coin: 'bitcoin', network: 'regtest' }],
            skipped: []
        }))
        await runUpdate(program)
        expect(exitStub.calledWith(0)).to.be.true
        expect(exitStub.calledWith(1)).to.be.false
    })

    it('reports both halves when part of the run updated and part refused', async function () {
        const program = loadUpdateAction(sinon.stub().resolves({
            updated: [{ module: 'xchain-indexer', coin: 'dogecoin', network: 'regtest' }],
            skipped: [],
            failed: [{ module: 'xchain-indexer', coin: 'bitcoin', network: 'regtest', reason: 'Refusing to rotate the bitcoin regtest MariaDB accounts' }]
        }))
        await runUpdate(program)
        expect(errorStub.calledWithMatch(/updated: xchain-indexer \(dogecoin regtest\)/)).to.be.true
        expect(errorStub.calledWithMatch(/failed: xchain-indexer \(bitcoin regtest\).*Refusing to rotate/)).to.be.true
        expect(exitStub.calledWith(1)).to.be.true
        expect(exitStub.calledWith(0)).to.be.false
    })

    it('names registry failures when no requested module was updated',
        async function () { await verifyRegistryFailureExit(exitStub, errorStub) })
})

// Same shape as the `update` no-op above: `recreate` printed "recreate does not
// apply to <module>", recreated nothing, and exited 0.
describe('CLI `recreate` exit code', function () {

    let exitStub, errorStub

    beforeEach(function () {
        exitStub  = sinon.stub(process, 'exit')
        errorStub = sinon.stub(console, 'error')
    })

    afterEach(function () { sinon.restore() })

    async function runRecreate(program) {
        await program.parseAsync(['recreate', 'node', 'bitcoin', 'regtest'], { from: 'user' })
    }

    it('exits NON-ZERO when every requested module was refused', async function () {
        const program = loadCli({
            recreateModules: sinon.stub().resolves({
                recreated: [],
                skipped: [{ module: 'node', coin: 'bitcoin', network: 'regtest', reason: 'not-recreatable' }]
            })
        })
        await runRecreate(program)
        expect(errorStub.calledWithMatch(/nothing was recreated/)).to.be.true
        expect(errorStub.calledWithMatch(/not-recreatable/)).to.be.true
        expect(exitStub.calledWith(1)).to.be.true
        expect(exitStub.calledWith(0)).to.be.false
    })

    it('exits NON-ZERO when recreate throws', async function () {
        const program = loadCli({ recreateModules: sinon.stub().rejects(new Error('No local image tagged x to reuse')) })
        await runRecreate(program)
        expect(errorStub.calledWithMatch(/recreate failed: No local image tagged/)).to.be.true
        expect(exitStub.calledWith(1)).to.be.true
    })

    it('exits ZERO when a container was actually recreated', async function () {
        const program = loadCli({
            recreateModules: sinon.stub().resolves({
                recreated: [{ module: 'xchain-indexer', coin: 'bitcoin', network: 'regtest' }],
                skipped: []
            })
        })
        await runRecreate(program)
        expect(exitStub.calledWith(0)).to.be.true
        expect(exitStub.calledWith(1)).to.be.false
    })
})

// `uninstall` printed the per-module error and exited 0, so a teardown that left
// containers running read as a clean one.
describe('CLI `uninstall` exit code', function () {

    let exitStub, errorStub

    beforeEach(function () {
        exitStub  = sinon.stub(process, 'exit')
        errorStub = sinon.stub(console, 'error')
    })

    afterEach(function () { sinon.restore() })

    async function runUninstall(program) {
        await program.parseAsync(['uninstall', 'xchain-indexer', 'bitcoin', 'regtest'], { from: 'user' })
    }

    it('exits NON-ZERO when a module failed to uninstall', async function () {
        const failure = new Error('uninstall failed for 1 module: xchain-indexer (bitcoin regtest): container kill failed')
        const program = loadCli({ uninstallModules: sinon.stub().rejects(failure) })
        await runUninstall(program)
        expect(errorStub.calledWithMatch(/uninstall failed for 1 module/)).to.be.true
        expect(exitStub.calledWith(1)).to.be.true
        expect(exitStub.calledWith(0)).to.be.false
    })

    it('exits ZERO when every module came down', async function () {
        const program = loadCli({
            uninstallModules: sinon.stub().resolves({ uninstalled: [{ module: 'xchain-indexer' }], skipped: [] })
        })
        await runUninstall(program)
        expect(exitStub.calledWith(0)).to.be.true
        expect(exitStub.calledWith(1)).to.be.false
    })
})

// A failed `update` used to reach the operator as an ERR_UNHANDLED_REJECTION
// stack, because commander's parse() is synchronous and several services reject
// with a plain string. The backstop must turn that into a readable line and a
// non-zero exit.
describe('CLI unhandled-rejection backstop', function () {

    let installed, exitStub, errorStub

    beforeEach(function () {
        const before = process.listeners('unhandledRejection')
        installUnhandledRejectionHandler()
        installed = process.listeners('unhandledRejection').filter((l) => !before.includes(l))
        exitStub  = sinon.stub(process, 'exit')
        errorStub = sinon.stub(console, 'error')
    })

    afterEach(function () {
        for (const listener of installed) process.removeListener('unhandledRejection', listener)
        sinon.restore()
    })

    it('registers exactly one handler', function () {
        expect(installed).to.have.lengthOf(1)
    })

    it('prints a string reason readably and exits non-zero', function () {
        installed[0]("Error cloning project: branch 'feature-mainnet-hotfix' not found for module 'xchain-hub'")
        expect(errorStub.calledOnce).to.be.true
        const line = errorStub.firstCall.args[0]
        expect(line).to.include('command failed')
        expect(line).to.include("branch 'feature-mainnet-hotfix' not found")
        expect(line).to.not.include('[object Object]')
        expect(exitStub.calledWith(1)).to.be.true
    })

    it('keeps the stack when the reason is a real Error', function () {
        const err = new Error('genuine bug')
        installed[0](err)
        expect(errorStub.firstCall.args[0]).to.include('genuine bug')
        expect(errorStub.firstCall.args[0]).to.include('cli_error_handling.test.js')
        expect(exitStub.calledWith(1)).to.be.true
    })
})

// A runbook that stops a service before a backup reads the exit status, so a
// start, stop or restart that failed must not leave the shell with success.
describe('CLI `start`/`stop`/`restart` exit code', function () {

    let exitStub, errorStub

    beforeEach(function () {
        exitStub  = sinon.stub(process, 'exit')
        errorStub = sinon.stub(console, 'error')
    })

    afterEach(function () { sinon.restore() })

    for (const [verb, op] of [['start', 'startModules'], ['stop', 'stopModules'], ['restart', 'restartModules']]) {
        it(`exits NON-ZERO and names the module when ${verb} fails`, async function () {
            const failure = new Error(`${verb} failed for 1 module: xchain-indexer (bitcoin regtest): docker said no`)
            const program = loadCli({ [op]: sinon.stub().rejects(failure) })
            await program.parseAsync([verb, 'xchain-indexer', 'bitcoin', 'regtest'], { from: 'user' })
            expect(errorStub.calledWithMatch(new RegExp(`${verb} failed: ${verb} failed for 1 module: xchain-indexer`))).to.be.true
            expect(exitStub.calledWith(1)).to.be.true
            expect(exitStub.calledWith(0)).to.be.false
        })

        it(`exits ZERO when ${verb} succeeds`, async function () {
            const program = loadCli({ [op]: sinon.stub().resolves(true) })
            await program.parseAsync([verb, 'xchain-indexer', 'bitcoin', 'regtest'], { from: 'user' })
            expect(exitStub.calledWith(0)).to.be.true
            expect(exitStub.calledWith(1)).to.be.false
        })
    }
})
