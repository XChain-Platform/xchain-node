'use strict'

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const {
    sinon,
    expect,
    PassThrough,
    XChainService,
    COIN,
    NETWORK,
    makeSpawnProc,
    makeStubs,
    stubVerifiedInner,
    loadBootstrapService
} = require('../helpers/support')

let savedRequireSigned

function saveRequireSignedBootstrapSetting() {
    savedRequireSigned = process.env.XCHAIN_NODE_REQUIRE_SIGNED_BOOTSTRAP
    process.env.XCHAIN_NODE_REQUIRE_SIGNED_BOOTSTRAP = '0'
}

function restoreRequireSignedBootstrapSetting() {
    if (savedRequireSigned === undefined) delete process.env.XCHAIN_NODE_REQUIRE_SIGNED_BOOTSTRAP
    else process.env.XCHAIN_NODE_REQUIRE_SIGNED_BOOTSTRAP = savedRequireSigned
}

describe('BootstrapService MariaDB restore destination errors', function () {
    beforeEach(saveRequireSignedBootstrapSetting)
    afterEach(restoreRequireSignedBootstrapSetting)

    it('installs the stdin error handler before the initial pipe write', async function () {
        const stubs = makeStubs()
        const archivePath = '/data/bitcoin/mainnet/xchain-decoder/bootstrap/dump.sql.gz'
        stubVerifiedInner(stubs, {
            archivePath, innerName: 'dump.sql.gz', checksumName: 'dump.sha256', initiallyPresent: true
        })
        stubs.db.getModuleContainer.resolves('svc-container-id')
        stubs.fs.promises.stat.resolves({ size: 512 })

        const mysqlProc = makeSpawnProc()
        const gunzip = new PassThrough()
        const pipe = gunzip.pipe.bind(gunzip)
        let listenerReady = false
        gunzip.pipe = destination => {
            listenerReady = destination.listenerCount('error') > 0
            destination.emit('error', Object.assign(new Error('broken pipe'), { code: 'EPIPE' }))
            return pipe(destination)
        }
        stubs.zlib.createGunzip.returns(gunzip)
        stubs.spawn = sinon.stub().returns(mysqlProc)

        const error = await loadBootstrapService(stubs).restoreBootstrap(
            COIN, NETWORK, XChainService.XCHAIN_DECODER, 'dump.sql.gz'
        ).then(() => null, reason => reason)

        expect(listenerReady).to.equal(true)
        expect(error.code).to.equal('EPIPE')
        expect(error.postWipe).to.equal(true)
        expect(stubs.dockerService.startContainer.called).to.equal(false)
    })
})
