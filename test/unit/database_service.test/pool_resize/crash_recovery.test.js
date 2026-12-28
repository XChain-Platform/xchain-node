'use strict'

const fs = require('fs')
const path = require('path')
const { expect } = require('chai')

const { resizePool, STEP_BOUNDARIES } = require('../../../../src/services/database_service/pool_resize/resize')
const { FakeDocker, writeBackups, DB, PASSWORD } = require('./helpers/fake_docker')

const CRASH_BOUNDARIES = [
    'journal-prepared',
    'writers-stopped',
    'database-stopped',
    'old-restart-disabled',
    'old-renamed',
    'new-renamed',
    'new-started',
    'new-ready',
    'writers-started'
]

function options(backupDir, journalPath, extra = {}) {
    return { container: DB, size: '8G', backupDir, journalPath, log: () => {}, ...extra }
}

function assertRecovered(docker) {
    const databases = docker.containers.filter(c => docker.isDb(c))
    expect(databases.filter(c => c.State.Running), 'running databases').to.have.length(1)
    expect(docker.find(DB)).to.equal(docker.original)
    expect(docker.original.State.Running).to.equal(true)
    const armed = databases.filter(c => c.HostConfig.RestartPolicy.Name !== 'no')
    expect(armed, 'database containers that could start themselves').to.deep.equal([docker.original])
    for (const name of ['xchain-node-bitcoin-mainnet-xchain-indexer', 'custom-service-hub']) {
        expect(docker.find(name).State.Running, name).to.equal(true)
    }
}

function registerCrashBoundaryTests() {
    it('keeps the crash matrix synchronized with the implementation step list', function () {
        expect(STEP_BOUNDARIES).to.deep.equal(CRASH_BOUNDARIES)
    })

    for (const boundary of CRASH_BOUNDARIES) {
        it(`recovers a process death after ${boundary}`, async function () {
            const docker = new FakeDocker()
            const backupDir = writeBackups()
            const journalPath = path.join(backupDir, 'resize-journal.json')
            const death = Object.assign(new Error('simulated process death'), { code: 'SIMULATED_PROCESS_DEATH' })
            let killed = false
            let thrown
            try {
                await resizePool(docker, options(backupDir, journalPath, {
                    onStep: step => {
                        if (!killed && step === boundary) { killed = true; throw death }
                    }
                }))
            } catch (err) { thrown = err }
            expect(thrown).to.equal(death)
            expect(fs.statSync(journalPath).mode & 0o777).to.equal(0o600)
            const journalText = fs.readFileSync(journalPath, 'utf8')
            expect(journalText).to.not.include(PASSWORD)
            const journal = JSON.parse(journalText)
            expect(journal).to.include.keys('phase', 'old', 'replacement', 'originalRestartPolicy', 'writers')

            const result = await resizePool(docker, options(backupDir, journalPath))
            expect(result.recovered).to.equal(true)
            assertRecovered(docker)
            expect(fs.existsSync(journalPath)).to.equal(false)
        })
    }
}

async function dieAt(boundary, behavior = {}) {
    const docker = new FakeDocker(behavior)
    const backupDir = writeBackups()
    const journalPath = path.join(backupDir, 'resize-journal.json')
    const death = Object.assign(new Error('simulated process death'), { code: 'SIMULATED_PROCESS_DEATH' })
    try {
        await resizePool(docker, options(backupDir, journalPath, {
            onStep: step => { if (step === boundary) throw death }
        }))
    } catch (err) { expect(err).to.equal(death) }
    return { docker, journalPath, rerun: extra => resizePool(docker, options(backupDir, journalPath, extra)) }
}

