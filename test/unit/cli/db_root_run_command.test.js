'use strict'

// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

const { EventEmitter } = require('events')
const { PassThrough, Readable } = require('stream')
const { expect } = require('chai')
const sinon = require('sinon')
const { Command } = require('commander')
const { registerDbDumpCommands } = require('../../../src/cli/commands/db_dump_commands')

function childThatCloses(code, inputCapture) {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdin.on('data', chunk => inputCapture.push(chunk))
    child.stdin.on('finish', () => child.emit('close', code))
    return child
}

async function runCommand(args, overrides = {}) {
    const calls = []
    const input = []
    const logs = []
    const secret = 'root-password-secret'
    const containerId = 'a'.repeat(64)
    const deps = {
        askMariadbRootPassword: sinon.stub().resolves(secret),
        getDatabaseContainerId: sinon.stub().resolves(containerId),
        resolveContainerIdByName: sinon.stub().resolves(containerId),
        dockerMariadbArgs: (id, command, options) => ['exec', ...(options && options.interactive ? ['-i'] : []), '-e', 'MYSQL_PWD', id, ...command],
        mariadbEnv: password => ({ MYSQL_PWD: password }),
        spawn: sinon.stub().callsFake((file, spawnArgs, options) => {
            calls.push({ file, args: spawnArgs, options })
            const child = childThatCloses(overrides.childExitCode === undefined ? 0 : overrides.childExitCode, input)
            if (!spawnArgs.includes('-i')) queueMicrotask(() => child.emit('close', overrides.childExitCode === undefined ? 0 : overrides.childExitCode))
            return child
        }),
        stdin: Readable.from(['SHOW DATABASES LIKE \'XChain\\_%\'\n']),
        releaseCommandLock: sinon.stub(),
        redactSecrets: message => String(message).split(secret).join('<redacted>'),
        config: { EXTERNAL_DB: false },
        ...overrides
    }
    const program = new Command()
    program.exitOverride()
    registerDbDumpCommands(program, deps)
    sinon.stub(console, 'error').callsFake((...parts) => logs.push(parts.join(' ')))
    const exit = sinon.stub(process, 'exit')
    let exitCode = null
    try {
        await program.parseAsync(['db-root-run', ...args], { from: 'user' })
    } finally {
        exitCode = exit.lastCall && exit.lastCall.args[0]
        sinon.restore()
    }
    return { calls, deps, exitCode, input: Buffer.concat(input).toString(), logs: logs.join('\n'), secret }
}

describe('CLI db-root-run', function () {
    it('passes the resolved password only in the child environment and streams query stdin', async function () {
        const result = await runCommand(['query'])
        expect(result.exitCode).to.equal(0)
        expect(result.calls).to.have.length(1)
        expect(result.calls[0].file).to.equal('docker')
        expect(result.calls[0].args).to.deep.equal([
            'exec', '-i', '-e', 'MYSQL_PWD', 'a'.repeat(64), 'mariadb', '-u', 'root', '-N'
        ])
        expect(result.calls[0].options.env).to.deep.equal({ MYSQL_PWD: result.secret })
        expect(JSON.stringify(result.calls[0].args)).to.not.include(result.secret)
        expect(result.logs).to.not.include(result.secret)
        expect(result.input).to.equal("SHOW DATABASES LIKE 'XChain\\_%'\n")
        expect(result.deps.releaseCommandLock.called).to.equal(false)
        expect(result.deps.resolveContainerIdByName.called).to.equal(false)
    })

    it('runs when the expected container resolves to this CLI database container', async function () {
        const result = await runCommand(['--expect-container', 'selected-db', 'query'])
        expect(result.exitCode).to.equal(0)
        expect(result.deps.resolveContainerIdByName.calledOnceWith('selected-db')).to.equal(true)
        expect(result.deps.spawn.calledOnce).to.equal(true)
    })

    it('refuses a container mismatch before fetching credentials or spawning', async function () {
        const result = await runCommand(['--expect-container', 'selected-db', 'query'], {
            resolveContainerIdByName: sinon.stub().resolves('b'.repeat(64))
        })
        expect(result.exitCode).to.equal(1)
        expect(result.deps.askMariadbRootPassword.called).to.equal(false)
        expect(result.deps.spawn.called).to.equal(false)
        expect(result.logs).to.include('container mismatch')
    })

    it('refuses an invalid or unresolvable expected container before spawning', async function () {
        const unsafe = await runCommand(['--expect-container', '../bad', 'query'])
        expect(unsafe.deps.resolveContainerIdByName.called).to.equal(false)
        expect(unsafe.deps.spawn.called).to.equal(false)
        const missing = await runCommand(['--expect-container', 'missing-db', 'query'], {
            resolveContainerIdByName: sinon.stub().rejects(new Error('No such container'))
        })
        expect(missing.exitCode).to.equal(1)
        expect(missing.deps.spawn.called).to.equal(false)
    })

    it('refuses external database mode before resolving credentials or spawning', async function () {
        const result = await runCommand(['query'], { config: { EXTERNAL_DB: true } })
        expect(result.exitCode).to.equal(1)
        expect(result.deps.getDatabaseContainerId.called).to.equal(false)
        expect(result.deps.askMariadbRootPassword.called).to.equal(false)
        expect(result.deps.spawn.called).to.equal(false)
        expect(result.logs).to.include('not supported with an external database')
    })
})

describe('CLI db-root-run', function () {
    it('streams a dump and propagates the database child exit code', async function () {
        const result = await runCommand(['dump', 'XChain_$A'], { childExitCode: 7 })
        expect(result.exitCode).to.equal(7)
        expect(result.calls[0].args.slice(-7)).to.deep.equal([
            'mariadb-dump', '-u', 'root', '--single-transaction', '--routines', '--triggers', 'XChain_$A'
        ])
        expect(JSON.stringify(result.calls[0].args)).to.not.include(result.secret)
        expect(result.deps.releaseCommandLock.calledOnce).to.equal(true)
        expect(result.deps.askMariadbRootPassword.calledBefore(result.deps.releaseCommandLock)).to.equal(true)
        expect(result.deps.releaseCommandLock.calledBefore(result.deps.spawn)).to.equal(true)
    })

    it('refuses an unsafe database name before resolving or spawning', async function () {
        const result = await runCommand(['dump', 'XChain_A;touch_bad'])
        expect(result.exitCode).to.equal(1)
        expect(result.deps.askMariadbRootPassword.called).to.equal(false)
        expect(result.deps.spawn.called).to.equal(false)
        expect(result.logs).to.match(/unsafe|safe database/i)
    })

    it('redacts a resolver rejection and exits 1 without spawning', async function () {
        const result = await runCommand(['query'], {
            askMariadbRootPassword: sinon.stub().rejects(new Error('resolver exposed root-password-secret'))
        })
        expect(result.exitCode).to.equal(1)
        expect(result.deps.spawn.called).to.equal(false)
        expect(result.logs).to.include('db-root-run failed: resolver exposed <redacted>')
        expect(result.logs).to.not.include(result.secret)
    })
})
