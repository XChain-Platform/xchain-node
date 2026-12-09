'use strict'

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const zlib = require('zlib')
const { promisify } = require('util')
const sinon = require('sinon')
const { expect } = require('chai')
const proxyquire = require('proxyquire').noCallThru()

const FS_RESERVE_BYTES = 2 * 1024 * 1024 * 1024

function loadService() {
    return proxyquire('../../../src/services/bootstrap_service', {
        '../state': { db: {} },
        './config_service': { getDefaultConfig: sinon.stub(), getModuleDatabaseName: sinon.stub() },
        './docker_service': { stopContainer: sinon.stub(), startContainer: sinon.stub() },
        './database_service': { getDatabaseContainerId: sinon.stub(), ensureDatabasePool: sinon.stub() }
    })
}

function writeKeys(dir) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
    const privatePath = path.join(dir, 'private.pem')
    const publicPath = path.join(dir, 'public.pem')
    fs.writeFileSync(privatePath, privateKey.export({ type: 'pkcs8', format: 'pem' }))
    fs.writeFileSync(publicPath, publicKey.export({ type: 'spki', format: 'pem' }))
    return { privatePath, publicPath }
}

function loadArchiveSigning(execFileAsync) {
    const execFile = function () {}
    execFile[promisify.custom] = execFileAsync
    return proxyquire('../../../src/services/bootstrap_service/archive_signing', {
        'child_process': { execFile }
    })
}

let root, archivePath, workDir, keys, savedPublicKey

function registerArchiveStagingHooks() {
    beforeEach(function () {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'xchain-bootstrap-stage-'))
        const mountedDir = path.join(root, 'mounted')
        fs.mkdirSync(mountedDir)
        archivePath = path.join(mountedDir, 'latest.tgz')
        workDir = path.join(root, 'work', 'restore')
        fs.mkdirSync(path.dirname(workDir))
        fs.writeFileSync(archivePath, 'genuine signed archive bytes')
        keys = writeKeys(root)
        savedPublicKey = process.env.XCHAIN_NODE_BOOTSTRAP_PUBKEY
        process.env.XCHAIN_NODE_BOOTSTRAP_PUBKEY = keys.publicPath
    })

    afterEach(function () {
        if (savedPublicKey === undefined) delete process.env.XCHAIN_NODE_BOOTSTRAP_PUBKEY
        else process.env.XCHAIN_NODE_BOOTSTRAP_PUBKEY = savedPublicKey
        fs.rmSync(root, { recursive: true, force: true })
        sinon.restore()
    })
}

describe('bootstrap archive staging', function () {
    registerArchiveStagingHooks()

    it('keeps later reads bound to the bytes that passed signature verification', async function () {
        const service = loadService()
        await service.signBootstrapArchive(archivePath, keys.privatePath)

        const staged = await service.stageVerifiedArchive(archivePath, workDir)
        fs.writeFileSync(archivePath, 'forged archive with a matching embedded checksum')

        expect(fs.readFileSync(staged.stagedPath, 'utf8')).to.equal('genuine signed archive bytes')
        expect(path.dirname(staged.stagedPath)).to.not.equal(path.dirname(archivePath))
        expect(fs.statSync(path.dirname(staged.stagedPath)).mode & 0o777).to.equal(0o700)
        const stagingDir = path.dirname(staged.stagedPath)
        staged.cleanup()
        staged.cleanup()
        expect(fs.existsSync(stagingDir)).to.equal(false)
    })
})

describe('bootstrap archive staging', function () {
    registerArchiveStagingHooks()

    it('extracts the verified inner archive inside the private staging directory', async function () {
        const innerBytes = Buffer.from('verified inner bytes')
        const expected = crypto.createHash('sha256').update(innerBytes).digest('hex')
        const service = loadArchiveSigning(async (file, args) => {
            if (args[0] === 'tzf') return { stdout: 'dump.sql.gz\ndump.sha256\n' }
            if (args[0] === 'xzOf') return { stdout: `${expected}  dump.sql.gz\n` }
            if (args[0] === 'xzf') {
                const extractDir = args[args.indexOf('-C') + 1]
                fs.mkdirSync(extractDir, { recursive: true })
                fs.writeFileSync(path.join(extractDir, 'dump.sql.gz'), innerBytes)
                return { stdout: '' }
            }
            throw new Error('unexpected tar call')
        })
        await service.signBootstrapArchive(archivePath, keys.privatePath)
        const staged = await service.stageVerifiedArchive(archivePath, workDir)
        const privateInnerDir = path.join(staged.stagingDir, 'inner')
        try {
            const inner = await service.ensureVerifiedInnerArchive(
                staged.stagedPath, privateInnerDir, 'dump.sql.gz', 'dump.sha256')
            expect(inner.path.startsWith(staged.stagingDir + path.sep)).to.equal(true)
            expect(inner.path.startsWith(workDir + path.sep)).to.equal(false)
        } finally {
            staged.cleanup()
        }
    })
})

