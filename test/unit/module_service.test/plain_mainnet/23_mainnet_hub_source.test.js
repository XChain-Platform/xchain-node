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

const { inspect } = require('util')
const { fs, expect, configService, inConfigDir, cleanHost, writeValidatorState, deploy } = require('./helpers/support')

const SEEDS = 'http://records.invalid'
const LOCAL = 'http://xchain-node-xchain-hub:10000'
const RECREATE = { options: { reuseImage: true } }
// What the mainnet indexers in service name: four hubs elsewhere, and one of the four to mirror from.
const FOUR = ['http://validator01.xchain.io:10021', 'http://validator02.xchain.io:10022', 'http://validator04.xchain.io:10024', 'http://validator05.xchain.io:10025']

function source() { return require('../../../../src/services/mainnet_hub_source') }

function indexer(coin = 'bitcoin', network = 'mainnet', extra = {}) {
    process.env.DOGE_INDEXER_API_URL = 'http://doge.invalid'
    return deploy({ argv: ['install', 'all', coin, network], module: 'xchain-indexer', coin, network, ...extra })
}

async function refused(promise) {
    const err = await promise.then(() => null, e => e)
    expect(err, 'the deploy was not refused').to.be.an('error')
    expect(err.code).to.equal('MAINNET_HUB_SOURCE_MISSING')
    expect(err.message).to.match(/^REFUSING to run/).and.include('HUB_SEED_URLS')
    return err
}

function refusalTests() {
    for (const coin of ['bitcoin', 'litecoin', 'dogecoin']) {
        it('refuses a ' + coin + ' mainnet indexer that would follow the hub of its own node', async function () {
            await refused(indexer(coin))
        })
    }

    it('refuses it with the local address written out as HUB_API_URL too', async function () {
        fs.writeFileSync(inConfigDir('bitcoin-mainnet'), 'HUB_API_URL=' + LOCAL + '\n')
        await refused(indexer())
    })

    it('refuses it with no hub address at all, which would run without a mirror', async function () {
        fs.writeFileSync(inConfigDir('bitcoin-mainnet'), 'HUB_API_URL=\n')
        await refused(indexer())
    })

    it('refuses the recreate of a container that follows the local hub', async function () {
        await refused(indexer('bitcoin', 'mainnet', { oldEnv: { HUB_API_URL: LOCAL }, ...RECREATE }))
    })

    it('refuses on a host whose validator serves another network', async function () {
        writeValidatorState({ 'validator.json': JSON.stringify({ enabled: true, network: 'testnet' }), 'signing.key': 'k' })
        await refused(indexer())
    })

    it('refuses a whole install before its first module, and only for an indexer not installed yet', async function () {
        const { getDefaultConfig } = configService()
        const list = { '': { '': ['xchain-hub'] }, bitcoin: { mainnet: ['node', 'xchain-indexer'] } }
        const install = id => source().assertInstallHasHubSource(list, { db: { getModuleContainer: async () => id }, getDefaultConfig })
        expect((await refused(install(null))).message).to.include('No bitcoin service was installed')
        await install('installed-id')
    })
}

function ownHubTests() {
    const own = ['HUB_SEED_URLS=' + LOCAL, 'HUB_SEED_URLS=' + SEEDS + ',' + LOCAL, 'HUB_SEED_URLS=http://127.0.0.1:10000',
        'HUB_SEED_URLS=http://172.17.0.1:10000', 'HUB_API_URL=http://127.0.0.1:10000', 'HUB_API_URL=http://localhost:10000',
        'HUB_API_URL=http://172.17.0.1:10000', 'HUB_API_URL=http://xchain-node-xchain-hub.:10000', 'HUB_API_URL=http://xchain-hub:10000',
        'HUB_SEED_URLS=' + LOCAL + '\nHUB_API_URL=' + LOCAL]
    for (const lines of own) {
        it('refuses the hub of its own node written as ' + lines.replace('\n', ' and '), async function () {
            fs.writeFileSync(inConfigDir('bitcoin-mainnet'), lines + '\n')
            await refused(indexer())
        })
    }

    for (const list of [',', ' , ,']) {
        it('refuses a seed list with no address in it: "' + list + '"', async function () {
            fs.writeFileSync(inConfigDir('bitcoin-mainnet'), 'HUB_SEED_URLS=' + list + '\n')
            await refused(indexer())
        })
    }

    it('takes a hub elsewhere whose name only looks like the local one', async function () {
        fs.writeFileSync(inConfigDir('bitcoin-mainnet'), 'HUB_SEED_URLS=http://xchain-hub.records.invalid\n')
        expect((await indexer()).env.HUB_SEED_URLS).to.equal('http://xchain-hub.records.invalid')
    })
}

