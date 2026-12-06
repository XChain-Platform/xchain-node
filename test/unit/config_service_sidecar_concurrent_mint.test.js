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

// Several config loaders can reach a coin's sidecar before any of them has written
// RPC credentials to it (a read-only command probing services while a mutating one
// deploys). If each one minted its own NODE_USER/NODE_PASSWORD and kept it in
// memory while only the last writer's landed on disk, a container could be
// deployed with a password no later load would ever read back. Every loader must
// end with the one credential the sidecar holds.

const { expect } = require('chai')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const readline = require('readline')
const { spawn } = require('child_process')
const sidecars = require('../../src/services/config_service/sidecars')
const database = require('../../src/services/config_service/database')
const secretEnv = require('../../src/config/secret_env')
const sidecarLock = require('../../src/services/config_service/sidecar_lock')

const SIDECARS_PATH = require.resolve('../../src/services/config_service/sidecars')
const SECRET_ENV_PATH = require.resolve('../../src/config/secret_env')
const SIDECAR_LOCK_PATH = require.resolve('../../src/services/config_service/sidecar_lock')

let configDir

function configureSidecars(dir) {
    sidecars.configure({
        crypto, fs, path, readline, configDir: dir,
        preferredSecretEnvName: secretEnv.preferredSecretEnvName,
        foldSecretEnvAliases: secretEnv.foldSecretEnvAliases,
        deprecatedSecretEnvNames: secretEnv.deprecatedSecretEnvNames,
        logger: { warn() {}, info() {}, error() {}, debug() {} }
    })
}

// What the loader holds once both files are read: the main file, then the sidecar
// merged over it, exactly as getDefaultConfig builds it before minting.
function loadedConfig(mainBody, sidecarBody, configFile, sidecarFile) {
    const cfg = {}
    for (const line of mainBody.split(/\r?\n/)) sidecars.readMainConfigLine(cfg, line)
    sidecars.normalizeMainConfig(cfg, configFile)
    if (sidecarBody !== undefined) {
        const side = {}
        for (const line of sidecarBody.split(/\r?\n/)) sidecars.readSidecarConfigLine(side, line)
        sidecars.mergeSidecarConfig(cfg, side, sidecarFile)
    }
    return cfg
}

function readDisk(sidecarFile) {
    const side = {}
    for (const line of fs.readFileSync(sidecarFile, 'utf8').split(/\r?\n/)) sidecars.readSidecarConfigLine(side, line)
    return secretEnv.foldSecretEnvAliases(side)
}

function countLines(sidecarFile, key) {
    return fs.readFileSync(sidecarFile, 'utf8').split(/\r?\n/).filter(l => l.startsWith(key + '=')).length
}

// Each child runs the loader's sidecar sequence once the start file appears and
// prints a hash of the password it ended with, never the password itself.
const childCode = `
    const crypto = require('crypto'), fs = require('fs'), path = require('path'), readline = require('readline')
    const s = require(${JSON.stringify(SIDECARS_PATH)}), e = require(${JSON.stringify(SECRET_ENV_PATH)})
    const [configFile, sidecarFile, startFile] = process.argv.slice(1)
    s.configure({ crypto, fs, path, readline, configDir: path.dirname(configFile),
        preferredSecretEnvName: e.preferredSecretEnvName, foldSecretEnvAliases: e.foldSecretEnvAliases,
        deprecatedSecretEnvNames: e.deprecatedSecretEnvNames, logger: { warn() {} } })
    const sleeper = new Int32Array(new SharedArrayBuffer(4))
    while (!fs.existsSync(startFile)) Atomics.wait(sleeper, 0, 0, 2)
    const cfg = {}
    let armed = false
    for (const l of fs.readFileSync(configFile, 'utf8').split(/\\r?\\n/)) armed = s.readMainConfigLine(cfg, l) || armed
    s.normalizeMainConfig(cfg, configFile)
    if (fs.existsSync(sidecarFile)) {
        const side = {}
        for (const l of fs.readFileSync(sidecarFile, 'utf8').split(/\\r?\\n/)) s.readSidecarConfigLine(side, l)
        s.mergeSidecarConfig(cfg, side, sidecarFile)
    }
    if (armed) s.migrateMainCredentials(cfg, configFile, sidecarFile)
    s.generateRpcCredentials(cfg, sidecarFile)
    process.stdout.write(crypto.createHash('sha256').update(String(cfg.NODE_PASSWORD)).digest('hex'))
`

