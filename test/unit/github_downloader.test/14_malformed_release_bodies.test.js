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

const { expect, loadDownloader, makeAxiosStub, sinon } = require('./support/helpers')

describe('GitHubDownloader malformed successful responses', function () {
    it('names a non-list releases response before version sorting', async function () {
        const axios = makeAxiosStub()
        axios.get.resolves({ data: { message: 'oops' } })
        const { GitHubDownloader } = loadDownloader({ axios })
        const dl = new GitHubDownloader('/test/hashes.json')
        for (const run of [
            () => dl.getReleases('owner', 'repo'),
            () => dl.getLatestCompatibleVersion('owner', 'repo', false)
        ]) {
            let thrown = null
            try { await run() } catch (err) { thrown = err }
            expect(thrown).to.be.an('error').and.not.be.instanceOf(TypeError)
            expect(thrown.message).to.include('owner/repo').and.include('not a release list')
            expect(thrown.message).not.to.include('sort is not a function')
        }
    })

    it('names an asset-less release before attempting a download', async function () {
        const axios = sinon.stub()
        axios.get = sinon.stub()
        const { GitHubDownloader } = loadDownloader({ axios })
        const dl = new GitHubDownloader('/test/hashes.json')
        let thrown = null
        try {
            await dl.downloadReleaseAsset({ tag_name: 'v1.0.0' }, '/output', 'owner/repo', 'v1.0.0', false)
        } catch (err) { thrown = err }
        expect(thrown).to.be.an('error').and.not.be.instanceOf(TypeError)
        expect(thrown.message).to.include('owner/repo@v1.0.0').and.include('assets list')
        expect(axios.called).to.equal(false)
    })

    it('skips malformed asset entries before applying the existing no-match error', async function () {
        const axios = sinon.stub()
        axios.get = sinon.stub()
        const { GitHubDownloader } = loadDownloader({ axios })
        const dl = new GitHubDownloader('/test/hashes.json')
        let thrown = null
        try {
            await dl.downloadReleaseAsset({ tag_name: 'v1.0.0', assets: [null, { name: 42 }] },
                '/output', 'owner/repo', 'v1.0.0', false)
        } catch (err) { thrown = err }
        expect(thrown).to.be.an('error').and.not.be.instanceOf(TypeError)
        expect(thrown.message).to.include("Couldn't find an asset compatible")
        expect(axios.called).to.equal(false)
    })
})
