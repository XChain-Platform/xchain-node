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

const { fs, expect, configService, inConfigDir, cleanHost, writeValidatorState, deploy } = require('./helpers/support')

const INSTALL_MAINNET = ['install', 'all', 'bitcoin', 'mainnet']
const CAPS_PATH = '/hub-capabilities/capabilities.json'
const DUTIES = ['price', 'cross_chain', 'oracle_publish', 'attestation']

function freshInstallTests() {
    it('gives a fresh plain mainnet hub a generated key and a capability file with every duty off', async function () {
        const hub = await deploy({ argv: INSTALL_MAINNET })
        expect(hub.env.HUB_NETWORK).to.equal('mainnet')
        expect(hub.env.HUB_API_KEY).to.match(/^[0-9a-f]{64}$/)
        expect(hub.env).to.not.have.property('HUB_ALLOW_UNAUTHENTICATED')
        expect(hub.env.HUB_CAPABILITY_CONFIG).to.equal(CAPS_PATH)
        expect(hub.mounts).to.include(inConfigDir('hub-capabilities') + ':/hub-capabilities:ro')
        const caps = JSON.parse(fs.readFileSync(inConfigDir('hub-capabilities', 'capabilities.json'), 'utf8'))
        expect(caps.DISABLED_CAPABILITIES).to.have.members(DUTIES)
        expect(caps.CAPABILITIES).to.include.keys([...DUTIES, 'full_node'])
        expect(fs.statSync(inConfigDir('hub.local')).mode & 0o777).to.equal(0o600)
    })

    it('hands the generated key to every hub client and to the config push of the same command', async function () {
        const hub = await deploy({ argv: INSTALL_MAINNET })
        expect(hub.env.HUB_API_KEY).to.be.a('string').with.length(64)
        expect(process.env.HUB_API_KEY).to.equal(hub.env.HUB_API_KEY)
        delete process.env.HUB_API_KEY
        const clients = [['xchain-indexer', 'bitcoin', 'mainnet'], ['xchain-explorer', null, null], ['xchain-sync', null, null]]
        for (const client of clients) {
            const cfg = await configService().getDefaultConfig(...client)
            expect(cfg.HUB_API_KEY, client[0]).to.equal(hub.env.HUB_API_KEY)
        }
    })

    it('keeps the key and an edited capability file on the next deploy', async function () {
        const first = await deploy({ argv: INSTALL_MAINNET })
        const file = inConfigDir('hub-capabilities', 'capabilities.json')
        const edited = JSON.stringify({ CAPABILITIES: {}, edited: true })
        fs.writeFileSync(file, edited)
        delete process.env.HUB_API_KEY
        const second = await deploy({ argv: ['update', 'all', 'bitcoin', 'mainnet'], oldEnv: first.env })
        expect(second.env.HUB_API_KEY).to.equal(first.env.HUB_API_KEY)
        expect(second.env.HUB_CAPABILITY_CONFIG).to.equal(CAPS_PATH)
        expect(fs.readFileSync(file, 'utf8')).to.equal(edited)
    })

}

function capabilityFileTests() {
    const modeOf = file => (fs.statSync(file).mode & 0o777).toString(8)
    it('writes the default capability file with mode 0600', async function () {
        await deploy({ argv: INSTALL_MAINNET })
        expect(modeOf(inConfigDir('hub-capabilities', 'capabilities.json'))).to.equal('600')
    })

    it('sets a default capability file that already exists to 0600 and keeps its content', async function () {
        const file = inConfigDir('hub-capabilities', 'capabilities.json')
        fs.mkdirSync(inConfigDir('hub-capabilities'), { recursive: true })
        fs.writeFileSync(file, '{"CAPABILITIES":{},"edited":true}')
        fs.chmodSync(file, 0o644)
        await deploy({ argv: INSTALL_MAINNET })
        expect(modeOf(file)).to.equal('600')
        expect(fs.readFileSync(file, 'utf8')).to.include('"edited":true')
    })

    it('completes a hub created without the settings when only the hub is named', async function () {
        const hub = await deploy({ argv: ['recreate', 'xchain-hub'], oldEnv: { HUB_NETWORK: 'mainnet' }, options: { reuseImage: true } })
        expect(hub.env.HUB_API_KEY).to.match(/^[0-9a-f]{64}$/)
        expect(hub.env.HUB_CAPABILITY_CONFIG).to.equal(CAPS_PATH)
        expect(hub.mounts).to.include(inConfigDir('hub-capabilities') + ':/hub-capabilities:ro')
    })
}

