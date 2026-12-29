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
//
// Pins which commands keep the command lock through their action. A command
// that writes state a concurrent deploy reads must hold it to exit; a command
// that only reads hands it back once preCheck is done.

const sinon       = require('sinon')
const { expect }  = require('chai')
const { Command } = require('commander')

const { installDispatch, SELF_UPDATE_HANDOFF_WAIT_MS } = require('../../../src/cli/dispatch')
const { registerToolCommands } = require('../../../src/cli/commands')

const SIGNALS = ['exit', 'SIGINT', 'SIGTERM']

// Build a real Commander tree with do-nothing actions, so the hook sees the
// same parent/child shape the shipped CLI gives it.
function buildProgram(deps) {
    const program = new Command()
    program.exitOverride()
    program.option('--verbose').option('--no-telemetry')
    installDispatch(program, deps)
    for (const name of ['install', 'update', 'reset', 'bootstrap', 'ps', 'logs', 'exec', 'shell', 'db-root-run'])
        program.command(name).allowUnknownOption().argument('[args...]').action(deps.action)
    program.command('clear-reorg-halt').argument('<chain>').argument('<network>')
        .option('--reason <text>').option('--dry-run').action(deps.action)
    program.command('bootstrap-restore-rehearsal').argument('<chain>').argument('<network>')
        .option('--file <name>').action(deps.action)
    program.command('bootstrap-republish-clear').argument('<combo>')
        .requiredOption('--at <time>').action(deps.action)
    program.command('db-pool-resize').requiredOption('--size <size>').action(deps.action)
    const validator = program.command('validator').action(deps.action)
    validator.command('init').option('--force').option('--force-wallets').action(deps.action)
    validator.command('stake').option('--broadcast').action(deps.action)
    validator.command('unstake').option('--broadcast').action(deps.action)
    validator.command('status').action(deps.action)
    validator.command('drift').action(deps.action)
    return program
}

function makeDeps() {
    const release = sinon.stub()
    return {
        release,
        config: {},
        action: sinon.stub(),
        setVerbose: sinon.stub(),
        maybeSelfUpdateBeforeUpdate: sinon.stub().resolves(),
        redactSecrets: (s) => s,
        acquireCommandLock: sinon.stub().returns(release),
        preCheck: sinon.stub().resolves(),
        resolveNoRefInstallTarget: sinon.stub().resolves({
            kind: 'release', ref: 'v1.2.3', tag: 'v1.2.3', manifest: {}, resolvedFrom: 'test'
        }),
        refForPreCheck: sinon.stub().returns(null),
        commandRepairsHub: sinon.stub().returns(false),
        maybeReportTelemetry: sinon.stub().resolves(),
        noticeNewerRelease: sinon.stub().resolves()
    }
}

let listenersBefore

// Drop the exit/signal handlers a hold-through lock registers, so no stub
// release outlives its test.
function snapshotListeners() {
    listenersBefore = {}
    for (const ev of SIGNALS) listenersBefore[ev] = process.listeners(ev)
}

function restoreListeners() {
    for (const ev of SIGNALS) {
        for (const fn of process.listeners(ev)) {
            if (!listenersBefore[ev].includes(fn)) process.removeListener(ev, fn)
        }
    }
    sinon.restore()
}

async function run(argv, config = {}) {
    const deps = Object.assign(makeDeps(), { config })
    await buildProgram(deps).parseAsync(argv, { from: 'user' })
    return deps
}

function registerRehearsalLockTests() {
    it('bootstrap-restore-rehearsal keeps the lock from preCheck through its disposable database', async function () {
        const deps = await run(['bootstrap-restore-rehearsal', 'bitcoin', 'mainnet'])
        expect(deps.acquireCommandLock.calledOnceWith({ command: 'bootstrap-restore-rehearsal', waitMs: 0 })).to.be.true
        expect(deps.preCheck.calledOnce).to.be.true
        expect(deps.release.called).to.be.false
        expect(deps.action.calledOnce).to.be.true
    })

    it('bootstrap-restore-rehearsal waits the mutating wait during preCheck, not the read-only one', async function () {
        const deps = await run(['bootstrap-restore-rehearsal', 'bitcoin', 'mainnet'], { XCHAIN_NODE_MUTATING_LOCK_WAIT_MS: '30000' })
        expect(deps.acquireCommandLock.calledOnceWith({ command: 'bootstrap-restore-rehearsal', waitMs: 30000 })).to.be.true
    })

    // Exercise the shipped action because a second acquire there would refuse its own held lock.
    it('bootstrap-restore-rehearsal action takes no second lock of its own', async function () {
        const exitStub = sinon.stub(process, 'exit')
        const deps = makeDeps()
        const program = new Command()
        program.exitOverride()
        program.option('--verbose').option('--no-telemetry')
        installDispatch(program, deps)
        registerToolCommands(program, deps)
        // Use regtest to make the rehearsal refuse before it touches any database.
        await program.parseAsync(['bootstrap-restore-rehearsal', 'bitcoin', 'regtest'], { from: 'user' })
        expect(deps.acquireCommandLock.calledOnceWith({ command: 'bootstrap-restore-rehearsal', waitMs: 0 })).to.be.true
        expect(deps.release.called).to.be.false
        expect(exitStub.calledOnceWith(1)).to.be.true
    })
}