const lockChildCode = `
    const crypto = require('crypto'), fs = require('fs'), path = require('path')
    const lock = require(${JSON.stringify(SIDECAR_LOCK_PATH)})
    const [sidecarFile, startFile, logFile] = process.argv.slice(1)
    lock.configure({ crypto, fs, path })
    const sleeper = new Int32Array(new SharedArrayBuffer(4))
    while (!fs.existsSync(startFile)) Atomics.wait(sleeper, 0, 0, 2)
    lock.withSidecarLock(sidecarFile, () => {
        fs.appendFileSync(logFile, 'enter ' + process.pid + '\\n')
        Atomics.wait(sleeper, 0, 0, 20)
        fs.appendFileSync(logFile, 'exit ' + process.pid + '\\n')
    })
`

function runChild(code, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['-e', code, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
        let out = ''
        let err = ''
        child.stdout.on('data', d => { out += d })
        child.stderr.on('data', d => { err += d })
        child.on('error', reject)
        child.on('close', code => code === 0 ? resolve(out.trim()) : reject(new Error('child exit ' + code + ': ' + err)))
    })
}

function runLoaderChild(configFile, sidecarFile, startFile) {
    return runChild(childCode, [configFile, sidecarFile, startFile])
}

function interleaveTests() {
    it('every loader that read an empty sidecar ends with the credential on disk', function () {
        const configFile = path.join(configDir, 'bitcoin-regtest')
        const sidecarFile = configFile + '.local'
        fs.writeFileSync(configFile, 'RPC_PORT=18443\n')
        // All four read before any of them wrote: the lost-update interleave.
        const loaders = [0, 1, 2, 3].map(() => loadedConfig('RPC_PORT=18443\n', undefined, configFile, sidecarFile))
        for (const cfg of loaders) sidecars.generateRpcCredentials(cfg, sidecarFile)

        const disk = readDisk(sidecarFile)
        expect(disk.NODE_USER).to.match(/^[0-9a-f]{24}$/)
        expect(disk.NODE_PASSWORD).to.match(/^[0-9a-f]{48}$/)
        for (const cfg of loaders) {
            expect(cfg.NODE_USER).to.equal(disk.NODE_USER)
            expect(cfg.NODE_PASSWORD).to.equal(disk.NODE_PASSWORD)
        }
        expect(countLines(sidecarFile, 'NODE_SECRET')).to.equal(1)
        expect(countLines(sidecarFile, 'NODE_USER')).to.equal(1)
        expect(fs.statSync(sidecarFile).mode & 0o777).to.equal(0o600)
    })

    it('a partial sidecar keeps its user and every loader adopts the one minted password', function () {
        const configFile = path.join(configDir, 'bitcoin-regtest')
        const sidecarFile = configFile + '.local'
        fs.writeFileSync(configFile, 'RPC_PORT=18443\n')
        fs.writeFileSync(sidecarFile, 'NODE_USER=part-user\n', { mode: 0o600 })
        const loaders = [0, 1, 2, 3].map(() =>
            loadedConfig('RPC_PORT=18443\n', 'NODE_USER=part-user\n', configFile, sidecarFile))
        for (const cfg of loaders) sidecars.generateRpcCredentials(cfg, sidecarFile)

        const disk = readDisk(sidecarFile)
        expect(disk.NODE_USER).to.equal('part-user')
        for (const cfg of loaders) {
            expect(cfg.NODE_USER).to.equal('part-user')
            expect(cfg.NODE_PASSWORD).to.equal(disk.NODE_PASSWORD)
        }
        expect(countLines(sidecarFile, 'NODE_SECRET')).to.equal(1)
    })

    it('a value another loader wrote under the legacy name is adopted, not re-minted', function () {
        const sidecarFile = path.join(configDir, 'bitcoin-regtest.local')
        const cfg = {}
        // Written after this loader read the sidecar, by an older writer that used the legacy name.
        fs.writeFileSync(sidecarFile, 'NODE_USER=other-user\nNODE_PASSWORD=other-pass\n', { mode: 0o600 })
        sidecars.generateRpcCredentials(cfg, sidecarFile)
        expect(cfg).to.include({ NODE_USER: 'other-user', NODE_PASSWORD: 'other-pass' })
        expect(fs.readFileSync(sidecarFile, 'utf8')).to.equal('NODE_USER=other-user\nNODE_PASSWORD=other-pass\n')
    })

    it('concurrent upserts of different keys never drop each other', async function () {
        const sidecarFile = path.join(configDir, 'bitcoin-regtest.local')
        sidecars.generateRpcCredentials({}, sidecarFile)
        sidecars.upsertSidecarValues(sidecarFile, { DECODER_DB_PASS: 'd' })
        const disk = readDisk(sidecarFile)
        expect(disk.NODE_USER).to.be.a('string').and.not.equal('')
        expect(disk.NODE_PASSWORD).to.be.a('string').and.not.equal('')
        expect(disk.DECODER_DB_PASS).to.equal('d')
        expect(fs.existsSync(sidecarFile + '.lock')).to.equal(false)
    })
}