function noAddressTests() {
    const wrong = ['HUB_SEED_URLS=garbage', 'HUB_SEED_URLS=' + SEEDS + ',garbage', 'HUB_API_URL=garbage', 'HUB_API_URL=default',
        'HUB_SEED_URLS=validator01.xchain.io:10021', 'HUB_SEED_URLS=ftp://records.invalid', 'HUB_SEED_URLS=http://',
        'HUB_SEED_URLS=http://records.invalid/api', 'HUB_SEED_URLS=http://user:hidden-word@records.invalid']
    for (const line of wrong) {
        it('refuses ' + line + ' and says what an address looks like', async function () {
            fs.writeFileSync(inConfigDir('bitcoin-mainnet'), line + '\n')
            const { message } = await refused(indexer())
            expect(message).to.include('Expected an address such as https://hub.example.com')
            expect(message).to.not.include('hidden-word')
        })
    }

    it('says so too when HUB_API_URL and a wrong seed are set together', async function () {
        fs.writeFileSync(inConfigDir('bitcoin-mainnet'), 'HUB_SEED_URLS=garbage\nHUB_API_URL=' + SEEDS + '\n')
        const err = await indexer().then(() => null, e => e)
        expect(String(err)).to.include('expected an address such as https://hub.example.com')
    })
}

// Printed whole, as an uncaught error or a log line would be, with everything attached to it.
function loginTests() {
    const login = 'http://hidden-user:hidden-word@'
    for (const address of [login + 'records.invalid', login + 'rec ords.invalid', login + '[broken', login]) {
        for (const lines of ['HUB_SEED_URLS=' + address, 'HUB_API_URL=' + address, 'HUB_SEED_URLS=' + address + '\nHUB_API_URL=' + SEEDS,
            'HUB_SEED_URLS=' + SEEDS + '\nHUB_API_URL=' + address]) {
            it('prints no login for ' + JSON.stringify(lines), async function () {
                fs.writeFileSync(inConfigDir('bitcoin-mainnet'), lines + '\n')
                const err = await indexer().then(() => null, e => e)
                expect(err).to.be.an('error')
                expect(inspect(err, { depth: null, showHidden: true })).to.not.match(/hidden-(user|word)/)
            })
        }
    }
}

// The way out every refusal names: set the seeds, then recreate.
function remedyTests() {
    const old = { HUB_API_URL: LOCAL }
    const ways = {
        'config file': () => fs.writeFileSync(inConfigDir('bitcoin-mainnet'), 'HUB_SEED_URLS=' + SEEDS + '\n'),
        'host env': () => { process.env.HUB_SEED_URLS = SEEDS }
    }
    for (const [where, set] of Object.entries(ways)) {
        it('a recreate with the seeds now in the ' + where + ' drops the local address of the old container', async function () {
            set()
            const { env } = await indexer('bitcoin', 'mainnet', { oldEnv: old, ...RECREATE })
            expect(env.HUB_SEED_URLS).to.equal(SEEDS)
            expect(env).to.not.have.property('HUB_API_URL')
        })
    }

    it('a recreate takes over no HUB_API_URL the config files do not name', async function () {
        ways['config file']()
        const { env } = await indexer('bitcoin', 'mainnet', { oldEnv: { HUB_API_URL: FOUR[2], HUB_SEED_URLS: FOUR.join(',') }, ...RECREATE })
        expect(env).to.include({ HUB_SEED_URLS: SEEDS }).and.not.have.property('HUB_API_URL')
    })
}

