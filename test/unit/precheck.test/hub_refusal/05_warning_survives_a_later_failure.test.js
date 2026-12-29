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
const { assertDeployHasHubSource, stopFollowersOfLocalHub } = require('../../../../src/services/mainnet_hub_source')
const {
    HUB, NOT_LEADER, pushError, printed, failure, commandRun, commandHooks, pushRefusal
} = require('./helpers/support')

const rebuild = (module, run = async () => 'id') =>
    pushRefusal.rebuildService({ module, coin: module === HUB ? '' : 'bitcoin', network: 'mainnet' }, async () => 'new-hub', run)

// The real stop that comes before a plain mainnet hub is brought up, during the hub's own rebuild.
const local = JSON.stringify(['HUB_API_URL=http://xchain-node-xchain-hub:10000'])
const stopFollowers = (running = 'true', outcome = { stopped: true }) => stopFollowersOfLocalHub({
    db: { getAllModuleContainers: async () => [{ module: 'xchain-indexer', coin: 'bitcoin', network: 'mainnet', container_id: 'old-indexer' }] },
    stopIndexer: async () => outcome, execFileAsync: async (cmd, args) => ({ stdout: args.join(' ').includes('Running') ? running : local })
})
const closingLine = async (run) => {
    await commandRun({ updateModules: run }).parseAsync(['update', 'all'], { from: 'user' })
    return printed.find(line => line.includes('has not accepted'))
}

function changedServiceTests({ exitCode }) {
    for (const verb of ['update', 'recreate']) {
        it(`${verb} names the services changed before the throw`, async function () {
            const run = async () => {
                await rebuild(HUB)
                await rebuild('xchain-encoder', async () => { throw new Error('build failed') })
            }
            await commandRun({ updateModules: run, recreateModules: run }).parseAsync([verb, 'all'], { from: 'user' })
            expect(printed.join('\n')).to.include('Changed by this run: xchain-hub. Failed, and may be changed part way: xchain-encoder (bitcoin mainnet). ')
            expect(exitCode()).to.equal(1)
        })
    }

    for (const verb of ['update', 'recreate']) {
        it(`${verb} names a refused mainnet indexer as left alone, not as changed`, async function () {
            const local = { HUB_API_URL: 'http://xchain-node-xchain-hub:10000' }
            const inspect = async (cmd, args) => ({ stdout: args.join(' ').includes('Running') ? 'true' : JSON.stringify(['HUB_API_URL=' + local.HUB_API_URL]) })
            const run = async () => {
                await rebuild(HUB)
                await rebuild('xchain-indexer', () => assertDeployHasHubSource(
                    { module: 'xchain-indexer', coin: 'bitcoin', network: 'mainnet' }, local, ['old-indexer'], { execFileAsync: inspect }))
            }
            await commandRun({ updateModules: run, recreateModules: run }).parseAsync([verb, 'all'], { from: 'user' })
            expect(printed.join('\n')).to.include('REFUSING to run').and.include('Changed by this run: xchain-hub. Left as it was: xchain-indexer (bitcoin mainnet). ')
            expect(exitCode()).to.equal(1)
        })
    }
}

function stoppedIndexerTests({ exitCode }) {
    it('names an indexer the run stopped, also when it is refused afterwards', async function () {
        const said = await closingLine(async () => {
            await rebuild(HUB, stopFollowers)
            await rebuild('xchain-indexer', async () => { throw Object.assign(new Error('REFUSING to run'), { code: 'MAINNET_HUB_SOURCE_MISSING' }) })
        })
        expect(said).to.include('Changed by this run: xchain-hub. Stopped by this run and not started again: xchain-indexer (bitcoin mainnet). ')
        expect(said).to.not.include('Left as it was')
    })

    it('names an indexer that was stopped before the settings were first sent', async function () {
        pushRefusal.expectHubReplacement(null)
        await stopFollowers()
        pushRefusal.expectHubReplacement('old-hub')
        pushRefusal.tolerateHubRefusal(pushError(NOT_LEADER))
        expect(await closingLine(async () => { await rebuild(HUB) })).to.include('not started again: xchain-indexer (bitcoin mainnet). ')
    })

    it('refuses before the hub is touched when docker could not stop the indexer', async function () {
        const said = await closingLine(async () => { await rebuild(HUB, () => stopFollowers('true', { stopped: false })) })
        const refusal = printed.find(line => line.includes('REFUSING to run'))
        expect(refusal).to.include('docker could not stop xchain-indexer (bitcoin mainnet)').and.include('The hub was left as it was')
        expect(refusal).to.include('`xchain-node stop xchain-indexer bitcoin mainnet`, then run the same command again')
        expect(said).to.include('Left as it was: xchain-hub. ').and.not.include('Stopped by this run')
        expect(exitCode()).to.equal(1)
    })
}

function indexerStateTests() {
    it('does not list an indexer as stopped that was not running', async function () {
        const said = await closingLine(async () => { await rebuild(HUB, () => stopFollowers('false')) })
        expect(said).to.include('Changed by this run: xchain-hub. ').and.not.include('xchain-indexer')
        expect(printed.join('\n')).to.not.include('Stopped the indexer')
    })

    it('says that a half changed indexer had been stopped by the run', async function () {
        const said = await closingLine(async () => {
            await rebuild(HUB, stopFollowers)
            await rebuild('xchain-indexer', async () => { throw new Error('build failed') })
        })
        expect(said).to.include('Failed, and may be changed part way: xchain-indexer (bitcoin mainnet), stopped by this run before that. ')
    })

    it('names a stopped indexer as changed once the run has rebuilt it', async function () {
        const said = await closingLine(async () => { await rebuild(HUB, stopFollowers); await rebuild('xchain-indexer') })
        expect(said).to.include('Changed by this run: xchain-hub, xchain-indexer (bitcoin mainnet). ').and.not.include('Stopped by')
    })
}

function recreateTests({ exitCode }) {
    it('recreate still warns when nothing was recreated', async function () {
        await commandRun({ recreateModules: async () => ({ recreated: [], skipped: [] }) }).parseAsync(['recreate', HUB], { from: 'user' })
        expect(printed.join('\n')).to.include('nothing was recreated').and.include('has not accepted')
        expect(exitCode()).to.equal(1)
    })

    it('recreate still warns when the status listing throws', async function () {
        const program = commandRun({
            recreateModules: async () => ({ recreated: [{ module: HUB, coin: '', network: '' }], skipped: [] }),
            getStatus: async () => { throw new Error('docker gone') }
        })
        expect((await failure(program.parseAsync(['recreate', HUB], { from: 'user' }))).message).to.equal('docker gone')
        expect(printed.join('\n')).to.include('has not accepted')
    })
}

describe('update and recreate: the warning survives a later failure @regression', function () {
    const hooks = commandHooks(() => {
        pushRefusal.expectHubReplacement('old-hub')
        pushRefusal.tolerateHubRefusal(pushError(NOT_LEADER))
    })
    changedServiceTests(hooks)
    stoppedIndexerTests(hooks)
    indexerStateTests()
    recreateTests(hooks)
})
