'use strict'

// Copyright (c) 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const { expect, makeServiceWithConfig } = require('../helpers.test')

const VAR = 'XC_ANCHOR_ROW_ROOT_REGTEST_ACTIVATION'

describe('ConfigService row-root rail arm', function () {
    let saved

    beforeEach(function () {
        saved = process.env[VAR]
        process.env[VAR] = '0'
    })

    afterEach(function () {
        if (saved === undefined) delete process.env[VAR]; else process.env[VAR] = saved
    })

    it('carries the rail key to every regtest anchor consumer only', async function () {
        const cs = makeServiceWithConfig('')
        const consumers = [
            await cs.getDefaultConfig('xchain-indexer', 'dogecoin', 'regtest'),
            await cs.getDefaultConfig('xchain-hub', null, null),
            await cs.getDefaultConfig('xchain-explorer', null, null),
            await cs.getDefaultConfig('xchain-sync', null, null)
        ]
        for (const config of consumers) expect(config[VAR]).to.equal('0')

        for (const network of ['mainnet', 'testnet']) {
            const config = await cs.getDefaultConfig('xchain-indexer', 'dogecoin', network)
            expect(config, network).to.not.have.property(VAR)
        }
    })
})
