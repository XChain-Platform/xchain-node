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
 **********************************************************************
 * XChain Node - Bootstrap Service
 * Create and restore bootstrap files for XChain modules
 * Supported: xchain-utxo-tracker, xchain-decoder, xchain-indexer
 ********************************************************************/

let fs                    = require('fs')
const path                = require('path')
let zlib                  = require('zlib')
let { execFile, spawn }   = require('child_process')
const { promisify }       = require('util')
const { PassThrough }     = require('stream')
let execFileAsync         = promisify(execFile)

let { XChainService, EXTERNAL_DB } = require('../../config')
let { db } = require('../../state')
let { getDefaultConfig, getModuleDatabaseName, getUtxoTrackerVolumeName } = require('../config_service')
let { stopContainer, startContainer, getContainerStopSettings } = require('../docker_service')
const { stopModuleContainer } = require('../stop_budget_service')
let { getDatabaseContainerId, ensureDatabasePool, getExternalDbConfig, executeNativeMariaDbCommand } = require('../database_service')
let databaseService = require('../database_service')
const { dockerMariadbArgs, mariadbEnv } = require('../../utils/docker_mariadb')
const { configuredDatabaseName } = require('../../utils/module_database_name')
let {
    stageVerifiedArchive, ensureVerifiedInnerArchive,
    openVerifiedInnerArchive, listVerifiedArchiveMembers, readArchiveMemberByBasename
} = require('./archive_signing')
const { BootstrapIntegrityError } = require('./archive_signing')
let { assessNodeTipForRestore } = require('../bootstrap_node_tip_guard')
const trackerRestore = require('./tracker_restore')
let { readBootstrapArchiveMeta, parseBootstrapMeta, compareArchiveIdentity, BOOTSTRAP_META_MEMBER, META_MAX_BYTES } = require('../bootstrap_archive_meta')
let { startProgress, getWorkDir } = require('./workspace')
const { assertContainerHasHubSource } = require('../mainnet_hub_source')
const { getLogger } = require('../../observability/logger')
let logger = getLogger()

function configureDependencies(dependencies) {
    fs = dependencies.fs
    zlib = dependencies.zlib
    ;({ execFile, spawn } = dependencies.childProcess)
    execFileAsync = promisify(execFile)
    ;({ XChainService, EXTERNAL_DB } = dependencies.config)
    ;({ db } = dependencies.state)
    ;({ getDefaultConfig, getModuleDatabaseName, getUtxoTrackerVolumeName } = dependencies.configService)
    ;({ stopContainer, startContainer, getContainerStopSettings } = dependencies.dockerService)
    databaseService = dependencies.databaseService
    ;({ getDatabaseContainerId, ensureDatabasePool, getExternalDbConfig, executeNativeMariaDbCommand } = databaseService)
    ;({
        stageVerifiedArchive, ensureVerifiedInnerArchive,
        openVerifiedInnerArchive, listVerifiedArchiveMembers, readArchiveMemberByBasename
    } = dependencies.archiveSigning)
    ;({
        readBootstrapArchiveMeta, parseBootstrapMeta, compareArchiveIdentity,
        BOOTSTRAP_META_MEMBER, META_MAX_BYTES
    } = dependencies.archiveMeta)
    ;({ assessNodeTipForRestore } = dependencies.nodeTipGuard)
    ;({ startProgress, getWorkDir } = dependencies.workspace)
    trackerRestore.configureDependencies(dependencies)
    logger = dependencies.logger
}

class BootstrapNodeTipRefusedError extends Error {
    constructor(assessment) {
        const ibd = assessment.ibd ? ' in initial block download' : ''
        const position = Number.isFinite(assessment.nodeHeight) && Number.isFinite(assessment.archiveHeight)
            ? `The coin node is at ${assessment.nodeHeight}${ibd}, ${assessment.gap} blocks below the archive height ${assessment.archiveHeight}. `
            : ''
        super(
            `Bootstrap restore refused. ${position}` +
            'Nothing was stopped, wiped, or deleted. Wait for the node to pass the archive height and retry, ' +
            'or set XCHAIN_NODE_SKIP_NODE_TIP_GUARD=1 to restore anyway.'
        )
        this.name = 'BootstrapNodeTipRefusedError'
        this.assessment = assessment
    }
}

async function assertNodeTipAllowsRestore(coin, network, module, archivePath, nodeTip, archiveMeta) {
    const assessment = nodeTip || await assessNodeTipForRestore({ coin, network, module, archivePath, archiveMeta })
    if (assessment.refuse) throw new BootstrapNodeTipRefusedError(assessment)
    return assessment
}

