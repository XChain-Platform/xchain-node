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

const { fs, expect, inConfigDir, cleanHost, deploy } = require('./helpers/support')
const path = require('path')

const PIN = 'CHECKPOINT_VALIDATORS_BTC_MAINNET'
const NAMES = [PIN, PIN + '_FROM', PIN + '_NEXT']
const OPERATOR_PIN = JSON.stringify([{ pubkey: 'c'.repeat(64), weight: '1.00000000', source: 'operator' }])

function indexer(coin, network, extra = {}) {
    process.env.HUB_SEED_URLS = 'http://records.invalid'
    return deploy({ argv: ['install', 'all', coin, network], module: 'xchain-indexer', coin, network, ...extra })
}

function pinsOf(env) {
    return Object.fromEntries(NAMES.filter(name => name in env).map(name => [name, env[name]]))
}

function defaultPinTests() {
    for (const coin of ['litecoin', 'dogecoin']) {
        it('gives a ' + coin + ' mainnet indexer the shipped validator sets', async function () {
            const { env } = await indexer(coin, 'mainnet')
            expect(Object.keys(pinsOf(env))).to.have.members(NAMES)
            expect(env[PIN + '_FROM']).to.match(/^\d+$/)
            for (const [name, size] of [[PIN, 1], [PIN + '_NEXT', 5]]) {
                const set = JSON.parse(env[name])
                expect(set, name).to.have.length(size)
                expect(new Set(set.map(v => v.pubkey)).size, name).to.equal(size)
                for (const v of set) {
                    expect(v).to.have.all.keys('pubkey', 'weight', 'source')
                    expect(v.pubkey).to.match(/^[0-9a-f]{64}$/)
                    expect(v.weight).to.match(/^[1-9]\d*\.\d{8}$/)
                    expect(v.source).to.match(/^1[1-9A-HJ-NP-Za-km-z]{25,33}$/)
                }
            }
        })
    }

    it('gives no other indexer or network a pin', async function () {
        process.env.DOGE_INDEXER_API_URL = 'http://doge.invalid'
        expect(pinsOf((await indexer('bitcoin', 'mainnet')).env)).to.deep.equal({})
        expect(pinsOf((await indexer('litecoin', 'testnet')).env)).to.deep.equal({})
    })

    it('ships the three values as one complete unit', function () {
        const file = path.resolve(__dirname, '../../../../src/config/checkpoint_validator_pins.json')
        const { mainnet } = JSON.parse(fs.readFileSync(file, 'utf8'))
        expect(mainnet).to.have.all.keys('validators', 'next_from', 'next_validators')
        expect(Number.isSafeInteger(mainnet.next_from)).to.equal(true)
    })
}

function operatorPinTests() {
    for (const name of NAMES) {
        it('ships none of the three when the config file sets only ' + name, async function () {
            fs.writeFileSync(inConfigDir('litecoin-mainnet'), name + '=' + OPERATOR_PIN + '\n')
            expect(pinsOf((await indexer('litecoin', 'mainnet')).env)).to.deep.equal({ [name]: OPERATOR_PIN })
        })
    }

    it('takes a pin set in the host env as a whole', async function () {
        process.env[PIN] = OPERATOR_PIN
        expect(pinsOf((await indexer('dogecoin', 'mainnet')).env)).to.deep.equal({ [PIN]: OPERATOR_PIN })
    })

    it('keeps the pin a recreated container already holds', async function () {
        const { env } = await indexer('litecoin', 'mainnet', { oldEnv: { [PIN]: OPERATOR_PIN }, options: { reuseImage: true } })
        expect(pinsOf(env)).to.deep.equal({ [PIN]: OPERATOR_PIN })
    })

    it('does not mix an operator pin with shipped values from the old container', async function () {
        const shipped = pinsOf((await indexer('litecoin', 'mainnet')).env)
        fs.writeFileSync(inConfigDir('litecoin-mainnet'), PIN + '=' + OPERATOR_PIN + '\n')
        const { env } = await indexer('litecoin', 'mainnet', { oldEnv: shipped, options: { reuseImage: true } })
        expect(pinsOf(env)).to.deep.equal({ [PIN]: OPERATOR_PIN })
    })
}

describe('checkpoint validator pin of a mainnet indexer', function () {
    cleanHost()
    describe('no operator value', defaultPinTests)
    describe('operator values win', operatorPinTests)
})
