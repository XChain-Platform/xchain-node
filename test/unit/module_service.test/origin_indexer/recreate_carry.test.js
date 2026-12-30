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

const {
    expect, makeStubs, makeConfigServiceStub, loadModuleService, dockerEnvInspectOutput, moduleSuite
} = require('../support/helpers')

const ORIGIN_NAMES = ['BTC_INDEXER_URL', 'LTC_INDEXER_URL', 'DOGE_INDEXER_URL', 'BTC_INDEXER_API_KEY', 'LTC_INDEXER_API_KEY']

function recreateRunEnv(network, liveEnv, configured) {
    const stubs = makeStubs()
    const seen = []
    stubs.execFile.callsFake((cmd, args, ...rest) => {
        const cb = typeof rest[0] === 'function' ? rest[0] : rest[1]
        seen.push({ cmd, args, opts: typeof rest[0] === 'function' ? {} : (rest[0] || {}) })
        if (args.includes('{{json .Config.Env}}')) cb(null, dockerEnvInspectOutput(liveEnv))
        else if (args[0] === 'run') cb(null, 'e'.repeat(64) + '\n')
        else cb(null, 'image-id\n')
    })
    const configService = makeConfigServiceStub()
    configService.getDefaultConfig = async () => ({ NETWORK: 'dogecoin-' + network, HUB_SEED_URLS: 'default', ...configured })
    const ms = loadModuleService(stubs, undefined, { './config_service': configService })
    return ms.buildAndUp('xchain-indexer', 'dogecoin', network, 'old-container-id', false, null, { reuseImage: true })
        .then(() => seen.find(call => call.args[0] === 'run'))
}

moduleSuite('buildAndUp() recreate of an indexer origin endpoint', function () {
    const live = { KEEP: 'old' }
    for (const name of ORIGIN_NAMES) live[name] = 'old-' + name

    it('does not carry a stale origin value into a mainnet indexer', async function () {
        const run = await recreateRunEnv('mainnet', live, {})
        expect(run.args).to.include.members(['--env', 'KEEP'])
        for (const name of ORIGIN_NAMES) expect(run.args, name).to.not.include(name)
    })

    it('still carries the old value into a testnet indexer, as before', async function () {
        const run = await recreateRunEnv('testnet', live, {})
        for (const name of ORIGIN_NAMES) expect(run.args, name).to.include(name)
    })

    it('lets a current mainnet config value replace the old container value', async function () {
        const run = await recreateRunEnv('mainnet', live, { BTC_INDEXER_URL: 'http://configured:3004/' })
        expect(run.args).to.include('BTC_INDEXER_URL')
        expect(run.opts.env.BTC_INDEXER_URL).to.equal('http://configured:3004/')
    })
})