async function restoreBootstrap(coin, network, module, fileName, options = {}) {
    switch (module) {
        case XChainService.XCHAIN_UTXO_TRACKER:
            return restoreBootstrapUtxoTracker(coin, network, fileName, options)
        case XChainService.XCHAIN_DECODER:
        case XChainService.XCHAIN_INDEXER:
            return restoreBootstrapMariaDb(coin, network, module, fileName, options)
        default:
            throw new Error(`Unsupported module for bootstrap restore: ${module}`)
    }
}

// Refuse an archive whose bootstrap.json names another module, coin or network than the restore target.
// Runs after the signature check, so the identity compared is authenticated, and before any extract, stop or wipe. The signature
// covers only the archive digest under one publisher key, so it proves who made the archive, not which slot it belongs to.
async function assertArchiveIdentity(archivePath, target, suppliedMembers) {
    let meta = await readBootstrapArchiveMeta(archivePath)
    let members = null
    if (!meta) {
        members = suppliedMembers === undefined
            ? await listVerifiedArchiveMembers(archivePath)
            : suppliedMembers
        const body = await readArchiveMemberByBasename(
            archivePath, members, BOOTSTRAP_META_MEMBER, META_MAX_BYTES)
        meta = parseBootstrapMeta(body)
    }
    if (!meta && members.some(member => path.basename(member) === BOOTSTRAP_META_MEMBER)) {
        throw new BootstrapIntegrityError(`Bootstrap archive ${archivePath} has bootstrap.json, but it is not readable format-1 metadata; its identity cannot be checked against the restore target. ` +
            'Refusing to restore; nothing was stopped or wiped. Use an updated xchain-node for a newer metadata format.')
    }
    const identity = compareArchiveIdentity(meta, target)
    const label = (id) => `${id.module} ${id.coin}/${id.network}`
    if (identity.status === 'mismatch') {
        const found = identity.mismatches.map(m => `${m.field} ${m.archive}`).join(', ')
        throw new BootstrapIntegrityError(
            `Bootstrap archive identity mismatch for ${archivePath}: the archive declares ${found} but the restore target is ${label(target)}. ` +
            'Refusing to restore; nothing was stopped or wiped.'
        )
    }
    // Only legacy archives with no metadata carry no identity: say it could not be checked, then restore as before.
    if (identity.status === 'unchecked') {
        logger.info(`Note: the bootstrap archive does not declare its ${identity.unchecked.join('/')}, so that part of its identity cannot be checked against ${label(target)}.`)
    }
    return { members, meta }
}
async function inspectAndExtractArchive(coin, network, module, archivePath, workDir, options, innerName, checksumName) {
    const staged = options.stagedArchive || await stageVerifiedArchive(archivePath, workDir)
    try {
        const identity = options.stagedArchive ? { members: staged.members } :
            await assertArchiveIdentity(staged.stagedPath, { module, coin, network })
        await ensureDatabasePool()
        await assertNodeTipAllowsRestore(coin, network, module, staged.stagedPath, options.nodeTip, identity.meta)
        const innerWorkDir = path.join(staged.stagingDir, 'inner')
        const inner = await ensureVerifiedInnerArchive(
            staged.stagedPath, innerWorkDir, innerName, checksumName, identity.members)
        const verifiedInner = await openVerifiedInnerArchive(inner.path, inner.sha256)
        const cleanupStaged = staged.cleanup
        staged.cleanup = () => {
            verifiedInner.close()
            cleanupStaged()
        }
        fs.rmSync(staged.stagedPath, { force: true })
        return {
            innerArchive: inner.path,
            innerArchiveFd: verifiedInner.fd,
            innerArchiveSize: verifiedInner.size,
            innerArchiveSha256: verifiedInner.sha256,
            staged
        }
    } catch (err) {
        staged.cleanup()
        throw err
    }
}

async function restoreBootstrapUtxoTracker(coin, network, fileName, options) {
    const context = await prepareTrackerRestore(coin, network, fileName, options)
    try {
        logger.info(`Stopping ${XChainService.XCHAIN_UTXO_TRACKER} container...`)
        // Stop with the service's budget, not docker's ten-second default; the volume is replaced next, so an unclean stop is reported, not refused.
        await stopModuleContainer(stopContainer, XChainService.XCHAIN_UTXO_TRACKER, coin, network, context.containerId, undefined, getContainerStopSettings)

        try {
            await trackerRestore.restoreTrackerVolume(context)
            logger.info('Bootstrap restore complete')
        } catch (err) {
            if (err.postWipe) {
                logger.info(
                    `[fatal] ${XChainService.XCHAIN_UTXO_TRACKER} bootstrap restore failed AFTER the LevelDB\n` +
                    `volume was wiped; the store is incomplete and the container has been left STOPPED so it\n` +
                    `cannot report a wiped store as caught up. Re-run the restore with\n` +
                    `XCHAIN_NODE_FORCE_BOOTSTRAP=1, or clear the volume and resync from scratch.`
                )
                throw err
            }
            logger.info(`Starting ${XChainService.XCHAIN_UTXO_TRACKER} container after the archive was refused...`)
            await startContainer(context.containerId)
            throw err
        }

        logger.info(`Starting ${XChainService.XCHAIN_UTXO_TRACKER} container...`)
        await startContainer(context.containerId)
        return true
    } finally {
        context.staged.cleanup()
    }
}

