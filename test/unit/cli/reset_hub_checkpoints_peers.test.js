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

const { expect } = require('chai')
const sinon = require('sinon')
const { Command } = require('commander')
const { registerPreRecoveryCommands } = require('../../../src/cli/errors')
const { resetHubCheckpoints } = require('../../../src/cli/reset_hub_checkpoints')

const row = (name, state = 'running') => ({ ID: name + '-id', Names: name, State: state })

// A federated rail: the CLI's hub, two hand-built peers on their own databases,
// a dated drill snapshot of a peer, and one indexer.
const CONTAINERS = [
    row('rail-xchain-hub'), row('rail-xchain-hub-b'), row('rail-xchain-hub-c'),
    row('rail-xchain-hub-b-pre-hb157-hub', 'exited'), row('rail-database'),
    row('rail-dogecoin-regtest-xchain-indexer'), row('rail-xchain-explorer')
]
const ENVIRONMENTS = {
    'rail-xchain-hub-id': ['HUB_DB_NAME=Hub_A'],
    'rail-xchain-hub-b-id': ['HUB_DB_NAME=Hub_B'],
    'rail-xchain-hub-c-id': ['HUB_DB_NAME=Hub_C'],
    'rail-xchain-hub-b-pre-hb157-hub-id': ['HUB_DB_NAME=Hub_Snapshot'],
    'rail-dogecoin-regtest-xchain-indexer-id': ['INDEXER_DB_NAME=Doge_Indexer']
}

function harness(probe = null, options = {}) {
    const rebuilt = [], events = [], logins = []
    const containers = CONTAINERS.map(container => ({
        ...container, State: options.states && options.states[container.ID] || container.State
    }))
    const execFileAsync = sinon.stub().callsFake(async (command, args, execOptions) => {
        if (args[0] === 'ps') return { stdout: containers.map(value => JSON.stringify(value)).join('\n') }
        if (args[0] === 'inspect') return { stdout: JSON.stringify(ENVIRONMENTS[args[5]]) }
        const [script, database, table, query] = [args[6], args[8], args[9], args[10]]
        logins.push({ argv: args.join(' '), password: execOptions && execOptions.env && execOptions.env.MYSQL_PWD })
        if (query && query.includes('information_schema.TABLES')) {
            const answer = probe ? probe({ script, database, table, query }) : undefined
            if (answer !== undefined) return answer
            return { stdout: '1\n' }
        }
        const target = database + '.' + table
        rebuilt.push(target)
        if (target === options.failRebuild) {
            throw Object.assign(new Error('rebuild refused'), { stderr: 'ERROR 1030: simulated' })
        }
        return { stdout: '' }
    })
    const statusChanged = options.statusError
        ? sinon.stub().rejects(new Error(options.statusError))
        : sinon.stub().resolves()
    const dependencies = {
        NODE_PREFIX: 'rail', HUB_MODULE_NAME: 'xchain-hub', INDEXER_MODULE_NAME: 'xchain-indexer', EXTERNAL_DB: false, execFileAsync,
        stopContainer: async (id) => {
            events.push('stop:' + id)
            if (id === options.failStop) throw new Error('stop refused')
            return true
        },
        startContainer: async (id) => {
            events.push('start:' + id)
            if (id === options.failStart) throw new Error('start refused')
            return true
        },
        stopModuleContainer: (...args) => args[0](args[4]),
        getContainerStopSettings: sinon.stub().resolves(null),
        statusChanged,
        rootPassword: async () => 'root-pw',
        writeCheckpointBackup: async () => ({ path: '/backups/test.sql' })
    }
    return { rebuilt, events, logins, dependencies, statusChanged }
}

async function drive(state, extra = []) {
    const program = new Command()
    program.exitOverride()
    registerPreRecoveryCommands(program, {
        resetModules: sinon.stub().rejects(new Error('ordinary reset path called')),
        hubCheckpointDependencies: state.dependencies
    })
    const exit = sinon.stub(process, 'exit')
    try {
        await program.parseAsync(['node', 'xchain-node', 'reset', 'hub-checkpoints', '--yes', ...extra])
        return exit.firstCall && exit.firstCall.args[0]
    } finally {
        exit.restore()
    }
}