function registerDbRootRunDispatchTest() {
    it('db-root-run skips preCheck so its stdout stays a clean database stream', async function () {
        const deps = await run(['db-root-run'])
        expect(deps.acquireCommandLock.calledOnceWith({ command: 'db-root-run', waitMs: 15000 })).to.be.true
        expect(deps.preCheck.called).to.be.false
        expect(deps.release.called).to.be.false
        expect(deps.action.calledOnce).to.be.true
        expect(deps.action.firstCall.args.at(-1).commandLockRelease).to.equal(deps.release)
    })
}

function registerBootstrapRepublishClearTest() {
    it('db-pool-resize holds the mutating lock to exit without running preCheck', async function () {
        const deps = await run(['db-pool-resize', '--size', '8G'])
        expect(deps.acquireCommandLock.calledOnceWith({ command: 'db-pool-resize', waitMs: 0 })).to.be.true
        expect(deps.preCheck.called).to.be.false
        expect(deps.release.called).to.be.false
    })

    it('bootstrap-republish-clear holds the reset lock without running preCheck', async function () {
        const deps = await run([
            'bootstrap-republish-clear', 'xchain-decoder:bitcoin:testnet',
            '--at', '2026-09-01T01:00:00Z'
        ])
        expect(deps.acquireCommandLock.calledOnceWith({ command: 'bootstrap-republish-clear', waitMs: 0 })).to.be.true
        expect(deps.preCheck.called).to.be.false
        expect(deps.release.called).to.be.false
        expect(deps.action.calledOnce).to.be.true
    })
}

describe('CLI dispatch: commands that hold the lock through their action', function () {
    beforeEach(snapshotListeners)
    afterEach(restoreListeners)

    for (const argv of [['install', 'xchain-hub'], ['update', 'xchain-hub'], ['reset', 'xchain-decoder'], ['bootstrap', 'restore']]) {
        it(`${argv[0]} keeps the lock and refuses a held one at once`, async function () {
            const deps = await run(argv)
            expect(deps.acquireCommandLock.calledOnceWith({ command: argv[0], waitMs: 0 })).to.be.true
            expect(deps.release.called).to.be.false
            expect(deps.action.calledOnce).to.be.true
        })
    }

    it('hands one no-ref install target to preCheck', async function () {
        const deps = await run(['install', 'xchain-hub'])
        expect(deps.resolveNoRefInstallTarget.calledOnce).to.equal(true)
        expect(deps.preCheck.firstCall.args[4].installTarget)
            .to.equal(await deps.resolveNoRefInstallTarget.firstCall.returnValue)
    })

    it('leaves the preCheck argument list at four for a command that is not a no-ref install', async function () {
        for (const argv of [['reset', 'xchain-decoder'], ['update', 'xchain-explorer'], ['install', 'xchain-hub', 'develop']]) {
            const deps = await run(argv)
            expect(deps.resolveNoRefInstallTarget.called, argv.join(' ')).to.equal(false)
            expect(deps.preCheck.firstCall.args, argv.join(' ')).to.have.length(4)
        }
    })

    it('keeps a command option set when it adds the no-ref install target', async function () {
        const deps = await run(['reset', 'hub-checkpoints'])
        expect(deps.preCheck.firstCall.args[4]).to.deep.equal({ hubPushOptional: true })
    })

    it('clear-reorg-halt keeps the lock through its database check and audited write', async function () {
        const deps = await run(['clear-reorg-halt', 'bitcoin', 'regtest', '--reason', 'known good replica'])
        expect(deps.acquireCommandLock.calledOnceWith({ command: 'clear-reorg-halt', waitMs: 0 })).to.be.true
        expect(deps.preCheck.calledOnce).to.be.true
        expect(deps.release.called).to.be.false
    })

    it('clear-reorg-halt --dry-run is serialized too, so its verdict cannot describe a DB mid-reset', async function () {
        const deps = await run(['clear-reorg-halt', 'bitcoin', 'regtest', '--dry-run'])
        expect(deps.acquireCommandLock.calledOnceWith({ command: 'clear-reorg-halt', waitMs: 0 })).to.be.true
        expect(deps.release.called).to.be.false
    })

    registerBootstrapRepublishClearTest()
    registerDbRootRunDispatchTest()

    registerRehearsalLockTests()
})

