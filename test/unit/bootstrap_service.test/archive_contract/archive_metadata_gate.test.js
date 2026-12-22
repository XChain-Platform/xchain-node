'use strict'

// Copyright © 2025–2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

const { expect, XChainService, COIN, NETWORK, makeStubs, loadBootstrapService } = require('../helpers/support')

const TARGET = { module: XChainService.XCHAIN_DECODER, coin: COIN, network: NETWORK }

function loadGate(body, members = ['dump.sql.gz', 'dump.sha256', 'meta/bootstrap.json']) {
    const stubs = makeStubs()
    stubs.archiveMeta.readBootstrapArchiveMeta.resolves(null)
    stubs.execFile.callsFake((command, args) => {
        if (command === 'tar' && args[0] === 'tzf') return Promise.resolve({ stdout: members.join('\n') + '\n' })
        if (command === 'tar' && args[0] === 'xzOf') return Promise.resolve({ stdout: body })
        return Promise.resolve({ stdout: '' })
    })
    return loadBootstrapService(stubs)
}

describe('BootstrapService authenticated archive metadata gate', function () {
    it('refuses a present bootstrap.json that is not readable format-1 metadata', async function () {
        const bodies = ['not json', JSON.stringify({ format: 2, ...TARGET }), 'null']
        for (const body of bodies) {
            const service = loadGate(body)
            const err = await service.assertArchiveIdentity('/verified/archive.tgz', TARGET)
                .then(() => null, reason => reason)
            expect(err && err.name).to.equal('BootstrapIntegrityError')
            expect(err.message).to.include('bootstrap.json')
            expect(err.message).to.include('nothing was stopped or wiped')
        }
    })

    it('keeps a truly absent legacy member unchecked', async function () {
        const service = loadGate(null, ['dump.sql.gz', 'dump.sha256'])
        const identity = await service.assertArchiveIdentity('/verified/archive.tgz', TARGET)
        expect(identity.meta).to.equal(null)
        expect(identity.members).to.deep.equal(['dump.sql.gz', 'dump.sha256'])
    })

    it('returns parsed metadata found after the leading archive member', async function () {
        const meta = { format: 1, ...TARGET, height: 500, created: '2026-12-21T00:00:00Z' }
        const identity = await loadGate(JSON.stringify(meta)).assertArchiveIdentity('/verified/archive.tgz', TARGET)
        expect(identity.meta).to.deep.include({ module: TARGET.module, height: 500 })
        expect(identity.members).to.include('meta/bootstrap.json')
    })
})