async function prepareTrackerRestore(coin, network, fileName, options) {
    const defaultConfig = await getDefaultConfig(XChainService.XCHAIN_UTXO_TRACKER, coin, network)
    const bootstrapDir  = defaultConfig["UTXO_TRACKER_BOOTSTRAP_VOLUME"]
    const archivePath   = path.join(bootstrapDir, fileName)
    // The shared helper applies NODE_PREFIX so the archive is unpacked into
    // the selected stack's volume.
    const volumeName    = getUtxoTrackerVolumeName(coin, network)
    const workDir       = getWorkDir(coin, network, `${XChainService.XCHAIN_UTXO_TRACKER}-restore`)

    if (!fs.existsSync(archivePath)) throw new Error(`Bootstrap file not found: ${archivePath}`)

    const verified = await inspectAndExtractArchive(
        coin, network, XChainService.XCHAIN_UTXO_TRACKER, archivePath, workDir, options,
        'data.tar.gz', 'data.sha256'
    )
    try {
        const containerId = await db.getModuleContainer(XChainService.XCHAIN_UTXO_TRACKER, coin, network)
        if (!containerId) {
            if (!db.isReady()) {
                throw new Error(`utxo-tracker container lookup failed: MariaDB connection pool is not initialized for ${coin}/${network}`)
            }
            throw new Error(`utxo-tracker container not found for ${coin}/${network} (DB pool is ready but no matching row in the modules table)`)
        }
        return { containerId, ...verified, volumeName, workDir }
    } catch (err) {
        verified.staged.cleanup()
        throw err
    }
}

async function startMariaService(context, module) {
    if (!context.serviceContainerId) return
    logger.info(`Starting ${module} container...`)
    await startContainer(context.serviceContainerId)
}

async function restoreBootstrapMariaDb(coin, network, module, fileName, options) {
    const context = await prepareMariaRestore(coin, network, module, fileName, options)
    try {
        try {
            await restoreMariaDatabase(context)
        } catch (err) {
            // Restart after a failure only while the database is untouched. Past the
            // DROP it is gone or partly imported, and the service would resume over
            // it, so it stays stopped, as restoreTrackerVolume leaves the tracker.
            if (err.postWipe) {
                logger.info(
                    `[fatal] ${module} bootstrap restore failed AFTER database ${context.dbName} was dropped;\n` +
                    `it is only partly re-imported and the container has been left STOPPED rather than\n` +
                    `restarted over it. Re-run the restore with XCHAIN_NODE_FORCE_BOOTSTRAP=1, or drop the\n` +
                    `database and start the service to resync from block 0.`
                )
                throw err
            }
            await startMariaService(context, module)
            throw err
        }
        await startMariaService(context, module)
        return true
    } finally {
        context.staged.cleanup()
    }
}

async function prepareMariaRestore(coin, network, module, fileName, options) {
    const { askMariadbRootPassword } = databaseService

    const defaultConfig = await getDefaultConfig(module, coin, network)
    const bootstrapDir  = module === XChainService.XCHAIN_DECODER
        ? defaultConfig["DECODER_BOOTSTRAP_VOLUME"]
        : defaultConfig["INDEXER_BOOTSTRAP_VOLUME"]
    const archivePath   = path.join(bootstrapDir, fileName)
    // Resolve before the service stop and the DROP, so an unsafe configured name touches nothing.
    const dbName        = configuredDatabaseName(module, defaultConfig, getModuleDatabaseName(module, coin, network))
    const workDir       = getWorkDir(coin, network, `${module}-restore`)

    if (!fs.existsSync(archivePath)) throw new Error(`Bootstrap file not found: ${archivePath}`)

    const verified = await inspectAndExtractArchive(
        coin, network, module, archivePath, workDir, options, 'dump.sql.gz', 'dump.sha256'
    )
    try {
        let dbContainerId = null
        let rootPassword  = null
        let externalCfg   = null

        if (EXTERNAL_DB) {
            externalCfg = await getExternalDbConfig()
        } else {
            dbContainerId = await getDatabaseContainerId()
            if (!dbContainerId) throw new Error('MariaDB container not found')
            rootPassword = await askMariadbRootPassword(coin, network)
        }

        // Stop the service that owns this DB so it isn't writing rows or holding
        // connections while we DROP and reimport (mirrors the utxo-tracker path,
        // which stops the tracker before clearing its volume). Only a confirmed
        // zero-row registry answer means "not installed"; a failed lookup aborts
        // the restore rather than wiping the DB under a running service.
        const serviceContainerId = await db.getModuleContainerStrict(module, coin, network)
        if (serviceContainerId) {
            // This container is started again below, so it is checked while nothing is stopped or dropped.
            await assertContainerHasHubSource({ module, coin, network }, serviceContainerId, { execFileAsync })
            logger.info(`Stopping ${module} container...`)
            await stopModuleContainer(stopContainer, module, coin, network, serviceContainerId, undefined, getContainerStopSettings)
        }

        return {
            dbContainerId, dbName, externalCfg, ...verified, module,
            rootPassword, serviceContainerId, staged: verified.staged, workDir
        }
    } catch (err) {
        verified.staged.cleanup()
        throw err
    }
}

