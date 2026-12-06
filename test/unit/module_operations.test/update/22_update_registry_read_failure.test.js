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

const { expect, makeStubs, loadOperations, registerLifecycleHooks } = require('../helpers/harness')

describe('moduleOperations update registry reads', function () {
    registerLifecycleHooks(() => {})

    it('records a registry failure under update all and continues other services', async function () {
        const stubs = makeStubs()
        stubs.db.getModuleContainerStrict.callsFake(async module => {
            if (module === 'xchain-decoder') throw new Error('pool acquire timeout')
            return 'container-id-123'
        })
        const ops = loadOperations(stubs)
        const outcome = await ops.updateModules(
            { bitcoin: { mainnet: ['xchain-decoder'] } }, 'v0.11.0', { all: true })

        expect(outcome.updated.map(row => row.module)).to.include.members(['xchain-hub', 'xchain-sync'])
        expect(outcome.failed).to.deep.equal([{
            module: 'xchain-decoder', coin: 'bitcoin', network: 'mainnet',
            reason: 'module registry unreadable (pool acquire timeout)'
        }])
        expect(outcome.skipped).to.not.deep.include({
            module: 'xchain-decoder', coin: 'bitcoin', network: 'mainnet', reason: 'not-installed'
        })
    })

    it('does not recreate a node when its registry lookup fails under update all', async function () {
        const previous = process.env.XCHAIN_NODE_DATA_DIR
        process.env.XCHAIN_NODE_DATA_DIR = '/tmp/xchain-node-data-for-test'
        const stubs = makeStubs()
        stubs.db.getModuleContainerStrict.callsFake(async module => {
            if (module === 'node') throw new Error('registry offline')
            return 'container-id-123'
        })
        try {
            const outcome = await loadOperations(stubs).updateModules(
                { bitcoin: { mainnet: ['node'] } }, 'v0.11.0', { all: true })
            expect(outcome.failed.map(row => row.module)).to.include('node')
            expect(stubs.installModule.neverCalledWith('node')).to.equal(true)
        } finally {
            if (previous === undefined) delete process.env.XCHAIN_NODE_DATA_DIR
            else process.env.XCHAIN_NODE_DATA_DIR = previous
        }
    })

    it('rejects a targeted update when the registry cannot be read', async function () {
        const stubs = makeStubs()
        stubs.db.getModuleContainerStrict.rejects(new Error('connection dropped'))
        let thrown = null
        try {
            await loadOperations(stubs).updateModules(
                { bitcoin: { mainnet: ['xchain-indexer'] } }, 'v0.11.0')
        } catch (err) { thrown = err }

        expect(thrown).to.be.an('error')
        expect(thrown.message).to.include('module registry unreadable (connection dropped)')
        expect(stubs.installModule.called).to.equal(false)
    })
})
