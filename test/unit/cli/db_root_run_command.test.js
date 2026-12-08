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
    const deps = {
        askMariadbRootPassword: sinon.stub().resolves(secret),
        getDatabaseContainerId: sinon.stub().resolves('database-container-id'),
        dockerMariadbArgs: (id, command, options) => ['exec', ...(options && options.interactive ? ['-i'] : []), '-e', 'MYSQL_PWD', id, ...command],
        mariadbEnv: password => ({ MYSQL_PWD: password }),
        spawn: sinon.stub().callsFake((file, spawnArgs, options) => {
            calls.push({ file, args: spawnArgs, options })
            const child = childThatCloses(overrides.childExitCode === undefined ? 0 : overrides.childExitCode, input)
            if (!spawnArgs.includes('-i')) queueMicrotask(() => child.emit('close', overrides.childExitCode === undefined ? 0 : overrides.childExitCode))
            return child
        }),
        stdin: Readable.from(['SHOW DATABASES LIKE \'XChain\\_%\'\n']),
        redactSecrets: message => String(message).split(secret).join('<redacted>'),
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
            'exec', '-i', '-e', 'MYSQL_PWD', 'database-container-id', 'mariadb', '-u', 'root', '-N'
        ])
        expect(result.calls[0].options.env).to.deep.equal({ MYSQL_PWD: result.secret })
        expect(JSON.stringify(result.calls[0].args)).to.not.include(result.secret)
        expect(result.logs).to.not.include(result.secret)
        expect(result.input).to.equal("SHOW DATABASES LIKE 'XChain\\_%'\n")
    })

    it('streams a dump and propagates the database child exit code', async function () {
        const result = await runCommand(['dump', 'XChain_$A'], { childExitCode: 7 })
        expect(result.exitCode).to.equal(7)
        expect(result.calls[0].args.slice(-7)).to.deep.equal([
            'mariadb-dump', '-u', 'root', '--single-transaction', '--routines', '--triggers', 'XChain_$A'
        ])
        expect(JSON.stringify(result.calls[0].args)).to.not.include(result.secret)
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
