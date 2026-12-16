'use strict'

/* eslint-disable no-underscore-dangle */

// Copyright © 2025–2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

const { expect, makeStubs, loadDatabaseService } = require('./helpers/harness')

const extCfg = { host: '127.0.0.1', port: 3306, root_user: 'root', root_password: 'test-pass' }

describe('executeNativeMariaDbCommand result formatting', function () {
    it('returns empty string for DDL (non-array result)', async function () {
        const stubs = makeStubs()
        stubs.mariadb._fakeConn.query.resolves({ affectedRows: 1 })
        const result = await loadDatabaseService(stubs).executeNativeMariaDbCommand(extCfg, 'CREATE DATABASE foo')
        expect(result).to.equal('')
    })

    it('returns empty string for SELECT without batch mode', async function () {
        const stubs = makeStubs()
        stubs.mariadb._fakeConn.query.resolves([{ col: 'val' }])
        const result = await loadDatabaseService(stubs).executeNativeMariaDbCommand(extCfg, 'SELECT 1')
        expect(result).to.equal('')
    })

    it('returns tab-delimited rows in batch mode (-B -N)', async function () {
        const stubs = makeStubs()
        stubs.mariadb._fakeConn.query.resolves([['3'], ['5']])
        const result = await loadDatabaseService(stubs).executeNativeMariaDbCommand(extCfg, 'SELECT id FROM tbl', '-B -N')
        expect(result).to.equal('3\n5')
    })

    it('returns tab-joined columns in batch mode for multi-column rows', async function () {
        const stubs = makeStubs()
        stubs.mariadb._fakeConn.query.resolves([['a', 'b', 'c']])
        const result = await loadDatabaseService(stubs).executeNativeMariaDbCommand(extCfg, 'SELECT a,b,c FROM tbl', '-B -N')
        expect(result).to.equal('a\tb\tc')
    })

    it('returns empty string for empty batch result', async function () {
        const stubs = makeStubs()
        stubs.mariadb._fakeConn.query.resolves([])
        const result = await loadDatabaseService(stubs).executeNativeMariaDbCommand(extCfg, 'SELECT id FROM tbl', '-B -N')
        expect(result).to.equal('')
    })
})

describe('executeNativeMariaDbCommand connection handling', function () {
    it('recognizes --batch flag', async function () {
        const stubs = makeStubs()
        stubs.mariadb._fakeConn.query.resolves([['1']])
        const result = await loadDatabaseService(stubs).executeNativeMariaDbCommand(
            extCfg, 'SELECT 1', '--batch --skip-column-names')
        expect(result).to.equal('1')
    })

    it('runs a guarded statement sequence on one database connection', async function () {
        const stubs = makeStubs()
        stubs.mariadb._fakeConn.query.resolves({ affectedRows: 0 })
        const ds = loadDatabaseService(stubs)
        const cfg = { ...extCfg, database: 'Rail_Hub' }
        const statements = ['SET FOREIGN_KEY_CHECKS = 0', 'DROP TABLE `Rail_Hub`.`state_checkpoints`',
            'CREATE TABLE `state_checkpoints` (`id` BIGINT)', 'SET FOREIGN_KEY_CHECKS = 1']
        expect(await ds.executeNativeMariaDbCommand(cfg, statements)).to.deep.equal(['', '', '', ''])
        expect(stubs.mariadb._fakeConn.query.args.map(args => args[0])).to.deep.equal(statements)
        expect(stubs.mariadb.createConnection.lastCall.args[0].database).to.equal('Rail_Hub')
        expect(stubs.mariadb.createConnection.calledOnce).to.equal(true)
    })

    it('closes connection even when query throws', async function () {
        const stubs = makeStubs()
        stubs.mariadb._fakeConn.query.rejects(new Error('query error'))
        const ds = loadDatabaseService(stubs)
        try {
            await ds.executeNativeMariaDbCommand(extCfg, 'SELECT 1')
            expect.fail('should have thrown')
        } catch (err) {
            expect(err.message).to.equal('query error')
        }
        expect(stubs.mariadb._fakeConn.end.calledOnce).to.be.true
    })
})

describe('executeNativeMariaDbCommand clustered batch flags', function () {
    it('recognizes the clustered short flag -BN as batch mode', async function () {
        const stubs = makeStubs()
        stubs.mariadb._fakeConn.query.resolves([['3'], ['5']])
        const result = await loadDatabaseService(stubs).executeNativeMariaDbCommand(extCfg, 'SELECT id FROM tbl', '-BN')
        expect(result).to.equal('3\n5')
    })

    it('recognizes the clustered short flag in either order (-NB)', async function () {
        const stubs = makeStubs()
        stubs.mariadb._fakeConn.query.resolves([['7']])
        const result = await loadDatabaseService(stubs).executeNativeMariaDbCommand(extCfg, 'SELECT id FROM tbl', '-NB')
        expect(result).to.equal('7')
    })

    it('asks the driver for array rows when a clustered flag grants batch mode', async function () {
        const stubs = makeStubs()
        stubs.mariadb._fakeConn.query.resolves([['1']])
        await loadDatabaseService(stubs).executeNativeMariaDbCommand(extCfg, 'SELECT 1', '-BN')
        expect(stubs.mariadb.createConnection.lastCall.args[0].rowsAsArray).to.equal(true)
    })

    it('still returns empty for an option string carrying no batch flag', async function () {
        const stubs = makeStubs()
        stubs.mariadb._fakeConn.query.resolves([['1']])
        const result = await loadDatabaseService(stubs).executeNativeMariaDbCommand(extCfg, 'SELECT 1', '-N')
        expect(result).to.equal('')
    })
})
