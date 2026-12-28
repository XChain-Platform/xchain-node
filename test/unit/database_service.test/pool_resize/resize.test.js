'use strict'

// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

// The order of the pool resize: writers, database, new container, and the way back.

const { expect } = require('chai')

const { resizePool } = require('../../../../src/services/database_service/pool_resize/resize')
const { FakeDocker, databaseContainer, client, writeBackups, DB, PASSWORD, IMAGE_ID } = require('./helpers/fake_docker')

const INDEXER = 'xchain-node-bitcoin-mainnet-xchain-indexer'
const SERVICE_HUB = 'custom-service-hub'
const TRACKER = 'xchain-node-bitcoin-mainnet-xchain-utxo-tracker'
const NODE = 'xchain-node-bitcoin-mainnet-node'

async function run(behavior = {}, options = {}) {
    const docker = new FakeDocker(behavior)
    const lines = []
    const result = await resizePool(docker, {
        container: DB, size: '8G', backupDir: writeBackups(), log: (line) => lines.push(line), ...options
    })
    return { docker, result, output: lines.join('\n') }
}

function position(docker, verb, name) {
    return docker.calls.findIndex((c) => c[0] === verb && c[1] === name)
}

function expectOldDatabaseBack(docker) {
    const db = docker.find(DB)
    expect(db).to.equal(docker.original)
    expect(db.State.Status).to.equal('running')
    expect(db.HostConfig.RestartPolicy.Name).to.equal('unless-stopped')
    expect(db.Config.Cmd).to.deep.equal(['--max-connections=500'])
    for (const name of [INDEXER, SERVICE_HUB]) expect(docker.find(name).State.Status, name).to.equal('running')
}

async function changesOnlyPoolSize() {
    const { docker, result, output } = await run()
    expect(result.ok, output).to.equal(true)
    const db = docker.find(DB)
    expect(db).to.not.equal(docker.original)
    expect(db.Config.Cmd).to.deep.equal(['--max-connections=500', '--innodb-buffer-pool-size=8G'])
    expect(db.Image).to.equal(IMAGE_ID)
    expect(db.Config.Env).to.deep.equal(docker.original.Config.Env)
    expect(db.HostConfig).to.deep.equal({ ...docker.original.HostConfig, RestartPolicy: { Name: 'unless-stopped', MaximumRetryCount: 0 } })
    expect(Object.keys(db.NetworkSettings.Networks)).to.deep.equal(['xchain-node', 'xchain-node-bitcoin-mainnet'])
    expect(docker.original.Name).to.match(/-pre-resize-/)
    expect(docker.original.State.Status).to.equal('exited')
    expect(docker.original.HostConfig.RestartPolicy.Name).to.equal('no')
}

async function stopsWritersAroundDatabase() {
    const { docker } = await run()
    for (const name of [INDEXER, SERVICE_HUB]) {
        expect(position(docker, 'stop', name), name).to.be.within(0, position(docker, 'stop', DB) - 1)
        expect(position(docker, 'start', name), name).to.be.above(position(docker, 'start', DB))
    }
}

describe('db pool resize: a successful run', function () {
    it('changes only the pool size and keeps the old container stopped', changesOnlyPoolSize)

    it('stops the writers before the database and starts them after it is ready', stopsWritersAroundDatabase)

    it('leaves coin nodes and containers that hold no database connection alone', async function () {
        const { docker } = await run()
        expect(docker.did('stop', NODE)).to.equal(false)
        expect(docker.did('stop', TRACKER)).to.equal(false)
    })

    it('never touches another stack that calls its own database by the same name', async function () {
        const docker = new FakeDocker()
        const foreign = client('other-xchain-indexer', '172.30.0.5')
        foreign.NetworkSettings.Networks = { other: { IPAddress: '172.30.0.5' } }
        docker.containers.push(foreign)
        const result = await resizePool(docker, { container: DB, size: '8G', backupDir: writeBackups(), log: () => {} })
        expect(result.ok).to.equal(true)
        expect(docker.did('stop', 'other-xchain-indexer')).to.equal(false)
        expect(docker.did('start', 'other-xchain-indexer')).to.equal(false)
    })

    it('never stops another stack on a shared network for an unrelated environment value', async function () {
        const docker = new FakeDocker()
        const foreign = client('other-stack-xchain-indexer', '172.18.0.41', ['UNRELATED=mariadb'])
        docker.containers.push(foreign)
        const result = await resizePool(docker, { container: DB, size: '8G', backupDir: writeBackups(), log: () => {} })
        expect(result.ok).to.equal(true)
        expect(docker.did('stop', foreign.Name.slice(1))).to.equal(false)
        expect(docker.did('start', foreign.Name.slice(1))).to.equal(false)
    })

    it('preserves gateway priority and leaves the assigned MAC address to the daemon', async function () {
        const database = databaseContainer()
        database.NetworkSettings.Networks['xchain-node'].MacAddress = '02:42:ac:12:00:03'
        database.NetworkSettings.Networks['xchain-node'].GwPriority = 7
        const { docker, result, output } = await run({ database })
        expect(result.ok, output).to.equal(true)
        const endpoint = docker.find(DB).NetworkSettings.Networks['xchain-node']
        expect(endpoint).to.include({ GwPriority: 7 })
        expect(endpoint).to.not.have.property('MacAddress')
    })

    it('accepts the daemon writing an unset flag as false for one create and null for the other', async function () {
        const database = databaseContainer()
        database.HostConfig.OomKillDisable = false
        const { result, output } = await run({ database, newHostConfig: { OomKillDisable: null } })
        expect(result.ok, output).to.equal(true)
    })

    it('does nothing when the running pool already has that size', async function () {
        const { docker, result, output } = await run({}, { size: '128M' })
        expect(result.ok, output).to.equal(true)
        expect(docker.mutated()).to.equal(false)
    })
})