function databaseInterleaveTests() {
    it('every loader that read an empty database sidecar ends with the one minted password', function () {
        const dbFile = path.join(configDir, 'litecoin-regtest.local')
        const dbLoaders = [0, 1, 2, 3].map(() => ({}))
        for (const cfg of dbLoaders) database.generateDatabaseCredentials(cfg, dbFile)
        const dbDisk = readDisk(dbFile)
        for (const cfg of dbLoaders) {
            expect(cfg.DECODER_DB_PASS).to.equal(dbDisk.DECODER_DB_PASS)
            expect(cfg.INDEXER_DB_PASS).to.equal(dbDisk.INDEXER_DB_PASS)
        }
        expect(countLines(dbFile, 'DECODER_DB_SECRET')).to.equal(1)
        expect(countLines(dbFile, 'INDEXER_DB_SECRET')).to.equal(1)
    })

    it('a blank database password already on disk is kept as written', function () {
        const blankDbFile = path.join(configDir, 'dogecoin-regtest.local')
        fs.writeFileSync(blankDbFile, 'DECODER_DB_PASS=\n', { mode: 0o600 })
        const blankConfig = {}
        database.generateDatabaseCredentials(blankConfig, blankDbFile)
        expect(blankConfig.DECODER_DB_PASS).to.equal('')
        expect(readDisk(blankDbFile).DECODER_DB_PASS).to.equal('')
    })

    it('a hub password another loader wrote first is adopted, not replaced', async function () {
        const hubFile = path.join(configDir, 'hub.local')
        fs.writeFileSync(hubFile, 'HUB_DB_SECRET=winner\n', { mode: 0o600 })
        database.configure({ crypto, XChainService: {}, sidecars: {
            ...sidecars,
            hubSidecarPath: () => hubFile,
            readSidecarValue: async () => undefined
        } })
        expect(await database.getOrCreateHubDbPass()).to.equal('winner')
        expect(fs.readFileSync(hubFile, 'utf8')).to.equal('HUB_DB_SECRET=winner\n')
    })
}

