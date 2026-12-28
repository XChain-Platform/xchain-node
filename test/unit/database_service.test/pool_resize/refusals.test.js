'use strict'

// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every condition that must stop the pool resize before it touches any container.

const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const { expect } = require('chai')

const { resizePool } = require('../../../../src/services/database_service/pool_resize/resize')
const { FakeDocker, databaseContainer, writeBackups, DB, PASSWORD } = require('./helpers/fake_docker')

async function refuse(behavior, options = {}) {
    const docker = new FakeDocker(behavior)
    const lines = []
    const result = await resizePool(docker, {
        container: DB, size: '8G', backupDir: writeBackups(), log: (line) => lines.push(line), ...options
    })
    expect(result.ok, lines.join('\n')).to.equal(false)
    expect(docker.mutated(), JSON.stringify(docker.calls)).to.equal(false)
    expect(lines.join('\n')).to.not.include(PASSWORD)
    return result.refusals.join('\n')
}

function withDatabase(change) {
    const database = databaseContainer()
    change(database)
    return { database }
}

describe('db pool resize refusals: backup', function () {
    it('refuses when the backup directory does not exist', async function () {
        expect(await refuse({}, { backupDir: '/nonexistent-pool-backup' })).to.match(/backup/i)
    })

    it('refuses when one database has no dump', async function () {
        const backupDir = writeBackups({ names: ['XChain_Hub'] })
        expect(await refuse({}, { backupDir })).to.match(/no dump of XChain_BTC_Mainnet_Indexer/)
    })

    it('refuses a dump older than the limit', async function () {
        const backupDir = writeBackups({ ageMinutes: 180 })
        expect(await refuse({}, { backupDir })).to.match(/180 min old/)
    })

    it('refuses a dump that lacks the completion line', async function () {
        const backupDir = writeBackups({ complete: false })
        expect(await refuse({}, { backupDir })).to.match(/not a complete dump/)
    })

    it('refuses a dump that is not valid gzip', async function () {
        const backupDir = writeBackups()
        for (const name of fs.readdirSync(backupDir)) fs.writeFileSync(`${backupDir}/${name}`, 'broken')
        expect(await refuse({}, { backupDir })).to.match(/not a complete dump/)
    })

    it('refuses a dump whose header names another database', async function () {
        const backupDir = writeBackups({ headerName: 'XChain_Wrong' })
        expect(await refuse({}, { backupDir })).to.match(/header.*XChain_BTC_Mainnet_Indexer/)
    })

    it('refuses a fresh filename when the file modification time is old', async function () {
        const backupDir = writeBackups({ mtimeAgeMinutes: 180 })
        expect(await refuse({}, { backupDir })).to.match(/modification time.*180 min old/)
    })

    it('refuses a newest dump that is less than half the size of the previous dump', async function () {
        const backupDir = writeBackups({ bodyBytes: 10 })
        const previous = path.join(backupDir, 'XChain_BTC_Mainnet_Indexer.20260110T110000Z.sql.gz')
        const body = '-- Host: localhost    Database: XChain_BTC_Mainnet_Indexer\n' +
            'CREATE TABLE t (a INT);\n' + Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251)) +
            '\n-- Dump completed on 2026-01-10 11:00:00\n'
        fs.writeFileSync(previous, zlib.gzipSync(body))
        expect(await refuse({}, { backupDir })).to.match(/far smaller than the previous dump/)
    })
})

describe('db pool resize refusals: mounts, image and env', function () {
    it('refuses a datadir held in a docker volume', async function () {
        const behavior = withDatabase((c) => { c.Mounts = [{ Type: 'volume', Name: 'abc', Destination: '/var/lib/mysql', RW: true }] })
        expect(await refuse(behavior)).to.match(/mount/)
    })

    it('refuses a second mount beside the datadir', async function () {
        const behavior = withDatabase((c) => { c.Mounts.push({ Type: 'volume', Name: 'x', Destination: '/backups', RW: true }) })
        expect(await refuse(behavior)).to.match(/mount/)
    })

    it('refuses when the image tag no longer names the running image', async function () {
        expect(await refuse({ tagImageId: 'sha256:' + '1'.repeat(64) })).to.match(/image/)
    })

    it('refuses a container with no root password in its env', async function () {
        const behavior = withDatabase((c) => { c.Config.Env = ['PATH=/usr/bin'] })
        expect(await refuse(behavior)).to.match(/env/)
    })

    it('refuses when the env root password does not authenticate', async function () {
        expect(await refuse({ realPassword: 'something-else' })).to.match(/env/)
    })

    it('refuses a container docker would delete on stop', async function () {
        const behavior = withDatabase((c) => { c.HostConfig.AutoRemove = true })
        expect(await refuse(behavior)).to.match(/AutoRemove/)
    })

    it('refuses a container that is not running', async function () {
        const behavior = withDatabase((c) => { c.State = { Status: 'exited', Running: false, ExitCode: 0 } })
        expect(await refuse(behavior)).to.match(/not running/)
    })

    it('refuses when the container does not exist', async function () {
        expect(await refuse({}, { container: 'absent-database' })).to.match(/no container/i)
    })
})

