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
const proxyquire = require('proxyquire').noCallThru()
const {
    HUB, loadPrecheck, printed, quiet, restore, run, failure, loadStatusService, timedHub, pushRefusal
} = require('./helpers/support')

// The real preCheck, update loop, statusChanged and push; only docker and the hub are faked.
async function updateAll({ hubRow = 'ok', hubBuild = 'replaces' } = {}) {
    const hub = timedHub()
    let hubId = 'old-hub'
    const built = []
    const status = loadStatusService(hub.updateHub)
    const operations = proxyquire('../../../../src/operations/module_operations/update_modules', {})
    const db = {
        getModuleContainerStrict: async (module) => {
            if (module !== HUB) return module === 'xchain-sync' ? null : 'id-' + module
            if (hubRow === 'unreadable') throw new Error('db down')
            return hubId
        }
    }
    operations.configure({
        DB_MODULE_NAME: 'database', HUB_MODULE_NAME: HUB, NODE_MODULE_NAME: 'node', SEP: '-', SYNC_MODULE_NAME: 'xchain-sync', config: {}, db,
        assertHubNotBehind: async () => {}, assertRequiredMigrationsApplied: async () => {}, getModuleBranch: async () => 'develop',
        installModule: async (module) => {
            if (module === HUB && hubBuild === 'no-op') return false
            built.push(module)
            if (module === HUB) hubId = 'new-hub'
            // The hub build pushes twice, as buildAndUp and the install that follows it do.
            await status.statusChanged()
            if (module === HUB) await status.statusChanged()
            return 'id'
        },
        installTargetService: { recordInstallTarget() {}, resolveUpdateTarget: async () => ({}) },
        releaseManifestService: { isReleaseRef: () => false, resolveComponentRef: () => ({ ref: 'develop' }) },
        stateModule: {}, validatorService: { isInitialized: () => false }, versionService: {}, withInstallTarget: null
    })
    const { precheck } = loadPrecheck({ updateHub: hub.updateHub })
    await run(precheck)
    const list = { '': { '': ['xchain-explorer'] }, bitcoin: { mainnet: ['xchain-encoder', 'xchain-indexer'] } }
    const error = await failure(operations.updateModules(list, 'develop', { all: true }))
    return { hub, built, error }
}

describe('update all against a hub that keeps refusing @regression', function () {
    beforeEach(quiet)
    afterEach(restore)

    it('retries once in full after the replacement, then tries every later push once', async function () {
        const { hub, built, error } = await updateAll()
        expect(error).to.equal(null)
        expect(built).to.deep.equal([HUB, 'xchain-explorer', 'xchain-encoder', 'xchain-indexer'])
        // One try before, 60 after the replacement, then one for each of the four later pushes.
        expect([hub.attempts, hub.clock]).to.deep.equal([65, 177000])
    })

    for (const [name, setup] of [['its registry row is unreadable', { hubRow: 'unreadable' }], ['its rebuild changed nothing', { hubBuild: 'no-op' }]]) {
        it(`rebuilds no other service when the hub is skipped because ${name}`, async function () {
            const { built, error } = await updateAll(setup)
            expect(built).to.deep.equal([])
            expect(error.message).to.include('no further service is rebuilt')
            expect(await pushRefusal.reportUnacceptedSettings(async () => 'old-hub')).to.equal(true)
            expect(printed.join('\n')).to.include('was NOT replaced')
        })
    }

    it('is not lenient when the hub row cannot be read before the run', async function () {
        const { precheck } = loadPrecheck({ hubId: new Error('db down') })
        expect(await failure(run(precheck))).to.be.an('error').with.property('message', 'There was an error trying to update the hub module')
    })
})
