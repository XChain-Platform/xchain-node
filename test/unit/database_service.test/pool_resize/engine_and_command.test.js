'use strict'

// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

// The parsing the docker engine does and the options the command hands the resize.

const fs = require('fs')
const os = require('os')
const path = require('path')
const { EventEmitter } = require('events')
const { expect } = require('chai')
const sinon = require('sinon')

const { parsePeers } = require('../../../../src/services/database_service/pool_resize/docker_engine')
const { runPoolResize } = require('../../../../src/cli/commands/db_pool_command')
const { acquireDatabaseMaintenanceLock } = require('../../../../src/services/database_service/pool_resize/maintenance_lock')

const row = (local, remote, state = '01') => `   0: ${local} ${remote} ${state} 00000000:00000000`

describe('db pool resize: connection table', function () {
    it('lists the peers of established connections to the server port only', function () {
        const table = [
            '  sl  local_address rem_address   st',
            row('030012AC:0CEA', '0A0012AC:B001'),
            row('0100007F:0CEA', '0100007F:B002'),
            row('030012AC:0CEA', '0B0012AC:B003', '06'),
            row('030012AC:C000', '0C0012AC:0CEA'),
            row('0000000000000000FFFF0000030012AC:0CEA', '0000000000000000FFFF00000D0012AC:B004'),
            row('00000000000000000000000001000000:0CEA', '00000000000000000000000001000000:B005')
        ].join('\n')
        expect(parsePeers(table)).to.deep.equal(['172.18.0.10', '172.18.0.13'])
    })

    it('reports a native IPv6 peer so it can never read as drained', function () {
        const address = '000080FE00000000FF005450C7B8FEFF'
        expect(parsePeers(row(address + ':0CEA', address + ':B001'))).to.deep.equal(['ipv6:' + address])
    })
})

describe('db pool resize: maintenance lock', function () {
    it('holds the lock in its own process group, out of reach of a signal to the command', async function () {
        const spawned = []
        const spawnProcess = (command, args, spawnOptions) => {
            const child = Object.assign(new EventEmitter(), {
                stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: { end: () => child.emit('exit', 0) }
            })
            spawned.push({ command, spawnOptions })
            setImmediate(() => child.stdout.emit('data', 'ready\n'))
            return child
        }
        const lockPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pool-lock-')), 'database.lock')
        const release = await acquireDatabaseMaintenanceLock({ lockPath, spawnProcess })
        await release()
        expect(spawned).to.have.length(1)
        expect(spawned[0].command).to.equal('flock')
        expect(spawned[0].spawnOptions).to.include({ detached: true })
    })
})

describe('db pool resize: command options', function () {
    const options = { size: '8G', backupMaxAgeMin: '120', readyTimeoutSec: '600' }
    const injected = (over = {}) => ({
        config: { EXTERNAL_DB: false, DB_MODULE_NAME: 'database' },
        getDockerContainerImageName: () => 'xchain-node-database',
        resizePool: sinon.stub().resolves({ ok: true }),
        acquireDatabaseMaintenanceLock: sinon.stub().resolves(sinon.stub()),
        ...over
    })

    it('targets this stack\'s database with a ten minute ready limit and a two hour backup limit', async function () {
        const deps = injected()
        expect(await runPoolResize(options, deps)).to.equal(0)
        expect(deps.resizePool.firstCall.args[1]).to.include({
            container: 'xchain-node-database', size: '8G', dryRun: false, readyTimeoutSec: 600, backupMaxAgeMinutes: 120
        })
        expect(deps.acquireDatabaseMaintenanceLock.calledOnce).to.equal(true)
        expect(deps.acquireDatabaseMaintenanceLock.firstCall.args[0]).to.include({ waitSeconds: 900 })
        expect(deps.acquireDatabaseMaintenanceLock.firstCall.args[0].lockPath).to.match(/database-maintenance\.lock$/)
    })

    it('exits 1 when the resize did not succeed', async function () {
        expect(await runPoolResize(options, injected({ resizePool: sinon.stub().resolves({ ok: false }) }))).to.equal(1)
    })

    it('refuses an external database and a limit that is not a number', async function () {
        for (const [over, given] of [[{ config: { EXTERNAL_DB: true } }, options], [{}, { ...options, backupMaxAgeMin: '1h' }]]) {
            const deps = injected(over)
            let error = null
            await runPoolResize(given, deps).catch((err) => { error = err })
            expect(error).to.be.an('error')
            expect(deps.resizePool.called).to.equal(false)
        }
    })
})
