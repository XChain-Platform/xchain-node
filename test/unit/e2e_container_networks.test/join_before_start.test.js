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
const proxyquire = require('proxyquire').noPreserveCache()

const { XChainService, Coin, Network } = require('../../../src/config')
const { getDockerNetwork } = require('../../../src/services/config_service')
const containerNetworks = proxyquire('../../../src/services/module_service/container_networks', {})
const { buildContainerRunArgs } = require('../../../src/services/module_service/container_run_args')

const CONTAINER_ID = 'ab'.repeat(32)

// A fake docker layer: every connect and start lands in one ordered log, so the
// test can assert the join happened before the suite process was started.
function fakeDocker(installedStatus) {
    const calls = []
    containerNetworks.configureDependencies({
        execFile: () => {}, XChainService, Coin, Network, getDockerNetwork,
        getStatus: async () => installedStatus,
        addContainerToNetwork: async (id, name) => { calls.push(['connect', name]) },
        redactSecrets: (v) => String(v), sleep: async () => {}, memoryLimitService: {},
        logger: { error() {}, warn() {}, info() {} }
    })
    const { recordContainer, configureDependencies } = proxyquire('../../../src/services/module_service/build_and_up', {})
    configureDependencies({
        XChainService, HUB_MODULE_NAME: 'xchain-hub',
        attachCrossChainNetworks: containerNetworks.attachCrossChainNetworks,
        execFileAsync: async (cmd, args) => { calls.push([args[0], args[1]]) },
        verifyContainerMemoryLimit: async () => { calls.push(['verify-memory']) },
        db: { setModuleContainer: async () => { calls.push(['registry']); return true } },
        statusChanged: async () => {}, setHubDatabaseParameters: async () => {},
        logger: { info() {}, warn() {}, error() {} }
    })
    return { calls, recordContainer }
}

const both = { bitcoin: { regtest: {} }, dogecoin: { regtest: {} } }
const e2eContext = (coin) => ({ onlyExecution: true, module: XChainService.XCHAIN_E2E_TEST, coin, network: 'regtest', dir: '/x', dockerEnv: {} })

describe('e2e container cross-chain networks', function () {
    it('joins the bitcoin network before it starts the dogecoin e2e container', async function () {
        const { calls, recordContainer } = fakeDocker(both)
        expect(await recordContainer(e2eContext('dogecoin'), CONTAINER_ID)).to.equal(CONTAINER_ID)
        expect(calls).to.deep.equal([['connect', getDockerNetwork('bitcoin', 'regtest')], ['start', CONTAINER_ID]])
    })

    it('only starts the bitcoin e2e container, which has no sibling to join', async function () {
        const { calls, recordContainer } = fakeDocker({ bitcoin: { regtest: {} } })
        await recordContainer(e2eContext('bitcoin'), CONTAINER_ID)
        expect(calls).to.deep.equal([['start', CONTAINER_ID]])
    })

    it('leaves every other one-shot container alone: no join, no start, no registry write', async function () {
        const { calls, recordContainer } = fakeDocker(both)
        await recordContainer({ ...e2eContext('dogecoin'), module: XChainService.XCHAIN_ENCODER }, CONTAINER_ID)
        expect(calls).to.deep.equal([])
    })

    it('creates the e2e container stopped, and every other container with docker run -d', function () {
        const base = {
            onlyExecution: true, environmentVariables: {}, containerPrefix: 'c', volumeArgs: [], ulimitArgs: [],
            memoryArgs: [], coin: 'dogecoin', network: 'regtest', envArgs: [], portArgs: [], dockerCmdArgs: null
        }
        const deps = { stopTimeoutArgs: () => [], buildHealthcheckArgs: () => [], getDockerNetwork, XChainService }
        const e2e = buildContainerRunArgs({ ...base, module: XChainService.XCHAIN_E2E_TEST }, deps)
        expect(e2e.slice(0, 2)).to.deep.equal(['create', '--init'])
        const other = buildContainerRunArgs({ ...base, module: XChainService.XCHAIN_ENCODER }, deps)
        expect(other.slice(0, 3)).to.deep.equal(['run', '-d', '--init'])
    })
})