describe('CLI reset hub-checkpoints: federation peers and --with-capabilities @regression', function () {
    it('stops, rebuilds and restarts every federation peer with the CLI hub, never a drill snapshot', async function () {
        const state = harness()
        expect(await drive(state)).to.equal(0)
        for (const hub of ['rail-xchain-hub', 'rail-xchain-hub-b', 'rail-xchain-hub-c']) {
            expect(state.events).to.include('stop:' + hub + '-id')
            expect(state.events).to.include('start:' + hub + '-id')
        }
        expect(state.events.join(' ')).to.not.include('pre-hb157')
        for (const database of ['Hub_A', 'Hub_B', 'Hub_C']) expect(state.rebuilt).to.include(database + '.state_checkpoints')
        expect(state.rebuilt.join(' ')).to.not.include('Hub_Snapshot')
    })

    it('logs in with the resolved root password through MYSQL_PWD, never argv', async function () {
        const state = harness()
        expect(await drive(state)).to.equal(0)
        expect(state.logins.length).to.be.greaterThan(0)
        for (const login of state.logins) {
            expect(login.password).to.equal('root-pw')
            expect(login.argv).to.include('-e MYSQL_PWD rail-database-id')
            expect(login.argv).to.not.include('root-pw')
        }
    })

    it('leaves capability_snapshots alone unless asked', async function () {
        const state = harness()
        expect(await drive(state)).to.equal(0)
        expect(state.rebuilt.join(' ')).to.not.include('capability_snapshots')
    })

    it('rebuilds capability_snapshots on every hub and indexer mirror with --with-capabilities', async function () {
        const state = harness()
        expect(await drive(state, ['--with-capabilities'])).to.equal(0)
        for (const database of ['Hub_A', 'Hub_B', 'Hub_C', 'Doge_Indexer']) {
            expect(state.rebuilt).to.include(database + '.capability_snapshots')
        }
        expect(state.rebuilt).to.include('Doge_Indexer.state_checkpoints')
    })
})

describe('CLI reset hub-checkpoints: federation peers and --with-capabilities @regression', function () {
    it('refuses empty or invalid mirror scopes before any docker call', async function () {
        const stderr = sinon.stub(process.stderr, 'write')
        try {
            for (const args of [['--mirror-chains', ''], ['--mirror-chains='], ['--mirror-chains', 'bitcoin:nope']]) {
                const state = harness()
                expect(await drive(state, args)).to.equal(1)
                expect(state.dependencies.execFileAsync.called).to.equal(false)
                expect(state.events).to.deep.equal([])
            }
        } finally {
            stderr.restore()
        }
    })

    it('passes a valid mirror scope through the CLI', async function () {
        const state = harness()
        expect(await drive(state, ['--mirror-chains', 'bitcoin:mainnet'])).to.equal(0)
        expect(state.rebuilt).to.not.include('Doge_Indexer.state_checkpoints')
    })

    it('refuses --with-capabilities on any other reset before it resets anything', async function () {
        const resetModules = sinon.stub().resolves(true)
        const program = new Command()
        program.exitOverride()
        registerPreRecoveryCommands(program, { resetModules, hubCheckpointDependencies: harness().dependencies })
        const exit = sinon.stub(process, 'exit')
        const stderr = sinon.stub(process.stderr, 'write')
        try {
            await program.parseAsync(['node', 'xchain-node', 'reset', 'xchain-indexer', 'dogecoin', 'regtest', '--with-capabilities'])
        } finally {
            exit.restore()
            stderr.restore()
        }
        expect(exit.firstCall.args[0]).to.equal(1)
        expect(resetModules.called).to.equal(false)
    })

    it('refuses an empty --mirror-chains on any other reset', async function () {
        const resetModules = sinon.stub().resolves(true)
        const program = new Command().exitOverride()
        registerPreRecoveryCommands(program, { resetModules, hubCheckpointDependencies: harness().dependencies })
        const exit = sinon.stub(process, 'exit')
        const stderr = sinon.stub(process.stderr, 'write')
        try {
            await program.parseAsync([
                'node', 'xchain-node', 'reset', 'xchain-indexer', 'dogecoin', 'regtest', '--mirror-chains', ''
            ])
        } finally {
            exit.restore()
            stderr.restore()
        }
        expect(exit.firstCall.args[0]).to.equal(1)
        expect(resetModules.called).to.equal(false)
    })
})