describe('db pool resize refusals: the replacement, checked before anything stops', function () {
    for (const [title, behavior, reason] of [
        ['cannot be created', { createFails: true }, /create refused/],
        ['differs in image', { newImageId: 'sha256:' + '2'.repeat(64) }, /Image/],
        ['differs in mounts', { newMounts: [{ Type: 'volume', Name: 'x', Destination: '/var/lib/mysql', RW: true }] }, /Mounts/],
        ['differs in env', { newEnv: ['PATH=/usr/bin'] }, /Config\.Env/]
    ]) {
        it('refuses, stopping nothing, when the replacement ' + title, async function () {
            const docker = new FakeDocker(behavior)
            const result = await resizePool(docker, { container: DB, size: '8G', backupDir: writeBackups(), log: () => {} })
            expect(result.ok).to.equal(false)
            expect(result.refusals.join(' ')).to.match(reason)
            expect(docker.did('stop', DB)).to.equal(false)
            expect(docker.calls.filter((c) => c[0] === 'stop' && !c[1].includes('resize'))).to.deep.equal([])
            expect(docker.find(DB)).to.equal(docker.original)
        })
    }
})

describe('db pool resize refusals: size, memory and clients', function () {
    it('refuses a malformed size instead of substituting a default', async function () {
        expect(await refuse({}, { size: '8GB' })).to.match(/size/)
    })

    it('refuses a size the host has no free memory for', async function () {
        expect(await refuse({ available: 6 * 1024 ** 3 })).to.match(/memory/)
    })

    it('refuses when free memory cannot be read', async function () {
        expect(await refuse({ available: null })).to.match(/memory/)
    })

    it('refuses a connection from an address no container holds', async function () {
        expect(await refuse({ connected: ['172.18.0.1'] })).to.match(/172\.18\.0\.1/)
    })

    it('refuses while a dump is running inside the database', async function () {
        expect(await refuse({ processes: ['mariadbd', 'mariadb-dump'] })).to.match(/mariadb-dump/)
    })

    it('refuses and names an unknown service configured for this database on a shared network', async function () {
        const docker = new FakeDocker({ connected: [] })
        docker.containers.push(require('./helpers/fake_docker').client(
            'custom-ledger-writer', '172.18.0.40', ['DECODER_DB_HOST=mariadb']))
        const lines = []
        const result = await resizePool(docker, {
            container: DB, size: '8G', backupDir: writeBackups(), log: line => lines.push(line)
        })
        expect(result.ok).to.equal(false)
        expect(result.refusals.join('\n')).to.match(/custom-ledger-writer/)
        expect(docker.mutated()).to.equal(false)
    })

    it('leaves alone the services that are handed the database settings and never open it', async function () {
        const docker = new FakeDocker()
        const result = await resizePool(docker, { container: DB, size: '8G', backupDir: writeBackups(), log: () => {} })
        expect(result.ok, result.refusals.join('\n')).to.equal(true)
        for (const service of ['utxo-tracker', 'encoder', 'regtest-miner']) {
            const name = docker.containers.find((c) => c.Name.endsWith('xchain-' + service)).Name.slice(1)
            expect(docker.did('stop', name), name).to.equal(false)
        }
    })

    it('still refuses one of those services when it holds a connection', async function () {
        expect(await refuse({ connected: ['172.18.0.14'] })).to.match(/xchain-encoder/)
    })

    it('refuses an unhandled non-default network endpoint field before mutation', async function () {
        const behavior = withDatabase((c) => { c.NetworkSettings.Networks['xchain-node'].FutureEndpointSetting = 'enabled' })
        expect(await refuse(behavior)).to.match(/FutureEndpointSetting/)
    })
})
