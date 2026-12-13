'use strict'

// Copyright (c) 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const yaml = require('js-yaml')

const COMPOSE_PATH = path.join(__dirname, '..', '..', '..', '.github', 'attest-mirror', 'compose.yml')

describe('attest-mirror compose stack', function () {
    const services = yaml.load(fs.readFileSync(COMPOSE_PATH, 'utf8')).services

    // An LTC or DOGE indexer reads the escrow proof for a BTC-origin bridged credit from
    // the BTC indexer, so each non-BTC indexer gets the BTC indexer endpoint the hub uses.
    it('gives every non-BTC indexer the BTC indexer endpoint for escrow proofs', function () {
        const btcIndexer = services.hub.environment.BTC_INDEXER_API_URL
        assert.equal(btcIndexer, 'http://indexer:3004')
        const altIndexers = Object.keys(services).filter(name => {
            const env = services[name].environment || {}
            return env.INDEXER_COIN && env.INDEXER_COIN !== 'BTC'
        })
        assert.deepEqual(altIndexers.sort(), ['doge-indexer', 'ltc-indexer'])
        for (const name of altIndexers) {
            assert.equal(services[name].environment.BTC_INDEXER_API_URL, btcIndexer, name)
        }
    })
})
