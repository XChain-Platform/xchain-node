'use strict'

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const sinon = require('sinon')
const { expect } = require('chai')

const guard = require('../../../src/services/bootstrap_node_tip_guard')
const { XChainService } = require('../../../src/config')

const DECODER = XChainService.XCHAIN_DECODER
const TRACKER = XChainService.XCHAIN_UTXO_TRACKER

describe('BootstrapNodeTipGuard', function () {
    describe('probeServiceCapability()', function () {
        it('retries the status probe and returns the first payload', async function () {
            const probe = sinon.stub()
            probe.onFirstCall().rejects(new Error('connection refused'))
            probe.onSecondCall().resolves({ status: 'healthy', node_catching_up: null })
            const payload = await guard.probeServiceCapability(DECODER, 'bitcoin', 'mainnet', {
                getModuleContainer: async () => 'cid', getDefaultConfig: async () => ({ DECODER_API_PORT: '3002' }),
                probeServiceStatus: probe, attempts: 3, delayMs: 1
            })
            expect(payload).to.deep.equal({ status: 'healthy', node_catching_up: null })
            expect(probe.callCount).to.equal(2)
            expect(probe.firstCall.args.slice(0, 2)).to.deep.equal(['cid', '3002'])
        })

        it('answers null when every attempt fails, when the port is unknown, or when the container is missing', async function () {
            const failing = sinon.stub().rejects(new Error('refused'))
            expect(await guard.probeServiceCapability(DECODER, 'bitcoin', 'mainnet', {
                getModuleContainer: async () => 'cid', getDefaultConfig: async () => ({ DECODER_API_PORT: '3002' }),
                probeServiceStatus: failing, attempts: 2, delayMs: 1
            })).to.equal(null)
            expect(failing.callCount).to.equal(2)
            expect(await guard.probeServiceCapability(DECODER, 'bitcoin', 'mainnet', {
                getModuleContainer: async () => 'cid', getDefaultConfig: async () => ({}), probeServiceStatus: failing, attempts: 1, delayMs: 1
            })).to.equal(null)
            expect(await guard.probeServiceCapability(DECODER, 'bitcoin', 'mainnet', {
                getModuleContainer: async () => null, getDefaultConfig: async () => ({ DECODER_API_PORT: '3002' }), probeServiceStatus: failing, attempts: 1, delayMs: 1
            })).to.equal(null)
        })
    })

    describe('readImageCatchUpCapability()', function () {
        it('checks the module source in its container and fails safe', async function () {
            const runner = sinon.stub().resolves({ stdout: '' })
            expect(await guard.readImageCatchUpCapability(DECODER, 'bitcoin', 'mainnet', {
                getModuleContainer: async () => 'decoder-id', runner
            })).to.equal(true)
            expect(runner.firstCall.args).to.deep.equal([
                'docker', ['exec', 'decoder-id', 'grep', '-rqs', 'node_catching_up', '/XChainDecoder/src']
            ])
            expect(await guard.readImageCatchUpCapability(TRACKER, 'bitcoin', 'mainnet', {
                getModuleContainer: async () => null, runner
            })).to.equal(false)
        })
    })
})

describe('BootstrapNodeTipGuard', function () {
    describe('version parsing', function () {
        it('accepts a leading v and ignores a suffix', function () {
            expect(guard.parseSemver('v0.16.0-rc.1')).to.deep.equal([0, 16, 0])
            expect(guard.parseSemver('0.15.5')).to.deep.equal([0, 15, 5])
            expect(guard.parseSemver('develop')).to.equal(null)
            expect(guard.versionAtLeast('0.16.0', [0, 16, 0])).to.equal(true)
            expect(guard.versionAtLeast('0.15.9', [0, 16, 0])).to.equal(false)
        })
    })
})