describe('CLI reset hub-checkpoints: recovery failure safety', function () {
    it('stops and restarts restarting and paused targets but leaves created targets down', async function () {
        const state = harness(null, { states: {
            'rail-xchain-hub-b-id': 'restarting',
            'rail-dogecoin-regtest-xchain-indexer-id': 'paused',
            'rail-xchain-explorer-id': 'created'
        } })
        const log = sinon.stub(console, 'log')
        try {
            expect(await resetHubCheckpoints(true, state.dependencies)).to.equal(true)
        } finally {
            log.restore()
        }
        for (const id of ['rail-xchain-hub-b-id', 'rail-dogecoin-regtest-xchain-indexer-id']) {
            expect(state.events).to.include('stop:' + id)
            expect(state.events).to.include('start:' + id)
        }
        expect(state.events).to.not.include('stop:rail-xchain-explorer-id')
        expect(state.events).to.not.include('start:rail-xchain-explorer-id')
    })

    it('reports a hub rollback failure and refreshes status after an abort', async function () {
        const state = harness(null, {
            failStop: 'rail-xchain-hub-b-id', failStart: 'rail-xchain-hub-id'
        })
        const log = sinon.stub(console, 'log')
        try {
            expect(await resetHubCheckpoints(true, state.dependencies)).to.equal(false)
            const output = log.args.flat().join('\n')
            expect(output).to.include('rail-xchain-hub-b')
            expect(output).to.include('Restarted 0 of 1 already-stopped service(s)')
            expect(output).to.include('STILL DOWN, start by hand: rail-xchain-hub (start refused)')
        } finally {
            log.restore()
        }
        expect(state.rebuilt).to.deep.equal([])
        expect(state.statusChanged.calledOnce).to.equal(true)
    })
})

describe('CLI reset hub-checkpoints: recovery failure safety', function () {

    it('reports mirror rollback failures instead of discarding them', async function () {
        const state = harness(null, {
            failStop: 'rail-dogecoin-regtest-xchain-indexer-id',
            failStart: 'rail-xchain-hub-b-id'
        })
        const log = sinon.stub(console, 'log')
        try {
            expect(await resetHubCheckpoints(true, state.dependencies)).to.equal(false)
            const output = log.args.flat().join('\n')
            expect(output).to.include('rail-dogecoin-regtest-xchain-indexer')
            expect(output).to.include('STILL DOWN, start by hand: rail-xchain-hub-b (start refused)')
        } finally {
            log.restore()
        }
        expect(state.rebuilt).to.deep.equal([])
        expect(state.statusChanged.calledOnce).to.equal(true)
    })

    it('keeps restart failures visible when status refresh also fails', async function () {
        const state = harness(null, {
            failStart: 'rail-xchain-hub-b-id', statusError: 'status down'
        })
        let failure = null
        let output = ''
        const log = sinon.stub(console, 'log')
        try { await resetHubCheckpoints(true, state.dependencies) } catch (err) { failure = err }
        finally {
            output = log.args.flat().join('\n')
            log.restore()
        }
        expect(failure && failure.message).to.include('Services failed to restart: rail-xchain-hub-b')
        expect(output).to.include('STILL DOWN, start by hand: rail-xchain-hub-b (start refused)')
        expect(output).to.include('WARNING: could not refresh service status (status down)')
        expect(state.statusChanged.calledOnce).to.equal(true)
    })
})

