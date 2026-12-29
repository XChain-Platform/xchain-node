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
const {
    HUB, NOT_LEADER, pushError, printed, commandRun, commandHooks, pushRefusal
} = require('./helpers/support')

const changed = [{ module: HUB, coin: '', network: '' }, { module: 'xchain-encoder', coin: 'bitcoin', network: 'mainnet' }]
// A command body that rebuilds what changed, then returns or throws.
const rebuilding = (result, error) => async () => {
    for (const service of changed) await pushRefusal.rebuildService(service, async () => 'new-hub', async () => 'id')
    if (error) throw error
    return result
}
const refuse = () => { pushRefusal.expectHubReplacement('old-hub'); pushRefusal.tolerateHubRefusal(pushError(NOT_LEADER)) }

function changedServiceTests({ exitCode }) {
    for (const [verb, deps] of [
        ['update', { updateModules: rebuilding({ updated: changed, skipped: [], failed: [] }) }],
        ['recreate', { recreateModules: rebuilding({ recreated: changed, skipped: [] }) }]
    ]) {
        it(`${verb} exits 1 and names what changed and the next step`, async function () {
            refuse()
            await commandRun(deps).parseAsync([verb, HUB], { from: 'user' })
            expect(exitCode()).to.equal(1)
            const said = printed.join('\n')
            expect(said.slice(said.indexOf('has not accepted'))).to.not.include('another hub leads')
            expect(said).to.include('has not accepted')
            expect(said).to.include('The hub container was replaced.')
            expect(said).to.include('xchain-hub, xchain-encoder (bitcoin mainnet)')
            expect(said).to.include('xchain-node update xchain-hub')
        })

        it(`${verb} exits 0 once nothing is left refused`, async function () {
            await commandRun(deps).parseAsync([verb, HUB], { from: 'user' })
            expect(exitCode()).to.equal(0)
        })
    }
}

function unconfirmedHubTests({ db, exitCode }) {
    for (const [name, lookup] of [['throws', async () => { throw new Error('database gone') }], ['names no hub', async () => null]]) {
        it(`says that the replacement is not confirmed when the registry ${name}`, async function () {
            db.getModuleContainer = lookup
            refuse()
            await commandRun({ updateModules: async () => ({ updated: changed, skipped: [], failed: [] }) })
                .parseAsync(['update', 'all'], { from: 'user' })
            expect(printed.join('\n')).to.include('This run could not confirm that the hub container was replaced. ').and.not.include('NOT replaced')
            expect(exitCode()).to.equal(1)
        })
    }

    it('says so when the hub was not replaced after all', async function () {
        db.getModuleContainer = async () => 'old-hub'
        refuse()
        await commandRun({ updateModules: async () => ({ updated: changed.slice(1), skipped: [], failed: [] }) })
            .parseAsync(['update', 'all'], { from: 'user' })
        expect(printed.join('\n')).to.include('was NOT replaced')
        expect(exitCode()).to.equal(1)
    })

    for (const verb of ['update', 'recreate']) {
        it(`${verb} still fails with a mainnet indexer refusal, and also reports the hub`, async function () {
            refuse()
            const fail = async () => { throw new Error('REFUSING to run: no complete source of hub records') }
            await commandRun({ updateModules: fail, recreateModules: fail }).parseAsync([verb, 'all'], { from: 'user' })
            expect(exitCode()).to.equal(1)
            expect(printed.join('\n')).to.include('REFUSING to run').and.include('has not accepted')
        })
    }
}

describe('update and recreate: the exit status with settings still refused @regression', function () {
    const hooks = commandHooks()
    changedServiceTests(hooks)
    unconfirmedHubTests(hooks)
})