async function restoreMariaDatabase(context) {
    let progress
    try {
        await recreateMariaDatabase(context)
        progress = await importMariaDump(context)
    } catch (err) {
        // Everything above runs from the DROP on (a failed DROP call may still
        // have dropped), so the database is no longer the one the service had.
        err.postWipe = true
        throw err
    }
    progress.stop(`${context.dbName} restored`)

    fs.rmSync(context.workDir, { recursive: true, force: true })
    logger.info('Bootstrap restore complete')

    return true
}

async function recreateMariaDatabase({ dbContainerId, dbName, externalCfg, rootPassword }) {
    logger.info(`Recreating database ${dbName}...`)
    if (EXTERNAL_DB) {
        // Driver-based path: DROP and CREATE as separate statements (the
        // mariadb driver rejects multi-statement strings unlike the CLI).
        await executeNativeMariaDbCommand(externalCfg, `DROP DATABASE IF EXISTS ${dbName}`)
        await executeNativeMariaDbCommand(externalCfg, `CREATE DATABASE ${dbName}`)
    } else {
        await execFileAsync(
            'docker', dockerMariadbArgs(dbContainerId, ['mariadb', '-u', 'root', '-e', `DROP DATABASE IF EXISTS ${dbName}; CREATE DATABASE ${dbName}`]),
            { env: mariadbEnv(rootPassword) }
        )
    }
}

// Streams the verified dump into the recreated database; returns the progress
// bar for the caller to close once the import has exited clean.
async function importMariaDump({ dbContainerId, dbName, externalCfg, innerArchiveFd, innerArchiveSize, rootPassword }) {
    const totalBytes = innerArchiveSize, progress = startProgress(`Restoring ${dbName}...`, innerArchiveSize)

    await new Promise((resolve, reject) => {
        const readStream  = fs.createReadStream(null, {
            fd: innerArchiveFd, autoClose: false, start: 0
        })
        const counter     = new PassThrough()
        const gunzip      = zlib.createGunzip()

        // For external (native) MariaDB, invoke the mariadb CLI directly
        // over TCP. The password travels via MYSQL_PWD env only, never argv.
        let mysqlProc
        let settled = false
        const fail = (err) => { if (!settled) { settled = true; reject(err) } }
        if (EXTERNAL_DB) {
            mysqlProc = spawn('mariadb',
                ['-h', externalCfg.host, '-P', String(externalCfg.port),
                 '-u', externalCfg.root_user, dbName],
                { stdio: ['pipe', 'inherit', 'pipe'], env: mariadbEnv(externalCfg.root_password) })
        } else {
            mysqlProc = spawn('docker', dockerMariadbArgs(dbContainerId, ['mariadb', '-u', 'root', dbName], { interactive: true }),
                { stdio: ['pipe', 'inherit', 'pipe'], env: mariadbEnv(rootPassword) })
        }

        counter.on('data', chunk => progress.update(chunk.length))
        for (const source of [readStream, gunzip, mysqlProc, mysqlProc.stdin]) source.on('error', fail)
        readStream.pipe(counter).pipe(gunzip).pipe(mysqlProc.stdin)
        mysqlProc.on('close', code => {
            if (settled) return; settled = true
            if (code === 0) resolve()
            else reject(new Error(`mariadb restore exited with code ${code}`))
        })
    })
    return progress
}

module.exports = {
    assertArchiveIdentity,
    BootstrapNodeTipRefusedError,
    configureDependencies,
    restoreBootstrap
}
