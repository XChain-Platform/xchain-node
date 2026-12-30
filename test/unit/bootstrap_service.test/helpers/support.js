'use strict'

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const sinon      = require('sinon')
const { configStub } = require('../../../helpers/config_stub')
const { expect } = require('chai')
const proxyquire = require('proxyquire').noCallThru()
const { PassThrough } = require('stream')

const {
    makeSpawnProc,
    drainPassThrough,
    makeAutoSpawn,
    findSnapshotCall
} = require('./spawn_support')

const { XChainService, SEP, BOOTSTRAP_BASE_URL } = require('../../../../src/config')

const COIN    = 'bitcoin'
const NETWORK = 'mainnet'
const FAKE_CONTAINER_ID = 'a'.repeat(64)
const FAKE_DB_CONTAINER = 'b'.repeat(64)

function mariaBlocksDump(heights = [0], { indexer = false } = {}) {
    const columns = indexer
        ? ['  `id` bigint unsigned NOT NULL,', '  `block_index` bigint unsigned DEFAULT NULL,', '  `payload` text DEFAULT NULL,']
        : ['  `block_index` bigint unsigned NOT NULL,', '  `block_hash` varchar(128) NOT NULL,', '  `payload` text DEFAULT NULL,']
    const rows = heights.map((height, index) => indexer
        ? `(${index + 1},${height === null ? 'NULL' : height},NULL)`
        : `(${height},'hash-${height}',NULL)`)
    return [
        'CREATE TABLE `blocks` (',
        ...columns,
        `  PRIMARY KEY (\`${indexer ? 'id' : 'block_index'}\`)`,
        ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;',
        // Match mariadb-dump 10.11 and 11.8: VALUES ends its line, then one tuple per line.
        rows.length > 0 ? `INSERT INTO \`blocks\` VALUES\n${rows.join(',\n')};` : '',
        ''
    ].join('\n')
}

/** Make a fake axios streaming response */
function makeAxiosStreamResponse(statusCode = 200, contentLength = '1024') {
    const dataStream = new PassThrough()
    const response   = {
        status:  statusCode,
        headers: { 'content-length': contentLength },
        data:    dataStream
    }
    return { response, dataStream }
}

function makeFileSystemStubs() {
    const fakeWriteStream = new PassThrough()
    drainPassThrough(fakeWriteStream)

    const fakeReadStream = new PassThrough()
    drainPassThrough(fakeReadStream)

    // Default: createReadStream returns a stream that immediately ends
    const fsStub = {
        existsSync:         sinon.stub().returns(false),
        mkdirSync:          sinon.stub(),
        mkdtempSync:        sinon.stub().callsFake(prefix => `${prefix}test`),
        chmodSync:          sinon.stub(),
        openSync:           sinon.stub().returns(41),
        closeSync:          sinon.stub(),
        fstatSync:          sinon.stub().returns({ isFile: () => true, size: 1024 * 1024, uid: process.getuid ? process.getuid() : 0 }),
        statfsSync:         sinon.stub().returns({ bavail: Number.MAX_SAFE_INTEGER, bsize: 4096 }),
        rmSync:             sinon.stub(),
        accessSync:         sinon.stub(),
        createWriteStream:  sinon.stub().returns(fakeWriteStream),
        createReadStream:   sinon.stub().returns(fakeReadStream),
        constants:          { W_OK: 2, COPYFILE_EXCL: 1 },
        promises: {
            readdir:    sinon.stub().resolves(['file1.txt']),
            stat:       sinon.stub().resolves({ isFile: () => true, size: 1024 * 1024 }),
            copyFile:   sinon.stub().resolves(),
            writeFile:  sinon.stub().resolves(),
            readFile:   sinon.stub().resolves('abc123  data.tar.gz\n'),
        }
    }

    return { fsStub, fakeWriteStream, fakeReadStream }
}

