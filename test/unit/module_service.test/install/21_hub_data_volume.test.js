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
    sinon, expect, makeStubs, makeConfigServiceStub, loadModuleService, moduleSuite
} = require('../support/helpers')

const HUB_DATA_DESTINATION = '/XChainHub/data'

function captureHubCreates(stubs) {
    const runs = []
    stubs.execFile.callsFake((cmd, args, ...rest) => {
        const cb = typeof rest[0] === 'function' ? rest[0] : rest[1]
        if (args[0] === 'build') cb(null)
        else if (args[0] === 'run') {
            runs.push(args)
            cb(null, 'a'.repeat(64) + '\n')
        } else if (args[0] === 'inspect' && args.includes('{{json .Config.Env}}')) cb(null, '[]\n')
        else cb(null, '')
    })
    return runs
}

function volumeMounts(runArgs) {
    return runArgs.filter((arg, index) => runArgs[index - 1] === '-v')
}

moduleSuite('buildAndUp(): persistent hub data volume', function () {
    it('mounts the default-prefix volume for a standalone hub', async function () {
        const stubs = makeStubs()
        const runs = captureHubCreates(stubs)
        const service = loadModuleService(stubs)

        await service.buildAndUp('xchain-hub', null, null)

        expect(volumeMounts(runs[0])).to.include(`xchain-node-hub-data:${HUB_DATA_DESTINATION}`)
    })

    it('mounts the non-default-prefix volume for a validator hub', async function () {
        const stubs = makeStubs()
        const runs = captureHubCreates(stubs)
        const configService = makeConfigServiceStub({ NODE_PREFIX: 'xchain-fed' })
        configService.getDefaultConfig.resolves({
            HUB_PORT: 10000,
            HUB_CAPABILITY_CONFIG: '/validator/capabilities.json'
        })
        const service = loadModuleService(stubs, { NODE_PREFIX: 'xchain-fed' }, {
            './config_service': configService,
            './validator_service': {
                getCapabilityConfigMountDir: () => '/host/validator',
                getSignerMountDir: () => null,
                CAPS_CONTAINER_DIR: '/validator',
                SIGNER_CONTAINER_DIR: '/XChainHub/operator-signer'
            }
        })

        await service.buildAndUp('xchain-hub', null, null)

        expect(volumeMounts(runs[0])).to.include(`xchain-fed-hub-data:${HUB_DATA_DESTINATION}`)
        expect(volumeMounts(runs[0])).to.include('/host/validator:/validator:ro')
    })

    it('reuses the same named volume when an update replaces the hub container', async function () {
        const stubs = makeStubs()
        const runs = captureHubCreates(stubs)
        const service = loadModuleService(stubs)

        await service.buildAndUp('xchain-hub', null, null)
        await service.buildAndUp('xchain-hub', null, null, 'old-hub-id')

        expect(runs).to.have.length(2)
        expect(runs.map(args => volumeMounts(args).find(mount => mount.endsWith(`:${HUB_DATA_DESTINATION}`))))
            .to.deep.equal(['xchain-node-hub-data:/XChainHub/data', 'xchain-node-hub-data:/XChainHub/data'])
        expect(stubs.removeContainer.calledWith('old-hub-id')).to.equal(true)
    })
})
