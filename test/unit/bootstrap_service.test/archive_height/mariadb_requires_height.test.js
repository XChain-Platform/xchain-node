'use strict'

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const fs = require('fs')
const path = require('path')
const {
    sinon,
    expect,
    PassThrough,
    XChainService,
    COIN,
    NETWORK,
    FAKE_DB_CONTAINER,
    mariaBlocksDump,
    makeSpawnProc,
    drainPassThrough,
    makeStubs,
    loadBootstrapService
} = require('../helpers/support')

function realDump(name) {
    return fs.readFileSync(path.join(__dirname, '../../../fixtures/mariadb_dump', name), 'utf8')
}

async function attemptBootstrap(dumpText, { skipHealthGate = false } = {}) {
    const stubs = makeStubs()
    stubs.databaseService.getDatabaseContainerId.resolves(FAKE_DB_CONTAINER)
    stubs.databaseService.askMariadbRootPassword.resolves('rootpass')
    stubs.healthGate.gateSkipped.returns(skipHealthGate)
    stubs.execFile = sinon.stub().resolves({ stdout: '52428800\n' })
    const dumpProc = makeSpawnProc()
    stubs.spawn = sinon.stub().returns(dumpProc)
    stubs.fs.promises.stat.resolves({ size: 512 * 1024 })
    stubs.fs.promises.writeFile.resolves()
    stubs.fs.createReadStream.callsFake(() => {
        const stream = new PassThrough()
        setImmediate(() => {
            stream.emit('data', Buffer.from('sql dump content'))
            stream.emit('end')
        })
        return stream
    })
    const writeStream = new PassThrough()
    drainPassThrough(writeStream)
    stubs.fs.createWriteStream.returns(writeStream)

    const service = loadBootstrapService(stubs)
    const pending = service.makeBootstrap(COIN, NETWORK, XChainService.XCHAIN_DECODER)
    setImmediate(() => {
        dumpProc.stdout.end(Buffer.from(dumpText))
        writeStream.emit('finish')
        dumpProc.emit('close', 0)
    })
    let error = null
    try { await pending } catch (err) { error = err }
    return { error, stubs }
}

function assertRefusedBeforePackaging({ error, stubs }) {
    expect(error).to.be.instanceOf(Error)
    expect(error.message).to.match(/tip height/i)
    expect(stubs.archiveMeta.writeBootstrapMeta.called).to.equal(false)
    expect(stubs.execFile.getCalls().some(call =>
        call.args[0] === 'tar' && (call.args[1] || [])[0] === 'czf')).to.equal(false)
    expect(stubs.fs.rmSync.getCalls().some(call =>
        String(call.args[0]).includes('bootstrap-work'))).to.equal(true)
}

describe('BootstrapService MariaDB archive height', function () {
    let savedRequireSigned

    beforeEach(function () {
        savedRequireSigned = process.env.XCHAIN_NODE_REQUIRE_SIGNED_BOOTSTRAP
        process.env.XCHAIN_NODE_REQUIRE_SIGNED_BOOTSTRAP = '0'
    })

    afterEach(function () {
        if (savedRequireSigned === undefined) delete process.env.XCHAIN_NODE_REQUIRE_SIGNED_BOOTSTRAP
        else process.env.XCHAIN_NODE_REQUIRE_SIGNED_BOOTSTRAP = savedRequireSigned
    })

    it('refuses to package an archive when the blocks table is empty', async function () {
        assertRefusedBeforePackaging(await attemptBootstrap(mariaBlocksDump([])))
    })

    it('refuses to package an archive when the dumped blocks rows are unreadable', async function () {
        assertRefusedBeforePackaging(await attemptBootstrap(mariaBlocksDump([0]).replace('(0,', '(invalid,')))
    })

    it('still refuses an unreadable height when the source health gate is skipped', async function () {
        assertRefusedBeforePackaging(await attemptBootstrap(
            mariaBlocksDump([0]).replace('(0,', '(invalid,'),
            { skipHealthGate: true }))
    })

    it('accepts height zero as an established archive tip', async function () {
        const { error, stubs } = await attemptBootstrap(mariaBlocksDump([0]))
        expect(error).to.equal(null)
        expect(stubs.archiveMeta.writeBootstrapMeta.calledOnce).to.equal(true)
        expect(stubs.archiveMeta.writeBootstrapMeta.firstCall.args[1].height).to.equal(0)
    })

    it('publishes the height of real 11.8 and 10.11 mariadb-dump output', async function () {
        const indexer = await attemptBootstrap(realDump('indexer_blocks_11.8.sql'))
        expect(indexer.error).to.equal(null)
        expect(indexer.stubs.archiveMeta.writeBootstrapMeta.firstCall.args[1].height).to.equal(90005)
        // Drop the probe's two-column sync_state so only the blocks section is under test.
        const decoder = realDump('decoder_blocks_10.11.sql')
        const withoutSyncState = decoder.slice(0, decoder.indexOf('--\n-- Table structure for table `sync_state`'))
        const legacy = await attemptBootstrap(withoutSyncState)
        expect(legacy.error).to.equal(null)
        expect(legacy.stubs.archiveMeta.writeBootstrapMeta.firstCall.args[1].height).to.equal(120000)
    })

    it('uses the dumped snapshot height and never performs a later live height query', async function () {
        const { error, stubs } = await attemptBootstrap(mariaBlocksDump([104, 105, 12]))
        expect(error).to.equal(null)
        expect(stubs.archiveMeta.writeBootstrapMeta.firstCall.args[1].height).to.equal(105)
        expect(stubs.execFile.getCalls().some(call =>
            (call.args[1] || []).some(arg => /MAX\(block_index\)/.test(String(arg))))).to.equal(false)
    })
})
