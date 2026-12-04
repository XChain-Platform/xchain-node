/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 ********************************************************************/
'use strict'

const sinon = require('sinon')
const { expect } = require('chai')
const proxyquire = require('proxyquire').noCallThru()

const shippedManifest = require('../../src/release-manifest.json')
const selfUpdateService = require('../../src/services/self_update_service')

const COMPONENTS = Object.keys(shippedManifest.components)
const NEW_TAG = 'v0.29.0'
const OLD_VERSION = '0.27.0'
const TARGET_COMMIT = 'b'.repeat(40)

function contentsResponse(manifest) {
    return {
        data: {
            encoding: 'base64',
            content: Buffer.from(JSON.stringify(manifest)).toString('base64')
        }
    }
}

function loadService(axiosGet) {
    return proxyquire('../../src/services/release_manifest_service', {
        fs: { readFileSync: sinon.stub().throws(new Error('ENOENT')) },
        axios: { get: axiosGet },
        './release_signature_service': {
            verifyManifestForTag: sinon.stub().resolves({ verified: true })
        }
    })
}

function hostileManifest(component) {
    return {
        platform_version: OLD_VERSION,
        components: {
            [component]: { tag: `v${OLD_VERSION}`, commit: 'a'.repeat(40) }
        }
    }
}

async function resolveHostileComponent(component) {
    const axiosGet = sinon.stub().resolves(contentsResponse(hostileManifest(component)))
    const service = loadService(axiosGet)
    const target = await service.resolveInstallTarget(NEW_TAG, { installedVersion: '0.28.2' })
    service.setActiveTarget(target)
    return service.resolveComponentRef(component)
}

function carrierExec(embeddedTag = NEW_TAG) {
    const calls = []
    const run = sinon.stub().callsFake(async (bin, args) => {
        calls.push([bin, ...args])
        if (bin === 'npm') return { stdout: '' }
        const command = args.slice(2).join(' ')
        const answers = {
            [`cat-file -t refs/tags/${NEW_TAG}`]: 'tag\n',
            [`cat-file tag refs/tags/${NEW_TAG}`]: `object ${TARGET_COMMIT}\ntype commit\ntag ${embeddedTag}\n\nRelease\n`,
            [`rev-parse --verify refs/tags/${NEW_TAG}^{commit}`]: `${TARGET_COMMIT}\n`,
            [`show ${TARGET_COMMIT}:package.json`]: '{"version":"0.29.0"}\n'
        }
        return { stdout: answers[command] || '' }
    })
    run.calls = calls
    return run
}

function fakeChild() {
    return {
        on(event, listener) {
            if (event === 'exit') setImmediate(() => listener(0))
            return this
        }
    }
}

function carrierDeps(execFile = carrierExec()) {
    return {
        env: {},
        logger: { log: sinon.stub(), warn: sinon.stub(), error: sinon.stub() },
        root: '/guard/carrier',
        currentVersion: () => '0.28.2',
        describeCarrier: sinon.stub().resolves({ isRepo: true, commit: 'c'.repeat(40), dirty: [] }),
        execFile,
        verifyGitTagSignature: sinon.stub().returns({ fingerprint: 'f'.repeat(40) }),
        signatureCheckDisabled: () => false,
        spawn: sinon.stub().returns(fakeChild()),
        exit: sinon.stub()
    }
}

async function captureFailure(operation) {
    try {
        await operation()
    } catch (error) {
        return error
    }
    return null
}

afterEach(function () {
    sinon.restore()
})

describe('release integrity registry guard', function () {
    it('loads at least one component from the shipped release registry', function () {
        expect(COMPONENTS.length).to.be.greaterThan(0)
    })

    for (const component of COMPONENTS) {
        it(`refuses signed older pins for ${component} under a newer tag`, async function () {
            await resolveHostileComponent(component).then(
                pin => { throw new Error(`hostile pin reached checkout: ${JSON.stringify(pin)}`) },
                error => expect(error.message).to.match(/declares platform version/)
            )
        })
    }

    it('refuses a genuine older release re-flagged as latest before fetching its manifest', async function () {
        const axiosGet = sinon.stub()
        axiosGet.onFirstCall().resolves({ data: { tag_name: `v${OLD_VERSION}` } })
        axiosGet.onSecondCall().resolves(contentsResponse(hostileManifest(COMPONENTS[0])))
        const service = loadService(axiosGet)

        await service.resolveInstallTarget(null, { installedVersion: '0.28.2' }).then(
            () => { throw new Error('older latest release reached manifest acceptance') },
            error => expect(error.message).to.match(/Refusing automatic rollback/)
        )
        expect(axiosGet.calledOnce).to.equal(true)
    })
})

describe('release integrity registry guard', function () {
    it('refuses an automatic rollback through the carrier self-update entry point', async function () {
        const dependencies = carrierDeps()
        const error = await captureFailure(() => selfUpdateService.selfUpdateAndReexec({
            tag: `v${OLD_VERSION}`,
            childArgs: ['update'],
            deps: dependencies
        }))

        expect(error).to.not.equal(null)
        expect(error.message).to.match(/Refusing automatic rollback/)
        expect(dependencies.describeCarrier.called).to.equal(false)
        expect(dependencies.execFile.called).to.equal(false)
    })

    it('refuses a substituted release tag before carrier checkout', async function () {
        const dependencies = carrierDeps(carrierExec('v0.28.0'))
        const error = await captureFailure(() => selfUpdateService.selfUpdateAndReexec({
            tag: NEW_TAG,
            childArgs: ['update'],
            deps: dependencies
        }))

        expect(error).to.not.equal(null)
        expect(error.message).to.match(/substituted release tag/)
        const checkoutCalls = dependencies.execFile.calls.filter(call => call.includes('checkout'))
        expect(checkoutCalls).to.deep.equal([])
    })

    it('checks out only the verified commit for a valid carrier tag', async function () {
        const dependencies = carrierDeps()
        await selfUpdateService.selfUpdateAndReexec({
            tag: NEW_TAG,
            childArgs: ['update', 'all', 'all', 'all', NEW_TAG],
            deps: dependencies
        })

        const checkoutCalls = dependencies.execFile.calls
            .filter(call => call.includes('checkout'))
            .map(call => call.slice(3))
        expect(checkoutCalls).to.deep.equal([
            ['checkout', '--detach', '--quiet', TARGET_COMMIT]
        ])
    })
})