function registerInFlightRecoveryTests() {
    it('waits out writer stops that were still in flight when the command died', async function () {
        const { docker, rerun } = await dieAt('journal-prepared')
        docker.beginStop('xchain-node-bitcoin-mainnet-xchain-indexer')
        docker.beginStop('custom-service-hub')
        const result = await rerun()
        docker.finishStops()
        expect(result.recovered).to.equal(true)
        assertRecovered(docker)
    })

    it('waits out a database stop that was still in flight when the command died', async function () {
        const { docker, rerun } = await dieAt('writers-stopped')
        docker.beginStop(DB)
        const result = await rerun()
        docker.finishStops()
        expect(result.recovered).to.equal(true)
        assertRecovered(docker)
    })

    it('keeps the journal and reports MANUAL when a writer stop fails during recovery', async function () {
        const { docker, journalPath, rerun } = await dieAt('journal-prepared')
        const stop = docker.stop.bind(docker)
        docker.stop = async (ref, seconds) => {
            if (docker.find(ref).Name === '/custom-service-hub') throw new Error('stop client was killed')
            return stop(ref, seconds)
        }
        const lines = []
        const result = await rerun({ log: line => lines.push(line) })
        expect(result.recovered).to.equal(false)
        expect(fs.existsSync(journalPath)).to.equal(true)
        expect(lines.join('\n')).to.match(/MANUAL:.*custom-service-hub/)
    })

    it('does not call the recovery done while the old server does not answer', async function () {
        const { docker, journalPath, rerun } = await dieAt('database-stopped')
        docker.behavior.oldNeverReady = true
        const lines = []
        const result = await rerun({ log: line => lines.push(line) })
        expect(result.recovered).to.equal(false)
        expect(fs.existsSync(journalPath)).to.equal(true)
        expect(lines.join('\n')).to.match(/MANUAL:.*not ready/)
    })
}

function registerRecoveryGuardTests() {
    it('does not read restarts from before the resize as a crash loop', async function () {
        const { docker, rerun } = await dieAt('journal-prepared')
        docker.original.RestartCount = 7
        const result = await rerun()
        expect(result.recovered).to.equal(true)
    })

    it('changes nothing on a dry run that finds a journal', async function () {
        const { docker, journalPath, rerun } = await dieAt('database-stopped')
        const before = docker.calls.length
        const lines = []
        const result = await rerun({ dryRun: true, log: line => lines.push(line) })
        expect(result.ok).to.equal(false)
        expect(docker.calls.length).to.equal(before)
        expect(fs.existsSync(journalPath)).to.equal(true)
        expect(lines.join('\n')).to.match(/REFUSED:.*database-stopped/)
    })

    it('shields a recovery from signals before it changes anything', async function () {
        const { docker, rerun } = await dieAt('database-stopped')
        const before = docker.calls.length
        const seen = []
        await rerun({ onCommit: () => seen.push(docker.calls.length) })
        expect(seen).to.deep.equal([before])
    })

    it('refuses, stopping nothing, when the journal cannot be written', async function () {
        const docker = new FakeDocker()
        const backupDir = writeBackups()
        // Readable as absent, but the temporary file written beside it has a name too long to create.
        const unwritable = path.join(backupDir, 'j'.repeat(230) + '.json')
        const lines = []
        const result = await resizePool(docker, options(backupDir, unwritable, { log: line => lines.push(line) }))
        expect(result.ok).to.equal(false)
        expect(docker.did('stop', 'custom-service-hub')).to.equal(false)
        expect(docker.did('stop', DB)).to.equal(false)
        expect(lines.join('\n')).to.match(/REFUSED:.*journal/)
    })
}

function registerUnknownServerTest() {
    it('never starts the old server when an unknown server already runs on the datadir during recovery', async function () {
        const docker = new FakeDocker()
        const backupDir = writeBackups()
        const journalPath = path.join(backupDir, 'resize-journal.json')
        const death = Object.assign(new Error('simulated process death'), { code: 'SIMULATED_PROCESS_DEATH' })
        try {
            await resizePool(docker, options(backupDir, journalPath, {
                onStep: step => { if (step === 'database-stopped') throw death }
            }))
        } catch (err) { expect(err).to.equal(death) }
        const intruder = structuredClone(docker.original)
        intruder.Id = 'f'.repeat(64)
        intruder.Name = '/unexpected-database'
        intruder.State = { Status: 'running', Running: true, Restarting: false, ExitCode: 0 }
        docker.containers.push(intruder)
        const lines = []
        const result = await resizePool(docker, options(backupDir, journalPath, { log: line => lines.push(line) }))
        expect(result.ok).to.equal(false)
        expect(result.recovered).to.equal(false)
        expect(docker.original.State.Running).to.equal(false)
        expect(docker.did('start', DB)).to.equal(false)
        expect(lines.join('\n')).to.match(/MANUAL:.*unexpected-database.*running/)
    })
}

describe('db pool resize: process-death recovery journal', function () {
    registerCrashBoundaryTests()
    registerInFlightRecoveryTests()
    registerRecoveryGuardTests()
    registerUnknownServerTest()
})