function inServiceTests() {
    const shapes = {
        'four seeds': { HUB_SEED_URLS: FOUR.join(',') },
        'four seeds and one of them as HUB_API_URL': { HUB_SEED_URLS: FOUR.join(','), HUB_API_URL: FOUR[2] }
    }
    const check = (env, coin) => source().assertContainerHasHubSource({ module: 'xchain-indexer', coin, network: 'mainnet' }, 'id',
        { execFileAsync: async () => ({ stdout: JSON.stringify(Object.entries(env).map(pair => pair.join('='))) }) })
    for (const coin of ['bitcoin', 'litecoin', 'dogecoin']) {
        for (const [name, shape] of Object.entries(shapes)) {
            it('deploys, recreates and starts a ' + coin + ' indexer with ' + name + ', unchanged', async function () {
                fs.writeFileSync(inConfigDir(coin + '-mainnet'), Object.entries(shape).map(pair => pair.join('=')).join('\n') + '\n')
                for (const oldEnv of [{ HUB_SEED_URLS: FOUR.join(',') }, shape]) {
                    for (const how of [{}, RECREATE]) {
                        const { env } = await indexer(coin, 'mainnet', { oldEnv, ...how })
                        expect(env.HUB_SEED_URLS).to.equal(shape.HUB_SEED_URLS)
                        expect(env.HUB_API_URL).to.equal(shape.HUB_API_URL)
                        await check(env, coin)
                    }
                }
            })
        }
    }
}

function operatorTests() {
    it('follows a source the operator names in the host env, without the local address', async function () {
        process.env.HUB_SEED_URLS = SEEDS
        const { env } = await indexer()
        expect(env.HUB_SEED_URLS).to.equal(SEEDS)
        expect(env).to.not.have.property('HUB_API_URL')
    })

    for (const line of ['HUB_SEED_URLS=default', 'HUB_API_URL=' + SEEDS]) {
        it('takes ' + line + ' from the config file as it stands', async function () {
            fs.writeFileSync(inConfigDir('bitcoin-mainnet'), line + '\n')
            const { env } = await indexer()
            const [name, value] = line.split(/=(.*)/s)
            expect(env[name]).to.equal(value)
        })
    }

    it('keeps following a source that only the replaced container names', async function () {
        const { env } = await indexer('bitcoin', 'mainnet', { oldEnv: { HUB_SEED_URLS: SEEDS }, ...RECREATE })
        expect(env.HUB_SEED_URLS).to.equal(SEEDS)
        expect(env).to.not.have.property('HUB_API_URL')
    })

    it('uses the public source once its address is filled in, and only as a default', function () {
        const { applyMainnetHubSource } = source()
        const args = { module: 'xchain-indexer', network: 'mainnet', publicSource: 'https://public.invalid' }
        const plain = { HUB_API_URL: LOCAL }, own = { HUB_SEED_URLS: SEEDS }
        expect(applyMainnetHubSource({ ...args, configured: plain, env: plain })).to.deep.equal({ HUB_SEED_URLS: 'https://public.invalid' })
        expect(applyMainnetHubSource({ ...args, configured: own, env: own })).to.equal(own)
    })
}

function otherHostTests() {
    for (const network of ['testnet', 'regtest']) {
        it('leaves a ' + network + ' indexer on the hub of its own node', async function () {
            const { env } = await indexer('bitcoin', network)
            expect(env.HUB_API_URL).to.equal(LOCAL)
            expect(env).to.not.have.property('HUB_SEED_URLS')
        })
    }

    it('leaves the indexers of a mainnet validator on its own hub', async function () {
        writeValidatorState({ 'validator.json': JSON.stringify({ enabled: true, network: 'mainnet' }), 'signing.key': 'k' })
        expect((await indexer()).env.HUB_API_URL).to.equal(LOCAL)
    })
}

