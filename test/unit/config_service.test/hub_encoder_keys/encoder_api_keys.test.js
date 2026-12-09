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

const { expect } = require('chai')
const { HUB_MODULE_NAME, makeServiceWithConfig } = require('../helpers.test')

const KEY_NAMES = ['BTC_ENCODER_API_KEY', 'LTC_ENCODER_API_KEY', 'DOGE_ENCODER_API_KEY']

describe('ConfigService hub encoder API keys', function () {
    let savedEnv

    beforeEach(function () {
        savedEnv = Object.fromEntries(KEY_NAMES.map(name => [name, process.env[name]]))
        for (const name of KEY_NAMES) delete process.env[name]
    })

    afterEach(function () {
        for (const [name, value] of Object.entries(savedEnv)) {
            if (value === undefined) delete process.env[name]
            else process.env[name] = value
        }
    })

    it('hands the hub every per-coin encoder key that is set', async function () {
        const expected = {}
        for (const name of KEY_NAMES) expected[name] = name.toLowerCase() + '-fixture'
        Object.assign(process.env, expected)

        const config = await makeServiceWithConfig('').getDefaultConfig(HUB_MODULE_NAME, null, null)

        for (const [name, value] of Object.entries(expected)) {
            expect(config[name], name).to.equal(value)
        }
    })

    it('leaves each encoder key absent when its host value is unset or empty', async function () {
        process.env.BTC_ENCODER_API_KEY = ''

        const config = await makeServiceWithConfig('').getDefaultConfig(HUB_MODULE_NAME, null, null)

        for (const name of KEY_NAMES) expect(config, name).not.to.have.property(name)
    })

    it('does not hand an encoder key to a service that is not the hub', async function () {
        process.env.BTC_ENCODER_API_KEY = 'btc-encoder-key-fixture'

        const config = await makeServiceWithConfig('').getDefaultConfig('xchain-indexer', 'bitcoin', 'testnet')

        expect(config).not.to.have.property('BTC_ENCODER_API_KEY')
    })
})
