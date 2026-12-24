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

const { sinon, expect, VALID_CONTAINER_ID, makeStubs, loadDatabaseService } = require('../helpers/harness')
const os = require('os')
const { resolveBufferPoolSize, defaultBufferPoolSize } = require('../../../../src/services/database_service/buffer_pool_size')

// The mysqld args buildDatabaseModule hands `docker run` for a given env value
// (undefined leaves the variable unset).
async function runArgsWithPoolEnv(value) {
    const saved = process.env.XCHAIN_NODE_DB_BUFFER_POOL_SIZE
    if (value === undefined) delete process.env.XCHAIN_NODE_DB_BUFFER_POOL_SIZE
    else process.env.XCHAIN_NODE_DB_BUFFER_POOL_SIZE = value
    try {
        const stubs = makeStubs()
        stubs.execFileAsync.onFirstCall().rejects(new Error('No such container'))
        stubs.execFileAsync.resolves({ stdout: VALID_CONTAINER_ID + '\n' })
        await loadDatabaseService(stubs).buildDatabaseModule('bitcoin', 'mainnet')
        const call = stubs.execFileAsync.getCalls().find(c =>
            c.args[0] === 'docker' && Array.isArray(c.args[1]) && c.args[1][0] === 'run')
        expect(call, 'docker run call not found').to.exist
        return call.args[1]
    } finally {
        if (saved === undefined) delete process.env.XCHAIN_NODE_DB_BUFFER_POOL_SIZE
        else process.env.XCHAIN_NODE_DB_BUFFER_POOL_SIZE = saved
    }
}

describe('resolveBufferPoolSize()', function () {
    const GIB = 1024 ** 3

    it('defaults to a quarter of RAM, at least 1G and at most 16G', function () {
        const cases = [[0.5, '1G'], [4, '1G'], [8, '2G'], [15.9, '3G'], [32, '8G'], [64, '16G'], [256, '16G'], [NaN, '1G'], [undefined, '1G']]
        for (const [gib, want] of cases) {
            const total = gib === undefined ? undefined : gib * GIB
            expect(defaultBufferPoolSize(total === undefined ? NaN : total), String(gib)).to.equal(want)
        }
    })

    it('uses that default when the variable is unset or blank, without a warning', function () {
        const warn = sinon.spy()
        for (const raw of [undefined, null, '', '   ']) expect(resolveBufferPoolSize(raw, warn, 32 * GIB)).to.equal('8G')
        expect(warn.called).to.be.false
    })

    it('accepts a byte count with an optional K, M or G suffix', function () {
        const warn = sinon.spy()
        for (const raw of ['134217728', '512K', '512M', '16G', ' 2G ']) {
            expect(resolveBufferPoolSize(raw, warn)).to.equal(raw.trim())
        }
        expect(warn.called).to.be.false
    })

    it('falls back to the default with a warning naming the bad value', function () {
        for (const raw of ['16GB', '1.5G', 'big', '-1G', '16g', '1G;--evil', 'G']) {
            const warn = sinon.spy()
            expect(resolveBufferPoolSize(raw, warn, 8 * GIB), raw).to.equal('2G')
            expect(warn.calledOnce, raw).to.be.true
            expect(warn.firstCall.args[0]).to.include(raw.trim())
        }
    })
})

describe('DatabaseService buffer pool argument', function () {
    it('passes the RAM-derived --innodb-buffer-pool-size after the image when the variable is unset', async function () {
        const runArgs = await runArgsWithPoolEnv(undefined)
        const want = '--innodb-buffer-pool-size=' + defaultBufferPoolSize(os.totalmem())
        expect(runArgs.indexOf(want)).to.be.greaterThan(runArgs.indexOf('xchain-node-database'))
        expect(runArgs.filter(a => String(a).startsWith('--innodb-buffer-pool-size'))).to.have.lengthOf(1)
    })

    it('passes the operator value when it is valid', async function () {
        const runArgs = await runArgsWithPoolEnv('512M')
        expect(runArgs).to.include('--innodb-buffer-pool-size=512M')
        expect(runArgs.filter(a => String(a).startsWith('--innodb-buffer-pool-size'))).to.have.lengthOf(1)
    })

    it('passes the default when the value is malformed', async function () {
        const runArgs = await runArgsWithPoolEnv('lots')
        expect(runArgs).to.include('--innodb-buffer-pool-size=' + defaultBufferPoolSize(os.totalmem()))
        expect(runArgs.some(a => String(a).includes('lots'))).to.be.false
    })

    it('does not add the flush-log setting', async function () {
        const runArgs = await runArgsWithPoolEnv(undefined)
        expect(runArgs.some(a => String(a).startsWith('--innodb-flush-log-at-trx-commit'))).to.be.false
    })
})