function runningContainerTests() {
    const row = (id, env, more = {}) => ({ module: 'xchain-indexer', coin: 'bitcoin', network: 'mainnet', container_id: id, env, ...more })
    const answers = env => ({ execFileAsync: async () => ({ stdout: JSON.stringify(Object.entries(env).map(([k, v]) => k + '=' + v)) }) })

    it('stops an indexer that follows the local hub before that hub is brought up', async function () {
        const rows = [row('wrong', { HUB_API_URL: LOCAL }), row('right', { HUB_SEED_URLS: SEEDS }),
            row('testnet', { HUB_API_URL: LOCAL }, { network: 'testnet' })]
        const hub = await deploy({ argv: ['install', 'all', 'bitcoin', 'mainnet'], oldEnv: { HUB_NETWORK: 'mainnet' }, rows })
        expect(hub.stopped).to.include('wrong').and.not.include.members(['right']).and.not.include.members(['testnet'])
    })

    it('creates no hub when docker could not stop an indexer that follows it', async function () {
        const run = deploy({ argv: ['install', 'all', 'bitcoin', 'mainnet'], oldEnv: { HUB_NETWORK: 'mainnet' },
            rows: [row('wrong', { HUB_API_URL: LOCAL })], stopOutcome: { stopped: false } })
        const err = await run.then(() => null, e => e)
        expect(err && err.code).to.equal('MAINNET_HUB_SOURCE_NOT_STOPPED')
        expect(err.message).to.include('docker could not stop xchain-indexer (bitcoin mainnet)')
    })

    it('stops no indexer when the hub being replaced could already run', async function () {
        const oldEnv = { HUB_NETWORK: 'mainnet', HUB_API_KEY: 'k', HUB_CAPABILITY_CONFIG: '/own.json' }
        const hub = await deploy({ argv: ['install', 'all', 'bitcoin', 'mainnet'], oldEnv, rows: [row('wrong', { HUB_API_URL: LOCAL })] })
        expect(hub.stopped).to.not.include('wrong')
    })

    it('refuses to start or restart a container that follows the local hub, and names the way out', async function () {
        const check = (env, network = 'mainnet') =>
            source().assertContainerHasHubSource({ module: 'xchain-indexer', coin: 'bitcoin', network }, 'id', answers(env))
        expect((await refused(check({ HUB_API_URL: LOCAL }))).message).to.include('recreate xchain-indexer bitcoin mainnet')
        await check({ HUB_SEED_URLS: SEEDS })
        await check({ HUB_API_URL: LOCAL }, 'testnet')
    })

    it('refuses one that still holds the local address beside a seed list, which it would mirror first', async function () {
        await refused(source().assertContainerHasHubSource({ module: 'xchain-indexer', coin: 'bitcoin', network: 'mainnet' }, 'id',
            answers({ HUB_API_URL: LOCAL, HUB_SEED_URLS: SEEDS })))
    })

    it('refuses when docker does not answer, and leaves a container that is gone to the caller', async function () {
        const check = message => source().assertContainerHasHubSource({ module: 'xchain-indexer', coin: 'bitcoin', network: 'mainnet' },
            'id', { execFileAsync: async () => { throw new Error(message) } })
        const err = await check('Cannot connect to the Docker daemon').then(() => null, e => e)
        expect(err && err.code).to.equal('MAINNET_HUB_SOURCE_UNREADABLE')
        await check('Error: No such container: id')
    })

}

function refusedContainerTests() {
    const STOP = '`xchain-node stop xchain-indexer bitcoin mainnet`'
    it('says that the refused indexer still runs and how to stop it, and does not stop it', async function () {
        for (const how of [{}, RECREATE]) {
            const stopped = []
            const err = await refused(indexer('bitcoin', 'mainnet', { oldEnv: { HUB_API_URL: LOCAL }, running: true, stopped, ...how }))
            expect(err.message).to.include('is still running').and.include('Do not trust its results').and.include(STOP)
            expect(stopped).to.deep.equal([])
        }
    })

    it('says nothing of the kind when none is installed, when it is stopped, or when it has a good source', async function () {
        for (const old of [{}, { oldEnv: { HUB_API_URL: LOCAL }, running: false }, { oldEnv: { HUB_API_URL: SEEDS }, running: true }]) {
            expect((await refused(indexer('bitcoin', 'mainnet', old))).message).to.not.include(STOP)
        }
    })
}

describe('hub source of a mainnet indexer', function () {
    cleanHost()
    describe('no source named', refusalTests)
    describe('own hub named as a source', ownHubTests)
    describe('a value that is no address', noAddressTests)
    describe('an address with a login in it', loginTests)
    describe('the way out', remedyTests)
    describe('indexers in service', inServiceTests)
    describe('operator values win', operatorTests)
    describe('every other host is untouched', otherHostTests)
    describe('containers that already exist', function () {
        runningContainerTests()
        refusedContainerTests()
    })
})