function makeServiceStubs() {
    const dbStub = {
        getModuleContainer:  sinon.stub().resolves(FAKE_CONTAINER_ID),
        isReady:             sinon.stub().returns(true)
    }
    dbStub.getModuleContainerStrict = sinon.stub().callsFake((...args) => dbStub.getModuleContainer(...args))

    const axiosStub = sinon.stub()

    const execFileStub = sinon.stub().resolves({ stdout: '', stderr: '' })

    const zlibStub = {
        createGzip:   sinon.stub().callsFake(() => new PassThrough()),
        createGunzip: sinon.stub().callsFake(() => new PassThrough())
    }

    const configServiceStub = {
        getDefaultConfig: sinon.stub().resolves({
            UTXO_TRACKER_BOOTSTRAP_VOLUME: '/data/bitcoin/mainnet/xchain-utxo-tracker/bootstrap/',
            DECODER_BOOTSTRAP_VOLUME:      '/data/bitcoin/mainnet/xchain-decoder/bootstrap/',
            INDEXER_BOOTSTRAP_VOLUME:      '/data/bitcoin/mainnet/xchain-indexer/bootstrap/'
        }),
        getModuleDatabaseName: sinon.stub().returns('xchain_btc_mainnet_decoder'),
        // Mirrors ConfigService.getUtxoTrackerVolumeName's default-NODE_PREFIX
        // (unprefixed) shape; NODE_PREFIX-override behavior is covered in
        // ConfigService's own unit tests.
        getUtxoTrackerVolumeName: sinon.stub().callsFake((coin, net) => `xchain-utxo-tracker-${coin}-${net}-data`)
    }

    const dockerServiceStub = {
        stopContainer:  sinon.stub().resolves(),
        startContainer: sinon.stub().resolves(),
        // No stamp read: the stop budget falls to the service default (120 s for the tracker).
        getContainerStopSettings: sinon.stub().resolves(null)
    }

    const databaseServiceStub = {
        getDatabaseContainerId:       sinon.stub().resolves(FAKE_DB_CONTAINER),
        getDatabaseContainerPresence: sinon.stub().resolves('exists'),
        ensureDatabasePool:           sinon.stub().resolves(),
        askMariadbRootPassword:       sinon.stub().resolves('rootpass')
    }

    return {
        dbStub,
        axiosStub,
        execFileStub,
        zlibStub,
        configServiceStub,
        dockerServiceStub,
        databaseServiceStub
    }
}

function makeBootstrapPolicyStubs() {
    // The source health gate. These suites exercise create MECHANICS, so the
    // gate is stubbed open here; the gate's own policy (and the fact that
    // makeBootstrap consults it at all) is covered in BootstrapHealthGate.test.js.
    // The watermark is part of the gate's real return shape: the post-dump call needs
    // the pre-flight reading to bound the dump window, and the plumbing that carries
    // it between the two calls is BootstrapService's own.
    class BootstrapSourceUnhealthyError extends Error {
        constructor(label, reasons) {
            super(`Refusing to create a bootstrap from ${label}: ${reasons.join('; ')}`)
            this.name = 'BootstrapSourceUnhealthyError'
            this.reasons = reasons
        }
    }
    const healthGateStub = {
        assertBootstrapSourceHealthy: sinon.stub().resolves({
            skipped: false, reasons: [],
            watermark: { own: { events: 100, syncHalt: 50 }, upstream: null }
        }),
        BootstrapSourceUnhealthyError,
        gateSkipped: sinon.stub().returns(false),
        pendingSyncHaltReason: where => `${where} carries an xchain-sync halt_pending copy in sync_state`,
        pendingRewindReason: where => `${where} carries an xchain-sync pending_rewind record in sync_state`
    }

    // The reindex -> forced-republish ledger. Stubbed so a create in these
    // suites never touches the developer's real ~/.xchain-node; the ledger's own
    // rules live in BootstrapRepublishLedger.test.js.
    const republishLedgerStub = {
        recordBootstrapPublished: sinon.stub().returns(true)
    }

    // The encoder's scheduled-maintenance sentinel. Stubbed so a create in these
    // suites never shells out to `docker exec` against a real encoder; the
    // sentinel's own contents and failure handling live in
    // EncoderMaintenanceWindow.test.js.
    const encoderMaintenanceStub = {
        declareEncoderMaintenance: sinon.stub().resolves(true),
        clearEncoderMaintenance:   sinon.stub().resolves(true)
    }

    // The archive metadata member and the restore-time node tip guard. The
    // metadata writer is stubbed because these suites run on a fake fs; the
    // guard defaults to "unknown, do not refuse" so restore MECHANICS stay the
    // subject here. Both have their own suites (BootstrapArchiveMeta.test.js,
    // BootstrapNodeTipGuard.test.js).
    // The restore-time reader defaults to "no metadata" (a legacy archive), so the identity check passes through and restore
    // MECHANICS stay the subject; the comparison itself is the real one.
    const realArchiveMeta = require('../../../../src/services/bootstrap_archive_meta')
    const archiveMetaStub = {
        BOOTSTRAP_META_MEMBER: realArchiveMeta.BOOTSTRAP_META_MEMBER,
        META_MAX_BYTES: realArchiveMeta.META_MAX_BYTES,
        buildBootstrapMeta: realArchiveMeta.buildBootstrapMeta,
        writeBootstrapMeta: sinon.stub().resolves('bootstrap.json'),
        readBootstrapArchiveMeta: sinon.stub().resolves(null),
        parseBootstrapMeta: realArchiveMeta.parseBootstrapMeta,
        compareArchiveIdentity: realArchiveMeta.compareArchiveIdentity
    }
    const nodeTipGuardStub = {
        assessNodeTipForRestore: sinon.stub().resolves({ verdict: 'unknown', refuse: false, detail: 'not compared in this test' })
    }

    return {
        healthGateStub,
        republishLedgerStub,
        encoderMaintenanceStub,
        archiveMetaStub,
        nodeTipGuardStub
    }
}

