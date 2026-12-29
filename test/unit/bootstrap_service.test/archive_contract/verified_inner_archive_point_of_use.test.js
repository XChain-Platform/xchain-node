'use strict'

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const fs = require('fs')
const os = require('os')
const path = require('path')
const zlib = require('zlib')
const crypto = require('crypto')
const childProcess = require('child_process')
const { EventEmitter } = require('events')
const { PassThrough, Writable } = require('stream')
const { pipeline } = require('stream/promises')
const { promisify } = require('util')
const sinon = require('sinon')
const { expect } = require('chai')
const proxyquire = require('proxyquire').noCallThru()

const realConfig = require('../../../../src/config')
const { XChainService } = realConfig
const rehearsal = require('../../../../src/cli/commands/bootstrap_restore_rehearsal')
const workspace = require('../../../../src/services/bootstrap_service/workspace')
const { configuredDatabaseName } = require('../../../../src/utils/module_database_name')
const { dockerMariadbArgs, mariadbEnv } = require('../../../../src/utils/docker_mariadb')

const COIN = 'bitcoin'
const NETWORK = 'mainnet'
const VERIFIED_PAYLOAD = 'verified payload bytes'
const FORGED_PAYLOAD = 'forged replacement bytes'
let root, bootstrapDir, tmpDir, keys, savedPublicKey, record, stubs

