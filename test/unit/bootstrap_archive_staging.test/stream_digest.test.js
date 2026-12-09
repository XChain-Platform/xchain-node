'use strict'

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { expect } = require('chai')
const { computeSha256, openVerifiedInnerArchive } = require('../../../src/services/bootstrap_service/archive_signing')

const SOURCE = path.join(__dirname, '../../../src/services/bootstrap_service/archive_signing.js')

describe('archive digest streaming', () => {
    let dir
    beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xchain-digest-')) })
    afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

    it('hashes through a pipe rather than a data listener that handles every chunk', () => {
        const src = fs.readFileSync(SOURCE, 'utf8')
        const body = src.slice(src.indexOf('async function computeStreamSha256'))
        const fn = body.slice(0, body.indexOf('\n}\n'))
        expect(fn).to.not.match(/\.on\(\s*['"]data['"]/)
        expect(fn).to.match(/\.pipe\(/)
    })

    it('matches a reference sha256 across several read chunks', async () => {
        const file = path.join(dir, 'blob.bin')
        const bytes = crypto.randomBytes(300 * 1024)
        fs.writeFileSync(file, bytes)
        expect(await computeSha256(file)).to.equal(crypto.createHash('sha256').update(bytes).digest('hex'))
    })

    it('keeps the caller descriptor usable after hashing and rejects a mismatch', async () => {
        const file = path.join(dir, 'inner.tgz')
        const bytes = crypto.randomBytes(1024)
        fs.writeFileSync(file, bytes)
        const sha = crypto.createHash('sha256').update(bytes).digest('hex')
        const opened = await openVerifiedInnerArchive(file, sha)
        expect(fs.fstatSync(opened.fd).size).to.equal(1024)
        opened.close()
        let err
        try { await openVerifiedInnerArchive(file, '0'.repeat(64)) } catch (e) { err = e }
        expect(err).to.be.an('error').with.property('message').that.matches(/changed before use/)
    })
})
