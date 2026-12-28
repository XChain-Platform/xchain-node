/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 **********************************************************************/
'use strict'

const {
    expect, makeServiceWithConfig, makeMemoryConfigService, coinMain, coinSidecar
} = require('./helpers.test')

const hubApiUrl = 'http://xchain-node-xchain-hub:10000'
let savedHubSeedUrls

function registerSeedOmissionTests() {
    for (const coin of ['litecoin', 'dogecoin']) {
        for (const network of ['regtest', 'mainnet']) {
            it(`omits the default hub API URL for seeded ${coin} ${network}`, async function () {
                const config = await makeServiceWithConfig('HUB_SEED_URLS=default\n')
                    .getDefaultConfig('xchain-indexer', coin, network)

                expect(config.HUB_SEED_URLS).to.equal('default')
                expect(config).not.to.have.property('HUB_API_URL')
            })
        }
    }

    it('omits the hub API URL when host defaults have seed URLs', async function () {
        process.env.HUB_SEED_URLS = 'default'
        const config = await makeServiceWithConfig('')
            .getDefaultConfig('xchain-indexer', 'dogecoin', 'mainnet')

        expect(config.HUB_SEED_URLS).to.equal('default')
        expect(config).not.to.have.property('HUB_API_URL')
    })
}

function registerExplicitDefaultSeedTests() {
    it('keeps an explicit per-coin hub API URL that is in the seed list', async function () {
        const explicitUrl = 'http://feed.example:10002'
        const config = await makeServiceWithConfig(
            'HUB_API_URL=' + explicitUrl + '\nHUB_SEED_URLS=default,' + explicitUrl + '\n'
        ).getDefaultConfig('xchain-indexer', 'dogecoin', 'mainnet')

        expect(config.HUB_API_URL).to.equal(explicitUrl)
        expect(config.HUB_SEED_URLS).to.equal('default,' + explicitUrl)
    })

    it('keeps an explicit hub API URL with the consumer-resolved default seed token', async function () {
        const explicitUrl = 'http://validator03.xchain.io:10023'
        const config = await makeServiceWithConfig(
            'HUB_API_URL=' + explicitUrl + '\nHUB_SEED_URLS=default\n'
        ).getDefaultConfig('xchain-indexer', 'dogecoin', 'mainnet')

        expect(config.HUB_API_URL).to.equal(explicitUrl)
        expect(config.HUB_SEED_URLS).to.equal('default')
    })

    it('expands the default seed token for testnet', async function () {
        const explicitUrl = 'http://validator03.xchain.io:10002'
        const config = await makeServiceWithConfig(
            'HUB_API_URL=' + explicitUrl + '\nHUB_SEED_URLS=default\n'
        ).getDefaultConfig('xchain-indexer', 'dogecoin', 'testnet')

        expect(config.HUB_API_URL).to.equal(explicitUrl)
        expect(config.HUB_SEED_URLS).to.equal('default')
    })

    it('refuses an explicit hub API URL outside the expanded default seeds', async function () {
        let error
        try {
            await makeServiceWithConfig(
                'HUB_API_URL=http://unlisted.example:10002\nHUB_SEED_URLS=default\n'
            ).getDefaultConfig('xchain-indexer', 'dogecoin', 'mainnet')
        } catch (err) { error = err }

        expect(error).to.be.an('error')
        expect(error.message).to.equal('HUB_API_URL must also appear in HUB_SEED_URLS')
    })
}