function makeStubs(overrides = {}) {
    const { fsStub, fakeWriteStream, fakeReadStream } = makeFileSystemStubs()
    const serviceStubs = makeServiceStubs()
    const policyStubs = makeBootstrapPolicyStubs()

    return {
        healthGate:      policyStubs.healthGateStub,
        republishLedger: policyStubs.republishLedgerStub,
        encoderMaintenance: policyStubs.encoderMaintenanceStub,
        archiveMeta:     policyStubs.archiveMetaStub,
        nodeTipGuard:    policyStubs.nodeTipGuardStub,
        fs:             fsStub,
        db:             serviceStubs.dbStub,
        axios:          serviceStubs.axiosStub,
        execFile:       serviceStubs.execFileStub,
        zlib:           serviceStubs.zlibStub,
        configService:  serviceStubs.configServiceStub,
        dockerService:  serviceStubs.dockerServiceStub,
        databaseService: serviceStubs.databaseServiceStub,
        fakeWriteStream,
        fakeReadStream,
        ...overrides
    }
}

// Configure fs + execFile so ensureVerifiedInnerArchive sees a well-formed,
// signature-verified outer archive: `tar tzf` lists the two members,
// `tar xzOf <checksum>` returns the checksum the archive declares for the inner
// member, `tar xzf` performs the fresh extract, and createReadStream feeds the
// inner bytes to computeSha256. Set innerHashOverride to a different valid hash
// to model an archive whose declared checksum does not match its inner bytes.
function stubVerifiedInner(stubs, {
    archivePath,
    innerName = 'data.tar.gz',
    checksumName = 'data.sha256',
    innerBytes = Buffer.from('verified-archive-bytes'),
    initiallyPresent = false,
    innerHashOverride = null,
    manageExistsSync = true,
} = {}) {
    const crypto = require('crypto')
    const expectedHash = crypto.createHash('sha256').update(innerBytes).digest('hex')
    const declaredHash = innerHashOverride || expectedHash
    let extracted = initiallyPresent
    if (manageExistsSync) {
        stubs.fs.existsSync.callsFake(p => {
            p = String(p)
            if (/\.(pem|sig)$/.test(p)) return false
            if (archivePath && p === archivePath) return true
            if (p.includes('bootstrap-work')) return extracted
            return false
        })
    }
    stubs.fs.createReadStream.callsFake(() => {
        const s = new PassThrough()
        setImmediate(() => { s.emit('data', innerBytes); s.emit('end') })
        return s
    })
    stubs.execFile.callsFake((cmd, args) => {
        if (cmd === 'tar' && args[0] === 'tzf')  return Promise.resolve({ stdout: `${innerName}\n${checksumName}\n` })
        if (cmd === 'tar' && args[0] === 'xzOf') return Promise.resolve({ stdout: `${declaredHash}  ${innerName}\n` })
        if (cmd === 'tar' && args[0] === 'xzf')  { extracted = true; return Promise.resolve({ stdout: '' }) }
        if (cmd === 'docker' && args[0] === 'inspect') return Promise.resolve({ stdout: 'sha256:tracker-image\n' })
        return Promise.resolve({ stdout: '' })
    })
    return { expectedHash, declaredHash }
}

function makeExecFileCallback(stubs) {
    // execFile promisify shim: the module does `promisify(execFile)` at load
    // time. We intercept 'child_process' and supply our own stub for execFile.
    // To make promisify work transparently we wrap the stub in a callback form.
    return function(cmd, args, ...rest) {
        const cb = typeof rest[rest.length - 1] === 'function' ? rest[rest.length - 1] : null
        // The env of a container: by default an indexer with a complete hub source.
        const promise = args.includes('{{json .Config.Env}}')
            ? Promise.resolve({ stdout: JSON.stringify(stubs.containerEnv || ['HUB_SEED_URLS=http://records.invalid']) })
            : stubs.execFile(cmd, args)
        if (cb) {
            promise.then(r => cb(null, r || { stdout: '', stderr: '' })).catch(e => cb(e))
        }
        return promise
    }
}