describe('db pool resize: dry run', function () {
    it('prints the exact difference with env values masked and changes nothing', async function () {
        const { docker, result, output } = await run({}, { dryRun: true })
        expect(result.ok, output).to.equal(true)
        expect(docker.mutated()).to.equal(false)
        expect(output).to.include('+ --innodb-buffer-pool-size=8G')
        expect(output).to.include('MYSQL_ROOT_PASSWORD=****')
        expect(output).to.not.include(PASSWORD)
        expect(output).to.include(INDEXER)
    })
})

describe('db pool resize: stops that are not clean', function () {
    it('restarts the writers and leaves the database alone when a writer is killed', async function () {
        const { docker, result } = await run({ writerKilled: INDEXER })
        expect(result.ok).to.equal(false)
        expect(docker.did('stop', DB)).to.equal(false)
        expectOldDatabaseBack(docker)
    })

    it('treats a writer that exits 1 as a drain cut off, and leaves the database alone', async function () {
        const { docker, result } = await run({ exitCodes: { [INDEXER]: 1 } })
        expect(result.ok).to.equal(false)
        expect(docker.did('stop', DB)).to.equal(false)
        expectOldDatabaseBack(docker)
    })

    it('accepts a writer exit 1 when told to, and a SIGTERM exit 143 always', async function () {
        const behavior = { exitCodes: { [INDEXER]: 1, [SERVICE_HUB]: 143 } }
        const { result, output } = await run(behavior, { acceptWriterExit1: true })
        expect(result.ok, output).to.equal(true)
    })

    it('stops indexers before the hubs they read from', async function () {
        const { docker } = await run()
        expect(position(docker, 'stop', INDEXER)).to.be.below(position(docker, 'stop', SERVICE_HUB))
    })

    it('restarts the writers when a connection survives them', async function () {
        const { docker, result } = await run({ lingering: '172.18.0.13' })
        expect(result.ok).to.equal(false)
        expectOldDatabaseBack(docker)
    })

    it('restarts the old database and recreates nothing after an unclean shutdown', async function () {
        const { docker, result, output } = await run({ uncleanStop: true })
        expect(result.ok).to.equal(false)
        expect(output).to.match(/did not shut down cleanly/)
        expect(docker.did('rename', DB)).to.equal(false)
        expectOldDatabaseBack(docker)
    })

    it('routes a log transport error after database stop through rollback', async function () {
        const { docker, result, output } = await run({ logsFail: true })
        expect(result.ok).to.equal(false)
        expect(result.rolledBack, output).to.equal(true)
        expectOldDatabaseBack(docker)
    })
})

describe('db pool resize: rollback', function () {
    for (const [title, behavior] of [
        ['the new server is not ready in time', { newNeverReady: true }],
        ['the new server crash loops', { newCrashes: true }],
        ['the rename of the old container fails', { renameFails: true }]
    ]) {
        it(`restores the old container when ${title}`, async function () {
            const { docker, result, output } = await run(behavior)
            expect(result.ok, output).to.equal(false)
            expect(result.rolledBack, output).to.equal(true)
            expectOldDatabaseBack(docker)
        })
    }

    it('waits the full ten minutes before giving up on readiness', async function () {
        const started = new FakeDocker().now()
        const { docker } = await run({ newNeverReady: true })
        expect(docker.now() - started).to.be.at.least(600000)
    })

    it('never starts the old container while the new one still runs', async function () {
        const { docker, result, output } = await run({ newNeverReady: true, newWontStop: true })
        expect(result.ok).to.equal(false)
        expect(result.rolledBack).to.equal(false)
        expect(docker.original.State.Status).to.equal('exited')
        expect(docker.did('start', INDEXER)).to.equal(false)
        // Only the new container was ever started under the database name.
        expect(docker.calls.filter((c) => c[0] === 'start' && c[1] === DB)).to.have.length(1)
        expect(output).to.match(/MANUAL/)
    })
})