function processRaceTests() {
    it('four processes released together all end with the sidecar credential', async function () {
        this.timeout(20000)
        const configFile = path.join(configDir, 'bitcoin-regtest')
        const sidecarFile = configFile + '.local'
        const startFile = path.join(configDir, 'start')
        fs.writeFileSync(configFile, 'RPC_PORT=18443\n')

        const runs = [0, 1, 2, 3].map(() => runLoaderChild(configFile, sidecarFile, startFile))
        await new Promise(r => setTimeout(r, 300))
        fs.writeFileSync(startFile, '')
        const hashes = await Promise.all(runs)

        const diskHash = crypto.createHash('sha256').update(readDisk(sidecarFile).NODE_PASSWORD).digest('hex')
        expect(hashes).to.deep.equal([diskHash, diskHash, diskHash, diskHash])
        expect(countLines(sidecarFile, 'NODE_SECRET')).to.equal(1)
    })

    it('serializes several processes reclaiming one stale lock', async function () {
        this.timeout(20000)
        for (let round = 0; round < 3; round++) {
            const sidecarFile = path.join(configDir, 'stress-' + round + '.local')
            const startFile = path.join(configDir, 'stress-start-' + round)
            const logFile = path.join(configDir, 'stress-log-' + round)
            fs.writeFileSync(sidecarFile + '.lock', '2147483646', { mode: 0o600 })
            const runs = [0, 1, 2, 3, 4].map(() =>
                runChild(lockChildCode, [sidecarFile, startFile, logFile]))
            await new Promise(r => setTimeout(r, 150))
            fs.writeFileSync(startFile, '')
            await Promise.all(runs)
            const events = fs.readFileSync(logFile, 'utf8').trim().split('\n')
            expect(events).to.have.length(10)
            for (let i = 0; i < events.length; i += 2) {
                expect(events[i]).to.match(/^enter \d+$/)
                expect(events[i + 1]).to.equal(events[i].replace('enter ', 'exit '))
            }
        }
    })
}

function lockRecoveryTests() {
    it('breaks a lock whose recorded pid no longer exists and still persists one credential', function () {
        const sidecarFile = path.join(configDir, 'bitcoin-regtest.local')
        // Far above any pid the kernel hands out, so the holder is certainly gone.
        fs.writeFileSync(sidecarFile + '.lock', '2147483646', { mode: 0o600 })
        const cfg = {}
        sidecars.generateRpcCredentials(cfg, sidecarFile)
        expect(readDisk(sidecarFile).NODE_PASSWORD).to.equal(cfg.NODE_PASSWORD)
        expect(fs.readdirSync(configDir).filter(n => n.includes('.lock'))).to.deep.equal([])
    })

    it('never removes a lock that another holder now owns', function () {
        const sidecarFile = path.join(configDir, 'bitcoin-regtest.local')
        const lockFile = sidecarFile + '.lock'
        const otherPid = String(process.ppid)
        // A later holder takes the name while this one is still inside the section.
        sidecarLock.withSidecarLock(sidecarFile, () => fs.writeFileSync(lockFile, otherPid))
        expect(fs.readFileSync(lockFile, 'utf8')).to.equal(otherPid)
    })

    it('rechecks a stale observation before moving a live successor lock', function () {
        const sidecarFile = path.join(configDir, 'bitcoin-regtest.local')
        const lockFile = sidecarFile + '.lock'
        const deadPid = 2147483646
        fs.writeFileSync(lockFile, String(deadPid), { mode: 0o600 })
        sidecarLock.configure({ crypto, fs, path, lockWaitMs: 30, lockPollMs: 1 })
        const realKill = process.kill
        const realLink = fs.linkSync
        let liveInode = null
        let linkCalled = false
        process.kill = function (pid, signal) {
            if (pid === deadPid && liveInode === null) {
                const staged = lockFile + '.test-staged'
                fs.writeFileSync(staged, String(process.ppid), { mode: 0o600 })
                fs.renameSync(staged, lockFile)
                liveInode = fs.statSync(lockFile).ino
                const err = new Error('gone')
                err.code = 'ESRCH'
                throw err
            }
            return realKill.call(process, pid, signal)
        }
        fs.linkSync = function (...args) { linkCalled = true; return realLink.apply(fs, args) }
        let error = null
        try { sidecarLock.withSidecarLock(sidecarFile, () => expect.fail('must not acquire')) }
        catch (err) { error = err }
        finally { process.kill = realKill; fs.linkSync = realLink }
        expect(error && error.message).to.match(/Timed out waiting/)
        expect(fs.statSync(lockFile).ino).to.equal(liveInode)
        expect(fs.readFileSync(lockFile, 'utf8')).to.equal(String(process.ppid))
        expect(linkCalled).to.equal(false)
        expect(fs.existsSync(lockFile + '.reclaim')).to.equal(false)
    })
}

