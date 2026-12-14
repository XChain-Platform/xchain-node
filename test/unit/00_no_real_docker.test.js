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

// Arms the docker guard before any spec loads a source module: this file
// sorts first. The root hooks name each test as it starts and fail the tier
// after its last test if any test reached docker.

const { expect }     = require('chai')
const childProcess   = require('child_process')
const fs             = require('fs')
const os             = require('os')
const path           = require('path')
const guard          = require('../helpers/real_docker_guard')

guard.install()

beforeEach(function () {
    const test = this.currentTest
    const file = test && test.file ? path.relative(path.resolve(__dirname, '../..'), test.file) : '?'
    guard.setRunningTest(test ? `${file} :: ${test.fullTitle()}` : '(unknown test)')
})

after(function () {
    const calls = guard.refusedCalls()
    if (calls.length) {
        throw new Error(`${calls.length} unit test call(s) reached the docker binary; ` +
            'inject or stub the docker runner in each test named here:\n' + guard.describeCalls(calls))
    }
})

function refusedSync(fn) {
    try {
        fn()
    } catch (error) {
        return error
    }
    return null
}

// Resolves the error a callback-style call ends with or throws at once; a
// start with no callback is a bare spawn, settled by its first error or exit.
function asyncError(start) {
    return new Promise((resolve) => {
        try {
            const child = start((error) => resolve(error || null))
            if (start.length === 0 && child && typeof child.on === 'function') {
                child.on('error', resolve)
                child.on('exit', () => resolve(null))
            }
        } catch (error) {
            resolve(error)
        }
    })
}

const fakeDirs = []

function writeFakeDocker() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xchain-node-docker-guard-fake-'))
    fakeDirs.push(dir)
    fs.writeFileSync(path.join(dir, 'docker'), '#!/bin/sh\necho fake "$@"\n', { mode: 0o755 })
    return dir
}

describe('unit tier docker guard: refusals', function () {
    it('refuses an async docker call by bare name, absolute path or launcher', async function () {
        const calls = await guard.isolate(async () => {
            const errors = [
                await asyncError(done => childProcess.execFile('docker', ['ps'], done)),
                await asyncError(done => childProcess.execFile('/usr/local/bin/docker', ['stop', 'x'], done)),
                await asyncError(() => childProcess.spawn('docker', ['logs', 'x'])),
                await asyncError(done => childProcess.execFile('env', ['FOO=1', 'docker', 'ps'], done))
            ]
            for (const error of errors) expect(error && error.code).to.equal(guard.REFUSAL_CODE)
        })
        expect(calls.map(call => call.argv)).to.deep.equal([
            'docker ps', '/usr/local/bin/docker stop x', 'docker logs x', 'env FOO=1 docker ps'
        ])
        expect(calls.every(call => call.test.includes('unit tier docker guard: refusals'))).to.equal(true)
        expect(calls[0].frame).to.include('00_no_real_docker.test.js')
    })

    it('refuses a sync docker call', async function () {
        const calls = await guard.isolate(async () => {
            for (const fn of [
                () => childProcess.spawnSync('docker', ['version']),
                () => childProcess.execFileSync('docker', ['inspect', 'x'])
            ]) {
                expect(refusedSync(fn).code).to.equal(guard.REFUSAL_CODE)
            }
        })
        expect(calls.map(call => call.argv)).to.deep.equal(['docker version', 'docker inspect x'])
    })

    it('catches docker run from a shell string or a child process', async function () {
        const calls = await guard.isolate(async () => {
            expect((await asyncError(done => childProcess.exec('docker ps -a', done))).code).to.equal(97)
            expect(refusedSync(() => childProcess.execSync('true && docker info', { stdio: 'ignore' })).status).to.equal(97)
            const child = childProcess.spawnSync(process.execPath,
                ['-e', "process.exit(require('child_process').spawnSync('docker', ['stop', 'x']).status)"])
            expect(child.status).to.equal(97)
        })
        expect(calls.map(call => call.argv).sort()).to.deep.equal(['docker info', 'docker ps -a', 'docker stop x'])
        expect(calls.every(call => call.test.includes('from a shell string or a child process'))).to.equal(true)
    })
})

describe('unit tier docker guard: what it lets through', function () {
    after(function () {
        for (const dir of fakeDirs) fs.rmSync(dir, { recursive: true, force: true })
    })

    it('lets a test run a docker fake it wrote under the temporary directory', async function () {
        const dir = writeFakeDocker()
        const calls = await guard.isolate(async () => {
            const direct = childProcess.execFileSync(path.join(dir, 'docker'), ['inspect', 'x'], { encoding: 'utf8' })
            expect(direct).to.equal('fake inspect x\n')
            const env = { ...process.env, PATH: dir + path.delimiter + process.env.PATH }
            expect(childProcess.execFileSync('docker', ['ps'], { env, encoding: 'utf8' })).to.equal('fake ps\n')
            expect(childProcess.execSync('docker stop x', { env, encoding: 'utf8' })).to.equal('fake stop x\n')
        })
        expect(calls).to.deep.equal([])
    })

    it('lets other programs run and reads shell text that only mentions docker as harmless', async function () {
        const calls = await guard.isolate(async () => {
            const out = childProcess.execFileSync(process.execPath, ['-e', "process.stdout.write('ok')"], { encoding: 'utf8' })
            expect(out).to.equal('ok')
            expect(childProcess.execSync('echo "# the docker network"', { encoding: 'utf8' })).to.equal('# the docker network\n')
        })
        expect(calls).to.deep.equal([])
        expect(guard.namesDocker('git', ['grep', 'docker'])).to.equal(false)
        expect(guard.namesDocker('docker-credential-desktop', [])).to.equal(false)
    })
})