describe('bootstrap archive staging', function () {
    registerArchiveStagingHooks()

    it('keeps the verified inode open when a shared-parent writer replaces its path', async function () {
        const innerBytes = zlib.gzipSync('verified inner bytes')
        const expected = crypto.createHash('sha256').update(innerBytes).digest('hex')
        const service = loadArchiveSigning(async (file, args) => {
            if (args[0] === 'tzf') return { stdout: 'dump.sql.gz\ndump.sha256\n' }
            if (args[0] === 'xzOf') return { stdout: `${expected}  dump.sql.gz\n` }
            if (args[0] === 'xzf') {
                const extractDir = args[args.indexOf('-C') + 1]
                fs.mkdirSync(extractDir, { recursive: true })
                fs.writeFileSync(path.join(extractDir, 'dump.sql.gz'), innerBytes)
                return { stdout: '' }
            }
            throw new Error('unexpected tar call')
        })
        await service.signBootstrapArchive(archivePath, keys.privatePath)
        const staged = await service.stageVerifiedArchive(archivePath, workDir)
        const privateInnerDir = path.join(staged.stagingDir, 'inner')
        const inner = await service.ensureVerifiedInnerArchive(
            staged.stagedPath, privateInnerDir, 'dump.sql.gz', 'dump.sha256')
        const verified = await service.openVerifiedInnerArchive(inner.path, inner.sha256)
        try {
            const displaced = `${staged.stagingDir}.displaced`
            fs.renameSync(staged.stagingDir, displaced)
            fs.mkdirSync(privateInnerDir, { recursive: true })
            fs.writeFileSync(inner.path, zlib.gzipSync('forged replacement'))

            const chunks = []
            await new Promise((resolve, reject) => {
                fs.createReadStream(null, { fd: verified.fd, autoClose: false, start: 0 })
                    .on('data', chunk => chunks.push(chunk))
                    .on('end', resolve)
                    .on('error', reject)
            })
            expect(zlib.gunzipSync(Buffer.concat(chunks)).toString()).to.equal('verified inner bytes')
        } finally {
            verified.close()
            staged.cleanup()
        }
    })
})

describe('bootstrap archive staging', function () {
    registerArchiveStagingHooks()

    it('refuses changed bytes when the source is modified before staging', async function () {
        const service = loadService()
        await service.signBootstrapArchive(archivePath, keys.privatePath)
        fs.writeFileSync(archivePath, 'forged archive bytes')

        const err = await service.stageVerifiedArchive(archivePath, workDir).then(() => null, reason => reason)
        expect(err).to.not.equal(null)
        expect(err.name).to.equal('BootstrapIntegrityError')
        expect(err.message).to.match(/signature verification FAILED/)
    })

    it('reserves capacity for the staged copy and concurrent extraction', async function () {
        const sourceSize = fs.statSync(archivePath).size
        sinon.stub(fs, 'statfsSync').returns({ bavail: sourceSize + FS_RESERVE_BYTES, bsize: 1 })
        const copy = sinon.spy(fs.promises, 'copyFile')

        const err = await loadService().stageVerifiedArchive(archivePath, workDir)
            .then(() => null, reason => reason)

        expect(err).to.be.an('error')
        expect(err.message).to.match(/Not enough space/)
        expect(copy.called).to.equal(false)
    })
})

describe('bootstrap archive staging', function () {
    registerArchiveStagingHooks()

    it('removes only stale verified siblings before a new stage', async function () {
        const service = loadService()
        await service.signBootstrapArchive(archivePath, keys.privatePath)
        const stale = `${workDir}.verified-stale`
        const unrelated = `${workDir}.verification-stale`
        fs.mkdirSync(stale)
        fs.mkdirSync(unrelated)

        const staged = await service.stageVerifiedArchive(archivePath, workDir)

        expect(fs.existsSync(stale)).to.equal(false)
        expect(fs.existsSync(unrelated)).to.equal(true)
        staged.cleanup()
    })

    it('removes a partial work directory when tar extraction fails', async function () {
        const expected = crypto.createHash('sha256').update('inner').digest('hex')
        const archiveSigning = loadArchiveSigning(async (file, args) => {
            if (args[0] === 'tzf') return { stdout: 'dump.sql.gz\ndump.sha256\n' }
            if (args[0] === 'xzOf') return { stdout: `${expected}  dump.sql.gz\n` }
            fs.writeFileSync(path.join(workDir, 'partial'), 'partial')
            throw new Error('tar extraction failed')
        })

        const err = await archiveSigning.ensureVerifiedInnerArchive(
            archivePath, workDir, 'dump.sql.gz', 'dump.sha256'
        ).then(() => null, reason => reason)

        expect(err).to.be.an('error').with.property('message', 'tar extraction failed')
        expect(fs.existsSync(workDir)).to.equal(false)
    })
})
