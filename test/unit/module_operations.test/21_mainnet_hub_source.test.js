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
const { makeStubs, loadOperations, registerLifecycleHooks } = require('./helpers/harness')

const LOCAL = 'HUB_API_URL=http://xchain-node-xchain-hub:10000'
const INDEXER = { bitcoin: { mainnet: ['xchain-indexer'] } }

// An installed indexer whose container was created with `line` in its env.
function installed(line) {
    const stubs = makeStubs()
    stubs.containerEnv = [line]
    stubs.execFile.callsFake((cmd, args, ...rest) => rest[rest.length - 1](null, '', ''))
    return { stubs, ops: loadOperations(stubs) }
}

describe('moduleOperations on a mainnet indexer that follows the hub of its own node', function () {
    registerLifecycleHooks(() => {})

    for (const verb of ['startModules', 'restartModules']) {
        it(verb + '() refuses and leaves the container as it is', async function () {
            const { stubs, ops } = installed(LOCAL)
            const err = await ops[verb](INDEXER).then(() => null, e => e)
            expect(err && err.message).to.include('HUB_SEED_URLS')
            expect(stubs.startContainer.called).to.equal(false)
            expect(stubs.stopContainer.called).to.equal(false)
        })

        it(verb + '() still runs one that names a source', async function () {
            const { stubs, ops } = installed('HUB_SEED_URLS=default')
            await ops[verb](INDEXER)
            expect(stubs.startContainer.called).to.equal(true)
        })
    }

    it('resetModules() does not start it again and says why', async function () {
        const { stubs, ops } = installed(LOCAL)
        const said = []
        const { error, warn, log } = console
        for (const name of ['error', 'warn', 'log']) console[name] = (...a) => said.push(a.join(' '))
        let err = null
        try { await ops.resetModules('xchain-indexer', 'bitcoin', 'mainnet', true).catch(e => { err = e }) } finally { Object.assign(console, { error, warn, log }) }
        expect(stubs.startContainer.called).to.equal(false)
        expect(said.join('\n') + (err && err.message)).to.include('HUB_SEED_URLS')
        expect(err.message).to.not.include('docker start')
    })
})