function makeBootstrapOverrides(stubs, execFileCb) {
    // sinon stubs are plain functions, promisify uses util.promisify which
    // checks for [util.promisify.custom] or assumes last arg is cb.
    // We provide the cb-style wrapper above instead.
    return {
        'fs':             stubs.fs,
        'axios':          stubs.axios,
        'zlib':           stubs.zlib,
        'child_process':  {
            execFile: execFileCb,
            spawn:    stubs.spawn || sinon.stub()
        },
        '../state':               { db: stubs.db },
        '../config': configStub({
            XChainService,
            SEP,
            BOOTSTRAP_BASE_URL,
            tmpDir: '/tmp/xchain-test'
        }),
        './config_service':   {
            getDefaultConfig:         stubs.configService.getDefaultConfig,
            getModuleDatabaseName:    stubs.configService.getModuleDatabaseName,
            getUtxoTrackerVolumeName: stubs.configService.getUtxoTrackerVolumeName
        },
        './docker_service':    {
            stopContainer:  stubs.dockerService.stopContainer,
            startContainer: stubs.dockerService.startContainer,
            getContainerStopSettings: stubs.dockerService.getContainerStopSettings
        },
        './database_service': {
            getDatabaseContainerId:       stubs.databaseService.getDatabaseContainerId,
            getDatabaseContainerPresence: stubs.databaseService.getDatabaseContainerPresence,
            ensureDatabasePool:           stubs.databaseService.ensureDatabasePool,
            askMariadbRootPassword:       stubs.databaseService.askMariadbRootPassword
        },
        // The status probe is absent unless a suite sets one, so the tracker height reads null by default.
        './bootstrap_health_gate': {
            assertBootstrapSourceHealthy: stubs.healthGate.assertBootstrapSourceHealthy,
            BootstrapSourceUnhealthyError: stubs.healthGate.BootstrapSourceUnhealthyError,
            gateSkipped:                  stubs.healthGate.gateSkipped,
            pendingSyncHaltReason:        stubs.healthGate.pendingSyncHaltReason,
            pendingRewindReason:          stubs.healthGate.pendingRewindReason,
            probeServiceStatus:           stubs.healthGate.probeServiceStatus,
            MODULE_API_PORT_KEY:          stubs.healthGate.MODULE_API_PORT_KEY
        },
        './bootstrap_republish_ledger': {
            recordBootstrapPublished: stubs.republishLedger.recordBootstrapPublished
        },
        './encoder_maintenance_window': {
            declareEncoderMaintenance: stubs.encoderMaintenance.declareEncoderMaintenance,
            clearEncoderMaintenance:   stubs.encoderMaintenance.clearEncoderMaintenance
        },
        './bootstrap_archive_meta': {
            buildBootstrapMeta:       stubs.archiveMeta.buildBootstrapMeta,
            writeBootstrapMeta:       stubs.archiveMeta.writeBootstrapMeta,
            readBootstrapArchiveMeta: stubs.archiveMeta.readBootstrapArchiveMeta,
            parseBootstrapMeta:       stubs.archiveMeta.parseBootstrapMeta,
            compareArchiveIdentity:   stubs.archiveMeta.compareArchiveIdentity,
            BOOTSTRAP_META_MEMBER:    stubs.archiveMeta.BOOTSTRAP_META_MEMBER,
            META_MAX_BYTES:           stubs.archiveMeta.META_MAX_BYTES
        },
        './bootstrap_node_tip_guard': {
            assessNodeTipForRestore: stubs.nodeTipGuard.assessNodeTipForRestore
        }
    }
}

function loadBootstrapService(stubs) {
    const execFileCb = makeExecFileCallback(stubs)
    const service = proxyquire('../../../../src/services/bootstrap_service', makeBootstrapOverrides(stubs, execFileCb))
    service.resetBootstrapOutcomes()
    return service
}


module.exports = {
    sinon,
    expect,
    PassThrough,
    XChainService,
    COIN,
    NETWORK,
    FAKE_CONTAINER_ID,
    FAKE_DB_CONTAINER,
    mariaBlocksDump,
    makeSpawnProc,
    drainPassThrough,
    makeAutoSpawn,
    findSnapshotCall,
    makeAxiosStreamResponse,
    makeStubs,
    stubVerifiedInner,
    loadBootstrapService
}
