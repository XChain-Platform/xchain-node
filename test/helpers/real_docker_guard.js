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

// Refuses every docker call a unit test makes, so a test cannot act on the
// host's containers, and records the test that made it.

// Wraps ChildProcess.prototype.spawn, the one door every async spawn, exec,
// execFile and fork goes through, so a reference taken before load is covered.
// Wraps the sync exports too; they have no shared door, so this loads first.

// Puts a refusing docker first on PATH to catch one run by a child process.
// Lets through a docker fake a test wrote under the temporary directory: each
// call is judged by the binary it would actually run.

const childProcess = require('child_process')
const fs           = require('fs')
const os           = require('os')
const path         = require('path')

const REFUSAL_CODE = 'ERR_UNIT_REAL_DOCKER'
const TEST_ENV     = 'XCHAIN_UNIT_DOCKER_GUARD_TEST'
const DOCKER_BASENAME = /^docker(-compose)?(\.exe)?$/i
// Matches a docker command word in a shell string, bare or as a path, after a
// separator or quote; group 2 is the word as written.
const SHELL_DOCKER = /(^|[\s;&|(`'"])((?:[^\s;&|()`'"]*\/)?docker(?:-compose)?)(?=$|[\s;&|)`'"])/
const SHELLS   = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh'])
// Lists launchers that run their argument as a command.
const WRAPPERS = new Set(['env', 'sudo', 'timeout', 'nice', 'nohup', 'xargs', 'command', 'stdbuf', 'exec'])

const records = []
let runningTest = null
let shimDir = null
let shimLog = null

function realDir(dir) {
    try {
        return fs.realpathSync(dir)
    } catch {
        return null
    }
}

// Names the directories where a test may keep a docker fake of its own.
const FAKE_ROOTS = [...new Set([os.tmpdir(), '/tmp'].map(realDir).filter(Boolean))]

function shellCommandOf(args) {
    const flag = args.findIndex(arg => /^-[a-z]*c[a-z]*$/.test(arg))
    return flag >= 0 && flag + 1 < args.length ? args[flag + 1] : null
}

// Tells how spawning `file` with `args` would reach docker: 'direct' when docker
// is the program, 'shell' when a shell string names it, null otherwise.
function dockerUse(file, args) {
    const list = (Array.isArray(args) ? args : []).map(String)
    const base = path.basename(String(file || ''))
    if (DOCKER_BASENAME.test(base)) return { kind: 'direct', word: String(file) }
    if (SHELLS.has(base)) {
        const command = shellCommandOf(list)
        const match = command === null ? null : SHELL_DOCKER.exec(command)
        return match ? { kind: 'shell', word: match[2] } : null
    }
    if (WRAPPERS.has(base)) {
        const word = list.find(arg => DOCKER_BASENAME.test(path.basename(arg)))
        return word ? { kind: 'direct', word } : null
    }
    return null
}

function namesDocker(file, args) {
    return dockerUse(file, args) !== null
}

// Resolves the file `word` runs as, searching `searchPath` for a bare name;
// returns null when nothing executable answers to it.
function resolveProgram(word, searchPath, cwd) {
    const candidates = word.includes('/')
        ? [path.resolve(cwd || process.cwd(), word)]
        : String(searchPath || '').split(path.delimiter).map(dir => path.join(dir || '.', word))
    for (const candidate of candidates) {
        try {
            fs.accessSync(candidate, fs.constants.X_OK)
            if (fs.statSync(candidate).isFile()) return fs.realpathSync(candidate)
        } catch { /* not this one */ }
    }
    return null
}

function within(file, dir) {
    return file === dir || file.startsWith(dir + path.sep)
}

function isShim(file) {
    return Boolean(file && shimDir && within(file, realDir(shimDir) || shimDir))
}

function isTestFake(file) {
    return Boolean(file) && !isShim(file) && FAKE_ROOTS.some(root => within(file, root))
}

// Refuses a direct call unless it runs a test's own fake. Refuses a shell
// string only when a real docker would answer, since it may just mention one;
// one that reaches the shim is left for the shim to catch if it really runs.
function shouldRefuse(use, searchPath, cwd) {
    const binary = resolveProgram(use.word, searchPath, cwd)
    if (use.kind === 'direct') return !isTestFake(binary)
    return binary !== null && !isTestFake(binary) && !isShim(binary)
}

function refuse(file, args) {
    const argv = [String(file), ...(Array.isArray(args) ? args.map(String) : [])].join(' ')
    const stack = String(new Error().stack).split('\n').slice(3)
    const external = stack.filter(line => !line.includes('node:') && !line.includes(__filename))
    const projectRoot = path.resolve(__dirname, '..', '..') + path.sep
    const frame = external.find(line => line.includes(projectRoot)) || external[0] || ''
    records.push({ test: runningTest || '(no test running: module load or root hook)', argv, frame: frame.trim() })
    const error = new Error(`unit tier refused a real docker call: ${argv}`)
    error.code = REFUSAL_CODE
    throw error
}

function pathFromEnvPairs(envPairs) {
    if (!Array.isArray(envPairs)) return process.env.PATH
    const entry = envPairs.find(pair => String(pair).startsWith('PATH='))
    return entry ? String(entry).slice(5) : ''
}

function wrapAsyncSpawn() {
    const proto = childProcess.ChildProcess.prototype
    const original = proto.spawn
    proto.spawn = function guardedSpawn(options) {
        const opts = options || {}
        // Skips args[0], which is argv0; the rest is what the program receives.
        const args = Array.isArray(opts.args) ? opts.args.slice(1) : []
        const use = dockerUse(opts.file, args)
        if (use && shouldRefuse(use, pathFromEnvPairs(opts.envPairs), opts.cwd)) refuse(opts.file, args)
        return original.apply(this, arguments)
    }
}

function syncTarget(name, first, second, third) {
    if (name === 'execSync') return { file: '/bin/sh', args: ['-c', String(first)], options: second || {} }
    const args = Array.isArray(second) ? second : []
    const options = (Array.isArray(second) ? third : second) || {}
    if (options.shell) return { file: '/bin/sh', args: ['-c', [first, ...args].join(' ')], options }
    return { file: first, args, options }
}

function wrapSync(name) {
    const original = childProcess[name]
    childProcess[name] = function guardedSync(first, second, third) {
        const target = syncTarget(name, first, second, third)
        const use = dockerUse(target.file, target.args)
        const searchPath = target.options.env ? target.options.env.PATH : process.env.PATH
        if (use && shouldRefuse(use, searchPath, target.options.cwd)) refuse(target.file, target.args)
        return original.apply(this, arguments)
    }
}

// Puts a refusing docker first on PATH for child processes this one starts.
function installPathShim() {
    shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xchain-node-unit-docker-guard-'))
    shimLog = path.join(shimDir, 'calls.log')
    fs.writeFileSync(shimLog, '')
    const script = [
        '#!/bin/sh',
        `printf '%s\\t%s\\n' "\${${TEST_ENV}:-(test not named: spawned without the parent env)}" "docker $*" >> '${shimLog}'`,
        'echo "unit tier refused a real docker call" >&2',
        'exit 97',
        ''
    ].join('\n')
    for (const name of ['docker', 'docker-compose']) {
        fs.writeFileSync(path.join(shimDir, name), script, { mode: 0o755 })
    }
    process.env.PATH = shimDir + path.delimiter + (process.env.PATH || '')
    process.once('exit', () => fs.rmSync(shimDir, { recursive: true, force: true }))
}

function shimLines() {
    if (!shimLog || !fs.existsSync(shimLog)) return []
    return fs.readFileSync(shimLog, 'utf8').split('\n').filter(Boolean)
}

function childRecords() {
    return shimLines().map((line) => {
        const [test, argv] = line.split('\t')
        return { test, argv, frame: '(child process, through the PATH shim)' }
    })
}

// Returns every refused call so far, in this process and in its children.
function refusedCalls() {
    return [...records, ...childRecords()]
}

// Runs fn and returns the calls it made, removing them from the tier's tally:
// the guard's own tests make refused calls on purpose.
async function isolate(fn) {
    const before = records.length
    const childBefore = shimLines().length
    let own = []
    let children = []
    try {
        await fn()
    } finally {
        own = records.splice(before)
        const lines = shimLines()
        children = childRecords().slice(childBefore)
        if (lines.length > childBefore) {
            fs.writeFileSync(shimLog, lines.slice(0, childBefore).map(line => line + '\n').join(''))
        }
    }
    return [...own, ...children]
}

function setRunningTest(title) {
    runningTest = title
    process.env[TEST_ENV] = title
}

function describeCalls(calls) {
    return calls.map(call => `  ${call.test}\n    ${call.argv}\n    ${call.frame}`).join('\n')
}

let installed = false
function install() {
    if (installed) return
    installed = true
    wrapAsyncSpawn()
    for (const name of ['spawnSync', 'execFileSync', 'execSync']) wrapSync(name)
    installPathShim()
}

module.exports = {
    REFUSAL_CODE, install, namesDocker, refusedCalls, isolate, setRunningTest, describeCalls
}