function realExecFileAsync(file, args, options) {
    return new Promise((resolve, reject) => {
        childProcess.execFile(file, args, options, (err, stdout, stderr) => {
            if (err) {
                err.stdout = stdout
                err.stderr = stderr
                reject(err)
                return
            }
            resolve({ stdout, stderr })
        })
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

// Build a real outer archive holding one gzip inner member and its checksum.
async function writeOuterArchive(root, bootstrapDir, innerName, checksumName) {
    const sourceDir = path.join(root, `source-${innerName}`)
    fs.mkdirSync(sourceDir)
    const innerBytes = zlib.gzipSync(VERIFIED_PAYLOAD)
    const sha = crypto.createHash('sha256').update(innerBytes).digest('hex')
    fs.writeFileSync(path.join(sourceDir, innerName), innerBytes)
    fs.writeFileSync(path.join(sourceDir, checksumName), `${sha}  ${innerName}\n`)
    const archivePath = path.join(bootstrapDir, 'archive.tgz')
    await realExecFileAsync('tar', ['czf', archivePath, '-C', sourceDir, innerName, checksumName],
        { env: { ...process.env, COPYFILE_DISABLE: '1' } })
    return archivePath
}

// Forward tar to the real binary and answer docker calls, recording each extraction directory as it is made.
function makeChildProcess(record) {
    const runCommand = async (file, args, options) => {
        record.calls.push({ file, args })
        if (file === 'tar') {
            if (args[0] === 'xzf') {
                const dir = args[args.indexOf('-C') + 1]
                record.extracts.push({
                    archive: args[1],
                    dir,
                    parentMode: fs.statSync(path.dirname(dir)).mode & 0o777
                })
            }
            return realExecFileAsync(file, args, options)
        }
        if (args.includes('{{json .Config.Env}}')) return { stdout: '["HUB_SEED_URLS=http://records.invalid"]', stderr: '' }
        if (file === 'docker' && args[0] === 'inspect') return { stdout: 'sha256:tracker-image\n', stderr: '' }
        return { stdout: '', stderr: '' }
    }
    const execFile = function (file, args, options, callback) {
        const done = typeof options === 'function' ? options : callback
        runCommand(file, args, typeof options === 'function' ? {} : options)
            .then(result => done && done(null, result.stdout, result.stderr), err => done && done(err))
    }
    execFile[promisify.custom] = runCommand
    const spawn = (file, args) => {
        const child = new EventEmitter()
        const chunks = []
        child.stderr = new PassThrough()
        child.stdin = new Writable({ write(chunk, encoding, done) { chunks.push(chunk); done() } })
        child.stdin.once('finish', () => setImmediate(() => child.emit('close', 0)))
        record.spawns.push({ file, args, bytes: () => Buffer.concat(chunks).toString() })
        return child
    }
    return { execFile, spawn }
}

// Move the private staging directory aside and plant forged bytes at the inner path the restore verified.
function replaceVerifiedPath(record, innerName, plantForgery = true) {
    expect(record.extracts, 'exactly one inner extraction before the swap').to.have.length(1)
    const extract = record.extracts[0]
    const stagingDir = path.dirname(extract.dir)
    const innerPath = path.join(extract.dir, innerName)
    fs.renameSync(stagingDir, `${stagingDir}.displaced`)
    if (plantForgery) {
        fs.mkdirSync(extract.dir, { recursive: true })
        fs.writeFileSync(innerPath, zlib.gzipSync(FORGED_PAYLOAD))
        expect(zlib.gunzipSync(fs.readFileSync(innerPath)).toString()).to.equal(FORGED_PAYLOAD)
    } else {
        expect(fs.existsSync(innerPath)).to.equal(false)
    }
    record.swapped = innerPath
}

function expectPrivateExtraction(record, workDir) {
    expect(record.extracts, 'one inner extraction').to.have.length(1)
    const { archive, dir, parentMode } = record.extracts[0]
    const stagingDir = path.dirname(dir)
    expect(path.basename(dir)).to.equal('inner')
    expect(path.dirname(stagingDir)).to.equal(path.dirname(workDir))
    expect(path.basename(stagingDir).startsWith(`${path.basename(workDir)}.verified-`)).to.equal(true)
    expect(archive).to.equal(path.join(stagingDir, 'archive.tgz'))
    expect(parentMode, 'staging directory mode at extraction').to.equal(0o700)
    expect(dir).to.not.equal(workDir)
    expect(dir.startsWith(workDir + path.sep)).to.equal(false)
    expect(fs.existsSync(stagingDir), 'staging directory removed after use').to.equal(false)
}

function loadService() {
    const config = { ...realConfig, tmpDir, EXTERNAL_DB: false }
    return proxyquire('../../../../src/services/bootstrap_service', {
        'child_process': makeChildProcess(record),
        '../config': config,
        '../state': { db: stubs.db },
        './config_service': stubs.configService,
        './docker_service': stubs.dockerService,
        './database_service': stubs.databaseService
    })
}

function setUpFixture() {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'xchain-inner-point-of-use-'))
    bootstrapDir = path.join(root, 'bootstrap')
    tmpDir = path.join(root, 'tmp')
    fs.mkdirSync(bootstrapDir)
    fs.mkdirSync(tmpDir)
    keys = writeKeys(root)
    savedPublicKey = process.env.XCHAIN_NODE_BOOTSTRAP_PUBKEY
    process.env.XCHAIN_NODE_BOOTSTRAP_PUBKEY = keys.publicPath
    record = { calls: [], extracts: [], spawns: [], swapped: null }
    stubs = {
        db: {
            getModuleContainer: sinon.stub().resolves('tracker-cid'),
            getModuleContainerStrict: sinon.stub().resolves('indexer-cid'),
            isReady: sinon.stub().returns(true)
        },
        configService: {
            getDefaultConfig: sinon.stub().resolves({
                UTXO_TRACKER_BOOTSTRAP_VOLUME: bootstrapDir,
                DECODER_BOOTSTRAP_VOLUME: bootstrapDir,
                INDEXER_BOOTSTRAP_VOLUME: bootstrapDir
            }),
            getModuleDatabaseName: sinon.stub().returns('xchain_btc_mainnet_indexer'),
            getUtxoTrackerVolumeName: sinon.stub().returns('xchain-utxo-tracker-bitcoin-mainnet-data')
        },
        dockerService: {
            stopContainer: sinon.stub().resolves(),
            startContainer: sinon.stub().resolves(),
            getContainerStopSettings: sinon.stub().resolves(null)
        },
        databaseService: {
            getDatabaseContainerId: sinon.stub().resolves('db-cid'),
            ensureDatabasePool: sinon.stub().resolves(),
            askMariadbRootPassword: sinon.stub().resolves('root-password')
        }
    }
}

function tearDownFixture() {
    if (savedPublicKey === undefined) delete process.env.XCHAIN_NODE_BOOTSTRAP_PUBKEY
    else process.env.XCHAIN_NODE_BOOTSTRAP_PUBKEY = savedPublicKey
    fs.rmSync(root, { recursive: true, force: true })
    sinon.restore()
}

function workDirFor(coin, network, module) {
    const workDir = workspace.getWorkDir(coin, network, module)
    expect(workDir.startsWith(tmpDir + path.sep)).to.equal(true)
    return workDir
}

async function prepareArchive(service, innerName, checksumName) {
    const archivePath = await writeOuterArchive(root, bootstrapDir, innerName, checksumName)
    await service.signBootstrapArchive(archivePath, keys.privatePath)
    return path.basename(archivePath)
}

function rehearsalDeps(service) {
    return {
        fs, path, zlib, pipeline,
        spawn: makeChildProcess(record).spawn,
        config: { ...realConfig, EXTERNAL_DB: false },
        bootstrap: service,
        assertArchiveIdentity: service.assertArchiveIdentity,
        getWorkDir: workspace.getWorkDir,
        database: stubs.databaseService,
        getDefaultConfig: stubs.configService.getDefaultConfig,
        getModuleDatabaseName: stubs.configService.getModuleDatabaseName,
        configuredDatabaseName, dockerMariadbArgs, mariadbEnv,
        execFileAsync: async (file, args) => ({
            stdout: args.includes('mariadb-show') ? '| Rows |\n| 3 |\n' : '', stderr: ''
        }),
        logger: { info() {}, warn() {}, error() {} }
    }
}

function registerPrivateExtractionTests() {
    it('restore extracts the inner dump into the private staging directory', async function () {
        const service = loadService()
        const fileName = await prepareArchive(service, 'dump.sql.gz', 'dump.sha256')
        const workDir = workDirFor(COIN, NETWORK, `${XChainService.XCHAIN_INDEXER}-restore`)

        await service.restoreBootstrap(COIN, NETWORK, XChainService.XCHAIN_INDEXER, fileName,
            { nodeTip: { refuse: false } })

        expectPrivateExtraction(record, workDir)
    })

    it('rehearsal extracts the inner dump into the private staging directory', async function () {
        const service = loadService()
        const fileName = await prepareArchive(service, 'dump.sql.gz', 'dump.sha256')
        stubs.configService.getDefaultConfig.resolves({ INDEXER_BOOTSTRAP_VOLUME: bootstrapDir })
        const workDir = workDirFor(COIN, NETWORK, `${XChainService.XCHAIN_INDEXER}-rehearsal`)

        expect(await rehearsal.rehearseBootstrapRestore(COIN, NETWORK, { file: fileName },
            rehearsalDeps(service))).to.equal(true)

        expectPrivateExtraction(record, workDir)
    })
}

function registerDatabaseSwapTests() {
    it('MariaDB import streams the verified dump after its path is replaced', async function () {
        const service = loadService()
        const fileName = await prepareArchive(service, 'dump.sql.gz', 'dump.sha256')
        stubs.databaseService.askMariadbRootPassword.callsFake(async () => {
            replaceVerifiedPath(record, 'dump.sql.gz')
            return 'root-password'
        })

        await service.restoreBootstrap(COIN, NETWORK, XChainService.XCHAIN_INDEXER, fileName,
            { nodeTip: { refuse: false } })

        expect(record.swapped, 'swap ran between verification and import').to.be.a('string')
        const imports = record.spawns.filter(call => call.args.includes('mariadb'))
        expect(imports).to.have.length(1)
        expect(imports[0].bytes()).to.equal(VERIFIED_PAYLOAD)
    })

    it('rehearsal import streams the verified dump after its path is replaced', async function () {
        const service = loadService()
        const fileName = await prepareArchive(service, 'dump.sql.gz', 'dump.sha256')
        stubs.configService.getDefaultConfig.resolves({ INDEXER_BOOTSTRAP_VOLUME: bootstrapDir })
        stubs.databaseService.askMariadbRootPassword.callsFake(async () => {
            replaceVerifiedPath(record, 'dump.sql.gz')
            return 'root-password'
        })

        expect(await rehearsal.rehearseBootstrapRestore(COIN, NETWORK, { file: fileName },
            rehearsalDeps(service))).to.equal(true)

        expect(record.swapped, 'swap ran between verification and import').to.be.a('string')
        const imports = record.spawns.filter(call => call.args.includes('xchain_restore_rehearsal'))
        expect(imports).to.have.length(1)
        expect(imports[0].bytes()).to.equal(VERIFIED_PAYLOAD)
    })
}

function registerTrackerSwapTests() {
    it('tracker extract streams the verified archive after its path is replaced', async function () {
        const service = loadService()
        const fileName = await prepareArchive(service, 'data.tar.gz', 'data.sha256')
        stubs.dockerService.stopContainer.callsFake(async () => {
            replaceVerifiedPath(record, 'data.tar.gz')
        })

        expect(await service.restoreBootstrap(COIN, NETWORK, XChainService.XCHAIN_UTXO_TRACKER, fileName,
            { nodeTip: { refuse: false } })).to.equal(true)

        expect(record.swapped, 'swap ran between verification and extract').to.be.a('string')
        const extracts = record.spawns.filter(call => call.args.includes('tar'))
        expect(extracts).to.have.length(1)
        expect(extracts[0].bytes()).to.equal(VERIFIED_PAYLOAD)
        expectPrivateExtraction(record, workDirFor(COIN, NETWORK, `${XChainService.XCHAIN_UTXO_TRACKER}-restore`))
    })

    it('tracker extract reads the verified archive after its path is removed', async function () {
        const service = loadService()
        const fileName = await prepareArchive(service, 'data.tar.gz', 'data.sha256')
        stubs.dockerService.stopContainer.callsFake(async () => {
            replaceVerifiedPath(record, 'data.tar.gz', false)
        })

        expect(await service.restoreBootstrap(COIN, NETWORK, XChainService.XCHAIN_UTXO_TRACKER, fileName,
            { nodeTip: { refuse: false } })).to.equal(true)

        expect(record.swapped).to.be.a('string')
        const extracts = record.spawns.filter(call => call.args.includes('tar'))
        expect(extracts).to.have.length(1)
        expect(extracts[0].bytes()).to.equal(VERIFIED_PAYLOAD)
    })
}

function defineVerifiedInnerArchiveSuite() {
    beforeEach(setUpFixture)
    afterEach(tearDownFixture)
    registerPrivateExtractionTests()
    registerDatabaseSwapTests()
    registerTrackerSwapTests()
}

describe('verified inner archive at the point of use', defineVerifiedInnerArchiveSuite)