function registerEquivalentUrlTests() {
    for (const [label, explicitUrl] of [
        ['host case', 'http://FEED.example:10002'],
        ['trailing slash', 'http://feed.example:10002/'],
        ['surrounding whitespace', ' http://feed.example:10002 ']
    ]) {
        it('accepts consumer-equivalent ' + label, async function () {
            const config = await makeServiceWithConfig(
                'HUB_API_URL=' + explicitUrl + '\nHUB_SEED_URLS=http://feed.example:10002\n'
            ).getDefaultConfig('xchain-indexer', 'dogecoin', 'mainnet')

            expect(config.HUB_API_URL).to.equal(explicitUrl)
        })
    }

    for (const [label, explicitUrl] of [
        ['scheme', 'https://feed.example:10002'],
        ['port', 'http://feed.example:10003']
    ]) {
        it('refuses a different ' + label, async function () {
            let error
            try {
                await makeServiceWithConfig(
                    'HUB_API_URL=' + explicitUrl + '\nHUB_SEED_URLS=http://feed.example:10002\n'
                ).getDefaultConfig('xchain-indexer', 'dogecoin', 'mainnet')
            } catch (err) { error = err }

            expect(error).to.be.an('error')
            expect(error.message).to.equal('HUB_API_URL must also appear in HUB_SEED_URLS')
        })
    }

    it('refuses an explicit per-coin hub API URL outside the seed list', async function () {
        try {
            await makeServiceWithConfig(
                'HUB_API_URL=http://primary.example:10002\nHUB_SEED_URLS=http://reserve.example:10002\n'
            ).getDefaultConfig('xchain-indexer', 'dogecoin', 'mainnet')
            expect.fail('expected mismatched hub configuration to be refused')
        } catch (err) {
            expect(err.message).to.equal('HUB_API_URL must also appear in HUB_SEED_URLS')
        }
    })
}

function registerSettingsAndFallbackTests() {
    it('refuses a mismatch before creating a local settings file', async function () {
        const { cs, files } = makeMemoryConfigService({
            [coinMain]: 'HUB_API_URL=http://primary.example:10002\n' +
                'HUB_SEED_URLS=http://reserve.example:10002\n'
        })

        expect(files).not.to.have.property(coinSidecar)
        try {
            await cs.getDefaultConfig('xchain-indexer', 'bitcoin', 'mainnet')
            expect.fail('expected mismatched hub configuration to be refused')
        } catch (err) {
            expect(err.message).to.equal('HUB_API_URL must also appear in HUB_SEED_URLS')
        }
        expect(files).not.to.have.property(coinSidecar)
    })

    it('keeps the default hub API URL when no seed URLs are set', async function () {
        const config = await makeServiceWithConfig('')
            .getDefaultConfig('xchain-indexer', 'dogecoin', 'mainnet')

        expect(config.HUB_API_URL).to.equal(hubApiUrl)
    })

    it('keeps the default hub API URL when per-coin config disables host seed URLs', async function () {
        process.env.HUB_SEED_URLS = 'default'
        const config = await makeServiceWithConfig('HUB_SEED_URLS=\n')
            .getDefaultConfig('xchain-indexer', 'dogecoin', 'mainnet')

        expect(config.HUB_SEED_URLS).to.equal('')
        expect(config.HUB_API_URL).to.equal(hubApiUrl)
    })

    it('keeps an explicit per-coin hub API URL when no seed URLs are set', async function () {
        const explicitUrl = 'http://feed.example:10002'
        const config = await makeServiceWithConfig('HUB_API_URL=' + explicitUrl + '\n')
            .getDefaultConfig('xchain-indexer', 'dogecoin', 'mainnet')

        expect(config.HUB_API_URL).to.equal(explicitUrl)
    })
}

describe('mergeDefaults hub seed selection', function () {
    beforeEach(function () {
        savedHubSeedUrls = process.env.HUB_SEED_URLS
        delete process.env.HUB_SEED_URLS
    })

    afterEach(function () {
        if (savedHubSeedUrls === undefined) delete process.env.HUB_SEED_URLS
        else process.env.HUB_SEED_URLS = savedHubSeedUrls
    })

    registerSeedOmissionTests()
    registerExplicitDefaultSeedTests()
    registerEquivalentUrlTests()
    registerSettingsAndFallbackTests()
})