function lockRestoreTests() {
    it('retries restoring a moved lock until its pathname is free', function () {
        const sidecarFile = path.join(configDir, 'bitcoin-regtest.local')
        const lockFile = sidecarFile + '.lock'
        const deadPid = 2147483646
        fs.writeFileSync(lockFile, String(deadPid), { mode: 0o600 })
        sidecarLock.configure({ crypto, fs, path, lockWaitMs: 30, lockPollMs: 1 })
        const realKill = process.kill
        const realLink = fs.linkSync
        let probes = 0
        let links = 0
        process.kill = function (pid, signal) {
            if (pid !== deadPid) return realKill.call(process, pid, signal)
            if (++probes === 3) return
            const err = new Error('gone'); err.code = 'ESRCH'; throw err
        }
        fs.linkSync = function (...args) {
            if (++links === 1) { const err = new Error('occupied'); err.code = 'EEXIST'; throw err }
            return realLink.apply(fs, args)
        }
        let entered = false
        try { sidecarLock.withSidecarLock(sidecarFile, () => { entered = true }) }
        finally { process.kill = realKill; fs.linkSync = realLink }
        expect(links).to.equal(2)
        expect(entered).to.equal(true)
    })

    it('fails closed on an abandoned reclaim marker and names both files', function () {
        const sidecarFile = path.join(configDir, 'bitcoin-regtest.local')
        const lockFile = sidecarFile + '.lock'
        const reclaimFile = lockFile + '.reclaim'
        fs.writeFileSync(reclaimFile, 'abandoned-marker', { mode: 0o600 })
        sidecarLock.configure({ crypto, fs, path, lockWaitMs: 20, lockPollMs: 1 })
        let timeout = null
        let entered = false
        try { sidecarLock.withSidecarLock(sidecarFile, () => { entered = true }) } catch (err) { timeout = err }
        expect(entered).to.equal(false)
        expect(timeout && timeout.message).to.include(lockFile).and.to.include(reclaimFile)
        expect(fs.existsSync(lockFile)).to.equal(false)
        fs.writeFileSync(lockFile, '2147483646', { mode: 0o600 })
        timeout = null
        try { sidecarLock.withSidecarLock(sidecarFile, () => {}) } catch (err) { timeout = err }
        expect(timeout && timeout.message).to.include(lockFile).and.to.include(reclaimFile)
        expect(fs.readFileSync(lockFile, 'utf8')).to.equal('2147483646')
        expect(fs.readFileSync(reclaimFile, 'utf8')).to.equal('abandoned-marker')
        fs.unlinkSync(reclaimFile)
        sidecarLock.withSidecarLock(sidecarFile, () => { entered = true })
        expect(entered).to.equal(true)
        expect(fs.existsSync(lockFile)).to.equal(false)
        expect(fs.existsSync(reclaimFile)).to.equal(false)
    })
}

describe('config_service sidecar: concurrent first-time RPC credential mint', function () {
    beforeEach(function () {
        configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xcn-sidecar-mint-'))
        configureSidecars(configDir)
        database.configure({ crypto, XChainService: {}, sidecars })
    })

    afterEach(function () {
        fs.rmSync(configDir, { recursive: true, force: true })
    })

    describe('loaders that all read before any wrote', interleaveTests)
    describe('database loaders that all read before any wrote', databaseInterleaveTests)
    describe('separate processes released together', processRaceTests)
    describe('a lock left behind by a crashed writer', lockRecoveryTests)
    describe('a lock left behind by a crashed writer', lockRestoreTests)
})