describe('CLI dispatch: the release update a self-update re-executes', function () {
    beforeEach(snapshotListeners)
    afterEach(restoreListeners)

    const TARGET = { XCHAIN_NODE_UPDATE_TARGET: 'v0.99.0' }

    it('waits out a mutator that took the handed-back lock instead of refusing at once', async function () {
        const deps = await run(['update', 'all', 'v0.99.0'], TARGET)
        expect(deps.acquireCommandLock.calledOnceWith({ command: 'update', waitMs: SELF_UPDATE_HANDOFF_WAIT_MS })).to.be.true
        expect(deps.release.called).to.be.false
    })

    it('keeps an operator wait longer than the handoff floor', async function () {
        const deps = await run(['update', 'all', 'v0.99.0'], { ...TARGET, XCHAIN_NODE_MUTATING_LOCK_WAIT_MS: '90000' })
        expect(deps.acquireCommandLock.calledOnceWith({ command: 'update', waitMs: 90000 })).to.be.true
    })

    it('gives no other mutator the floor, even with the target marker set', async function () {
        const deps = await run(['install', 'xchain-hub'], TARGET)
        expect(deps.acquireCommandLock.calledOnceWith({ command: 'install', waitMs: 0 })).to.be.true
    })
})

describe('CLI dispatch: commands that hand the lock back after preCheck', function () {
    beforeEach(snapshotListeners)
    afterEach(restoreListeners)

    for (const name of ['ps', 'logs']) {
        it(`${name} releases the lock once preCheck returns`, async function () {
            const deps = await run([name])
            expect(deps.acquireCommandLock.calledOnceWith({ command: name, waitMs: 15000 })).to.be.true
            expect(deps.release.calledOnce).to.be.true
            expect(deps.release.calledAfter(deps.preCheck)).to.be.true
        })
    }

    for (const name of ['exec', 'shell']) {
        it(`${name} releases the lock once preCheck returns`, async function () {
            const exitListeners = process.listeners('exit').length
            const deps = await run([name])
            expect(deps.acquireCommandLock.calledOnceWith({ command: name, waitMs: 15000 })).to.be.true
            expect(deps.release.called).to.be.false
            expect(process.listeners('exit')).to.have.length(exitListeners + 1)
        })
    }

    it('exec and shell retain the bounded wait when the mutating wait is configured', async function () {
        for (const name of ['exec', 'shell']) {
            const deps = await run([name], { XCHAIN_NODE_MUTATING_LOCK_WAIT_MS: '30000' })
            expect(deps.acquireCommandLock.calledOnceWith({ command: name, waitMs: 15000 })).to.be.true
        }
    })
})

describe('CLI dispatch: validator subcommands', function () {
    beforeEach(snapshotListeners)
    afterEach(restoreListeners)

    for (const flags of [[], ['--force'], ['--force-wallets']]) {
        it(`${['validator init', ...flags].join(' ')} holds the lock to exit and still skips preCheck`, async function () {
            const deps = await run(['validator', 'init', ...flags])
            expect(deps.acquireCommandLock.calledOnceWith({ command: 'validator init', waitMs: 0 })).to.be.true
            expect(deps.release.called).to.be.false
            expect(deps.preCheck.called).to.be.false
            expect(deps.action.calledOnce).to.be.true
        })
    }

    it('validator init --force is refused, and never regenerates the key, while another run holds the lock', async function () {
        const exitStub = sinon.stub(process, 'exit')
        sinon.stub(console, 'error')
        const deps = makeDeps()
        const held = new Error('Another xchain-node instance (running "update") holds the command lock')
        held.code = 'ELOCKHELD'
        deps.acquireCommandLock = sinon.stub().throws(held)
        // Stand in for the real exit: a refused lock must end the run before the action.
        exitStub.callsFake((code) => { throw Object.assign(new Error('exit'), { exitCode: code }) })
        let exited = null
        try {
            await buildProgram(deps).parseAsync(['validator', 'init', '--force'], { from: 'user' })
        } catch (err) {
            exited = err.exitCode
        }
        expect(exited).to.equal(1)
        expect(deps.action.called).to.be.false
    })

    // --broadcast too: its service locks only the sends, and a dispatch hold would refuse that service's own lock.
    for (const argv of [['validator', 'status'], ['validator', 'drift'], ['validator', 'stake'], ['validator', 'unstake'],
        ['validator', 'stake', '--broadcast'], ['validator', 'unstake', '--broadcast'], ['validator']]) {
        it(`${argv.join(' ')} takes no lock and runs no preCheck`, async function () {
            const deps = await run(argv)
            expect(deps.acquireCommandLock.called).to.be.false
            expect(deps.preCheck.called).to.be.false
        })
    }
})
