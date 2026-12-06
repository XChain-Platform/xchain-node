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

// The deployer and the hub must agree on which networks a command installs. Every command
// form the CLI accepts is built from its own Coin and Network registries, expanded by the
// CLI's own filter into the networks it deploys, and composed through the real hub config
// path on a fresh host. A form that deploys mainnet must never come out declared keyless,
// however the network was named or left out.

const { HUB_MODULE_NAME, Coin, Network, makeServiceWithConfig, expect } = require('../config_service.test/helpers.test')

const ENV_KEYS = ['HUB_API_KEY', 'HUB_ALLOW_UNAUTHENTICATED', 'HUB_NETWORK']

function commandForms() {
    const coins = Object.values(Coin)
    const networks = Object.values(Network)
    const forms = [[], ['all']]
    for (const coin of coins) forms.push([coin], ['all', coin])
    for (const network of networks) forms.push([network])
    for (const coin of coins) for (const network of networks) forms.push([coin, network])
    return forms
}

// The networks the CLI itself installs for a form, read from its own expansion.
function deployedNetworks(cs, form) {
    const args = cs.resolveArgs(form)
    const list = cs.filterCommandParameters('master', args.service, args.chain, args.network)
    const out = new Set()
    for (const [coin, byNetwork] of Object.entries(list)) {
        if (coin !== '') for (const network of Object.keys(byNetwork)) out.add(network)
    }
    return out
}

async function hubConfigFor(form) {
    const saved = { argv: process.argv }
    for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k] }
    process.argv = ['node', 'xchain-node', 'install', ...form]
    try {
        const cs = makeServiceWithConfig('')
        return { cs, cfg: await cs.getDefaultConfig(HUB_MODULE_NAME, null, null) }
    } finally {
        process.argv = saved.argv
        for (const k of ENV_KEYS) {
            if (saved[k] === undefined) delete process.env[k]
            else process.env[k] = saved[k]
        }
    }
}

describe('security pattern: the deployer never declares keyless where it installs mainnet @regression', function () {
    this.timeout(60000)

    it('drives every command form the CLI registries accept through the real hub composition', async function () {
        const open = []; let mainnetForms = 0; let keyless = 0
        for (const form of commandForms()) {
            const { cs, cfg } = await hubConfigFor(form)
            const deployed = deployedNetworks(cs, form)
            const declared = cfg['HUB_ALLOW_UNAUTHENTICATED'] === 'true'
            if (deployed.has(Network.MAINNET)) mainnetForms++
            if (declared) keyless++
            if (declared && deployed.has(Network.MAINNET))
                open.push('install ' + (form.join(' ') || '(no arguments)') + ' deploys ' + [...deployed].sort().join(',') + ' with a keyless hub')
        }
        expect(mainnetForms, 'forms that deploy mainnet').to.be.greaterThan(0)
        expect(keyless, 'forms the deployer declares keyless').to.be.greaterThan(0)
        expect(open).to.deep.equal([])
    })
})
