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

const { expect } = require('chai')
const services = require('../../../../src/services/config_service/services')

const Network = { MAINNET: 'mainnet', TESTNET: 'testnet', REGTEST: 'regtest' }
const XChainService = { XCHAIN_INDEXER: 'xchain-indexer' }

function configure(hostEnv = {}) {
    services.configure({
        config: {
            HUB_SYNC_GRACE_ENV: {},
            hostEnv: () => hostEnv
        },
        Network,
        XChainService
    })
}

describe('config_service indexer BLOCK_PROCESS_TIMEOUT', function () {
    it('defaults every indexer network to 30 minutes', function () {
        configure()

        for (const network of Object.values(Network)) {
            const defaults = {}
            services.configureIndexerAfterHubKey(defaults, XChainService.XCHAIN_INDEXER, network)
            expect(defaults.BLOCK_PROCESS_TIMEOUT, network).to.equal('1800000')
        }
    })

    it('uses a non-empty host override and falls back for an empty override', function () {
        for (const [hostValue, expected] of [['2400000', '2400000'], ['', '1800000']]) {
            configure({ BLOCK_PROCESS_TIMEOUT: hostValue })
            const defaults = {}
            services.configureIndexerAfterHubKey(defaults, XChainService.XCHAIN_INDEXER, Network.MAINNET)
            expect(defaults.BLOCK_PROCESS_TIMEOUT, JSON.stringify(hostValue)).to.equal(expected)
        }
    })

    it('does not add the timeout to non-indexer services', function () {
        configure({ BLOCK_PROCESS_TIMEOUT: '2400000' })
        const defaults = {}
        services.configureIndexerAfterHubKey(defaults, 'xchain-hub', Network.MAINNET)
        expect(defaults).not.to.have.property('BLOCK_PROCESS_TIMEOUT')
    })
})
