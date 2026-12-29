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

// First, so the config module loads on a temporary directory when this file runs alone.
require('./00_config_directory_isolation.test')

const sinon = require('sinon')
const { expect } = require('chai')
const proxyquire = require('proxyquire').noCallThru()

// A host whose hub container exists, as `containerEnv`, and does not answer until it is recreated.
function load(containerEnv, { state = 'restarting', defaults = { HUB_NETWORK: 'mainnet' } } = {}) {
    let recreated = false
    const buildAndUp = sinon.spy(async () => { recreated = true; return 'id' })
    const cloneGit = sinon.spy(async () => {})
    const restartContainer = sinon.spy(async () => true)
    class HubConnector { constructor() { this.lastFailures = [] } async ping() { return recreated } }
    const service = proxyquire('../../src/services/hub_service', {
        '../state': {
            db: { getModuleContainer: sinon.stub().resolves(null) },
            getLastStatus: () => ({ '': { '': { 'xchain-hub': { container_id: 'hub', status: { State: { Status: state } } } } } }),
            isStatusUpdated: () => true,
            isVerbose: () => false
        },
        '../utils/helpers': { sleep: async () => {}, redactSecrets: String },
        './config_service': {
            getDefaultConfig: async () => ({ HUB_PORT: 10000, ...defaults }),
            getDockerContainerImageName: () => 'xchain-node-xchain-hub',
            getDockerNetwork: () => 'xchain-node'
        },
        './status_service': { getStatus: async () => {}, getInstalledCoinsAndNetworks: async () => ({}) },
        './docker_service': { addContainerToNetwork: async () => true, restartContainer },
        './module_service': { cloneGit, buildAndUp },
        './database_service': { addUserPasswordToDatabase: async () => {}, getExternalDbConfig: async () => ({}) },
        './db_credential_drift': { readContainerEnv: async () => containerEnv, assertNoHubDbCredentialDrift: async () => {} },
        './hub_connector.js': HubConnector,
        './release_manifest_service': {}
    })
    return { service, buildAndUp, cloneGit, restartContainer }
}

describe('a second install on a host whose plain mainnet hub cannot start', function () {
    for (const state of ['restarting', 'exited']) {
        it('recreates the ' + state + ' hub from its own image and waits until it answers', async function () {
            const { service, buildAndUp, cloneGit } = load({ HUB_NETWORK: 'mainnet' }, { state })
            expect(await service.installHubModule()).to.equal(true)
            expect(buildAndUp.calledOnce).to.equal(true)
            expect(buildAndUp.firstCall.args[0]).to.equal('xchain-hub')
            expect(buildAndUp.firstCall.args[6]).to.deep.equal({ reuseImage: true })
            expect(cloneGit.called).to.equal(false)
        })
    }

    it('recognizes the hub by its own network when the command names none', async function () {
        const { service, buildAndUp } = load({ HUB_NETWORK: 'mainnet', HUB_API_KEY: 'k' }, { defaults: {} })
        await service.installHubModule()
        expect(buildAndUp.calledOnce).to.equal(true)
    })

    it('leaves every other stopped hub to the plain restart', async function () {
        const complete = { HUB_NETWORK: 'mainnet', HUB_API_KEY: 'k', HUB_CAPABILITY_CONFIG: '/validator/capabilities.json' }
        const cases = [
            [complete, {}],
            [{ HUB_NETWORK: 'testnet' }, { defaults: { HUB_NETWORK: 'testnet' } }],
            [{ HUB_NETWORK: 'mainnet', P2P_VALIDATOR_ADDR: 'validator' }, {}],
            [{ HUB_NETWORK: 'mainnet' }, { defaults: { HUB_NETWORK: 'mainnet', HUB_ALLOW_UNAUTHENTICATED: 'true' } }]
        ]
        for (const [containerEnv, options] of cases) {
            const { service, buildAndUp, restartContainer } = load(containerEnv, { ...options, state: 'exited' })
            expect(await service.installHubModule()).to.equal(true)
            expect(buildAndUp.called).to.equal(false)
            expect(restartContainer.calledOnce).to.equal(true)
        }
    })
})