function operatorValueTests() {
    it('uses the key set in the host env and generates none', async function () {
        process.env.HUB_API_KEY = 'operator-key'
        const hub = await deploy({ argv: INSTALL_MAINNET })
        expect(hub.env.HUB_API_KEY).to.equal('operator-key')
        expect(hub.env.HUB_CAPABILITY_CONFIG).to.equal(CAPS_PATH)
        expect(fs.existsSync(inConfigDir('hub.local'))
            && fs.readFileSync(inConfigDir('hub.local'), 'utf8').includes('HUB_API_KEY')).to.equal(false)
    })

    it('keeps the key that only the replaced container holds', async function () {
        const hub = await deploy({ argv: INSTALL_MAINNET, oldEnv: { HUB_NETWORK: 'mainnet', HUB_API_KEY: 'container-key' } })
        expect(hub.env.HUB_API_KEY).to.equal('container-key')
    })

    it('mounts the capability file the operator names', async function () {
        const own = inConfigDir('bitcoin-mainnet.local')
        fs.writeFileSync(own, '{"CAPABILITIES":{},"mine":true}')
        process.env.HUB_CAPABILITY_CONFIG = own
        const hub = await deploy({ argv: INSTALL_MAINNET })
        expect(hub.env.HUB_CAPABILITY_CONFIG).to.equal('/hub-capabilities/operator-capabilities.json')
        expect(fs.readFileSync(inConfigDir('hub-capabilities', 'operator-capabilities.json'), 'utf8')).to.include('"mine":true')
    })

    it('gives the copy the mode of the operator file, never wider than 0600, at every deploy', async function () {
        const own = inConfigDir('bitcoin-mainnet.local'), copy = inConfigDir('hub-capabilities', 'operator-capabilities.json')
        fs.writeFileSync(own, '{"CAPABILITIES":{}}')
        process.env.HUB_CAPABILITY_CONFIG = own
        for (const [mode, expected] of [[0o644, 0o600], [0o600, 0o600], [0o400, 0o400], [0o640, 0o600]]) {
            fs.chmodSync(own, mode)
            await deploy({ argv: INSTALL_MAINNET })
            expect((fs.statSync(copy).mode & 0o777).toString(8), 'source ' + mode.toString(8)).to.equal(expected.toString(8))
        }
        expect(fs.readdirSync(inConfigDir('hub-capabilities'))).to.deep.equal(['operator-capabilities.json'])
    })

    it('names an operator capability path that cannot be read', async function () {
        process.env.HUB_CAPABILITY_CONFIG = inConfigDir('no-such-file.json')
        let error = null
        try { await deploy({ argv: INSTALL_MAINNET }) } catch (err) { error = err }
        expect(String(error)).to.include('no-such-file.json')
    })

    // With a capability file this hub would start, and accept writes from anyone who reaches the port.
    it('leaves a mainnet hub declared keyless without a capability file, so it still refuses to start', async function () {
        process.env.HUB_ALLOW_UNAUTHENTICATED = 'true'
        const hub = await deploy({ argv: INSTALL_MAINNET })
        expect(hub.env).to.not.have.any.keys('HUB_API_KEY', 'HUB_CAPABILITY_CONFIG')
        expect(fs.existsSync(inConfigDir('hub-capabilities'))).to.equal(false)
    })
}

function untouchedHostTests() {
    for (const network of ['testnet', 'regtest']) {
        it('changes nothing on ' + network, async function () {
            const hub = await deploy({ argv: ['install', 'all', 'bitcoin', network] })
            expect(hub.env.HUB_ALLOW_UNAUTHENTICATED).to.equal('true')
            expect(hub.env).to.not.have.any.keys('HUB_API_KEY', 'HUB_CAPABILITY_CONFIG')
            expect(hub.ports).to.deep.equal(['127.0.0.1:10000:10000'])
            expect(fs.existsSync(inConfigDir('hub-capabilities'))).to.equal(false)
        })
    }

    it('leaves a half present or disabled validator state refused', async function () {
        const settings = enabled => JSON.stringify({ enabled, network: 'mainnet', SEED_NODES: [] })
        for (const files of [{ 'signing.key': 'ab' }, { 'validator.json': settings(true) },
            { 'signing.key': 'ab', 'validator.json': settings(false) }]) {
            fs.rmSync(inConfigDir('validator'), { recursive: true, force: true })
            writeValidatorState(files)
            const hub = await deploy({ argv: INSTALL_MAINNET })
            expect(hub.env, Object.keys(files).join()).to.not.have.any.keys('HUB_API_KEY', 'HUB_CAPABILITY_CONFIG')
        }
    })

    it('leaves a validator hub whose state directory is missing refused', async function () {
        const hub = await deploy({ argv: INSTALL_MAINNET, oldEnv: { HUB_NETWORK: 'mainnet', P2P_VALIDATOR_ADDR: 'validator' } })
        expect(hub.env).to.not.have.any.keys('HUB_API_KEY', 'HUB_CAPABILITY_CONFIG')
    })

    it('writes nothing when a command only reads the hub config', async function () {
        process.argv = ['node', 'xchain-node', ...INSTALL_MAINNET]
        await configService().getDefaultConfig('xchain-hub', null, null)
        expect(fs.existsSync(inConfigDir('hub-capabilities'))).to.equal(false)
        expect(fs.readFileSync(inConfigDir('hub.local'), 'utf8')).to.not.include('HUB_API_KEY')
    })
}

describe('plain mainnet hub deploy', function () {
    cleanHost()
    describe('fresh host', function () {
        freshInstallTests()
        capabilityFileTests()
    })
    describe('operator values win', operatorValueTests)
    describe('every other host is untouched', untouchedHostTests)
})