describe('rebuild failure leaves the quorum down', function () {
    const targetIds = [
        'rail-xchain-hub-id', 'rail-xchain-hub-b-id', 'rail-xchain-hub-c-id',
        'rail-dogecoin-regtest-xchain-indexer-id', 'rail-xchain-explorer-id'
    ]

    it('leaves every service stopped when the second hub database rebuild fails', async function () {
        const state = harness(null, { failRebuild: 'Hub_B.state_checkpoints' })
        let failure = null
        let output = ''
        const log = sinon.stub(console, 'log')
        try { await resetHubCheckpoints(true, state.dependencies) } catch (err) { failure = err }
        finally {
            output = log.args.flat().join('\n')
            log.restore()
        }
        expect(failure && failure.message).to.include('ERROR 1030: simulated')
        expect(failure && failure.message).to.include('Hub_B.state_checkpoints')
        expect(failure && failure.message).to.include(
            'Already rebuilt: Hub_A.state_checkpoints, Hub_A.snapshot_checkpoints, Hub_A.anchor_published_checkpoints')
        expect(failure && failure.message).to.include('its state is unknown')
        expect(failure && failure.message).to.include('Not rebuilt: Hub_B.snapshot_checkpoints')
        expect(failure && failure.message).to.include('Hub_C.state_checkpoints')
        expect(failure && failure.message).to.include('Doge_Indexer.state_checkpoints')
        expect(failure.stoppedServices).to.have.members(targetIds.map(id => id.replace(/-id$/, '')))
        expect(output).to.include('Target services already down: (none)')
        expect(output).to.include('Start these by hand only after rerunning reset hub-checkpoints to completion')
        expect(state.events.filter(event => event.startsWith('start:'))).to.deep.equal([])
        expect(state.statusChanged.calledOnce).to.equal(true)
    })
})

describe('rebuild failure leaves the quorum down', function () {
    const targetIds = [
        'rail-xchain-hub-id', 'rail-xchain-hub-b-id', 'rail-xchain-hub-c-id',
        'rail-dogecoin-regtest-xchain-indexer-id', 'rail-xchain-explorer-id'
    ]

    it('names every target for manual start when all targets were already down', async function () {
        const states = Object.fromEntries(targetIds.map(id => [id, 'exited']))
        const state = harness(null, { states, failRebuild: 'Hub_A.state_checkpoints' })
        let failure = null
        let output = ''
        const log = sinon.stub(console, 'log')
        try { await resetHubCheckpoints(true, state.dependencies) } catch (err) { failure = err }
        finally {
            output = log.args.flat().join('\n')
            log.restore()
        }
        expect(failure.stoppedServices).to.deep.equal([])
        expect(failure.manualStart).to.have.members(targetIds.map(id => id.replace(/-id$/, '')))
        for (const id of targetIds) expect(output).to.include(id.replace(/-id$/, ''))
        expect(state.events.filter(event => event.startsWith('start:'))).to.deep.equal([])
        expect(state.statusChanged.calledOnce).to.equal(true)
    })

    it('starts every stopped hub before its mirrors after a successful rebuild', async function () {
        const state = harness()
        expect(await resetHubCheckpoints(true, state.dependencies)).to.equal(true)
        const starts = state.events.filter(event => event.startsWith('start:'))
        expect(starts).to.deep.equal(targetIds.map(id => 'start:' + id))
    })

    it('still restarts services stopped before a stop-phase failure', async function () {
        const state = harness(null, { failStop: 'rail-xchain-hub-b-id' })
        expect(await resetHubCheckpoints(true, state.dependencies)).to.equal(false)
        expect(state.events).to.include('start:rail-xchain-hub-id')
        expect(state.rebuilt).to.deep.equal([])
    })
})

describe('CLI reset hub-checkpoints: absent federation peer table @regression', function () {
    it('refuses before any stop when a federation peer table is absent', async function () {
        const probe = ({ script, database, table }) => database === 'Hub_B' && table === 'snapshot_checkpoints'
            ? { stdout: script.includes('mariadb-show')
                ? 'Database: Hub_B  Wildcard: snapshot_checkpoints\n| Tables |\n'
                : '0\n' }
            : undefined
        const state = harness(probe)

        let failure = null
        try { await drive(state) } catch (err) { failure = err }
        expect(failure && failure.message).to.equal(
            'reset hub-checkpoints: Hub_B.snapshot_checkpoints does not exist')
        expect(state.events).to.deep.equal([])
        expect(state.rebuilt).to.deep.equal([])
    })
})
