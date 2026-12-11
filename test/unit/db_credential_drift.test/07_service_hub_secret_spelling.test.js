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

const sinon = require('sinon')
const { configStub } = require('../../helpers/config_stub')
const { expect } = require('chai')
const proxyquire = require('proxyquire').noCallThru()

const HUB_USER = 'xchain_hub'
const BOX_HUB = 'xchain-node-xchain-hub'
const SERVICE_HUB = 'xchain-testnet-service-hub'

function load() {
    return proxyquire('../../../src/services/db_credential_drift', {
        '../config': configStub({
            XChainService: { XCHAIN_DECODER: 'xchain-decoder', XCHAIN_INDEXER: 'xchain-indexer' },
            HUB_MODULE_NAME: 'xchain-hub'
        }),
        './config_service': { getDockerContainerImageName: () => 'unused' }
    })
}

function dockerStub(envsByName) {
    return sinon.stub().callsFake(async (cmd, args) => {
        if (args[0] === 'ps') return { stdout: Object.keys(envsByName).join('\n') + '\n' }
        const env = envsByName[args[args.length - 1]]
        if (!env) throw new Error('No such container')
        return { stdout: JSON.stringify(Object.keys(env).map(k => `${k}=${env[k]}`)) + '\n' }
    })
}

const ON_OLD = { HUB_DB_USER: HUB_USER, HUB_DB_SECRET: 'old-fixture', HUB_DB_SECRET_SHARED: 'old-fixture' }

describe('DbCredentialDrift service hub on the shared account', () => {
    it('refuses and names a holder that carries only the secret spellings', async () => {
        const { assertNoHubDbCredentialDrift, DRIFT_ERROR_CODE } = load()
        const docker = dockerStub({
            [BOX_HUB]: { HUB_DB_USER: HUB_USER, HUB_DB_PASS: 'old-fixture' },
            [SERVICE_HUB]: ON_OLD
        })
        let caught
        try {
            await assertNoHubDbCredentialDrift({ user: HUB_USER, pass: 'new-fixture' },
                { execFileAsync: docker, env: {}, excludeContainers: [BOX_HUB] })
        } catch (e) { caught = e }
        expect(caught, 'refusal').to.be.an('error')
        expect(caught.code).to.equal(DRIFT_ERROR_CODE)
        expect(caught.message).to.contain(SERVICE_HUB)
        expect(caught.message).to.not.contain('old-fixture').and.not.contain('new-fixture')
        expect(caught.drift.map(d => d.envKey).sort()).to.deep.equal(['HUB_DB_SECRET', 'HUB_DB_SECRET_SHARED'])
    })

    it('lists every holder when several share the account', async () => {
        const { assertNoHubDbCredentialDrift } = load()
        const docker = dockerStub({
            [SERVICE_HUB]: ON_OLD,
            'scratch-xchain-hub': { HUB_DB_USER: HUB_USER, HUB_DB_PASS: 'old-fixture' }
        })
        let caught
        try {
            await assertNoHubDbCredentialDrift({ user: HUB_USER, pass: 'new-fixture' }, { execFileAsync: docker, env: {} })
        } catch (e) { caught = e }
        expect(caught.message).to.contain(SERVICE_HUB).and.contain('scratch-xchain-hub')
        expect(caught.message).to.contain('stop the other holder').and.contain('give it the new value')
    })

    it('passes when the holder is in the rotation set', async () => {
        const { assertNoHubDbCredentialDrift } = load()
        const docker = dockerStub({ [SERVICE_HUB]: ON_OLD })
        const drift = await assertNoHubDbCredentialDrift({ user: HUB_USER, pass: 'new-fixture' },
            { execFileAsync: docker, env: {}, excludeContainers: [SERVICE_HUB] })
        expect(drift).to.deep.equal([])
    })

    it('passes when the holder already carries the intended password', async () => {
        const { assertNoHubDbCredentialDrift } = load()
        const docker = dockerStub({ [SERVICE_HUB]: { ...ON_OLD, HUB_DB_SECRET: 'new-fixture', HUB_DB_SECRET_SHARED: 'new-fixture' } })
        const drift = await assertNoHubDbCredentialDrift({ user: HUB_USER, pass: 'new-fixture' }, { execFileAsync: docker, env: {} })
        expect(drift).to.deep.equal([])
    })
})
