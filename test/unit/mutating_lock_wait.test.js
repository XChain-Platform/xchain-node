/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 **********************************************************************/
/*********************************************************************
 * Unit tests for the mutating-command lock wait
 * (XCHAIN_NODE_MUTATING_LOCK_WAIT_MS). The default must stay "refuse a held
 * lock at once", so both halves are asserted. These drive the real CLI in a
 * child process: the behaviour lives in the preAction hook, not an export.
 ********************************************************************/

const assert = require('assert')
const fs     = require('fs')
const os     = require('os')
const path   = require('path')
const { spawnSync } = require('child_process')

const CLI = path.join(__dirname, '../../src/index.js')

let tmpDir, holder, fakeBinDir

// Gives the CLI child a docker that answers like a host without one, so no
// case reaches a real binary.
function writeUnavailableDocker() {
    fakeBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xchain-node-mutwait-bin-'))
    fs.writeFileSync(path.join(fakeBinDir, 'docker'), '#!/bin/sh\necho "docker: not available to unit tests" >&2\nexit 1\n', { mode: 0o755 })
}

function setUpLock() {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xchain-node-mutwait-'))
    writeUnavailableDocker()
    // A live pid, so the lock reads as held rather than stale-and-reapable.
    holder = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'])
    fs.writeFileSync(
        path.join(tmpDir, 'command.lock'),
        JSON.stringify({ pid: holder.pid, command: 'update', startedAt: new Date().toISOString() })
    )
}

function tearDownLock() {
    if (holder) holder.kill()
    fs.rmSync(tmpDir, { recursive: true, force: true })
    fs.rmSync(fakeBinDir, { recursive: true, force: true })
}

function runAutoheal(extraEnv) {
    return runCli(['autoheal'], extraEnv)
}

// Delete the lock from a separate process after ms, standing in for a holder that finishes.
function releaseLockAfter(ms) {
    const lockPath = path.join(tmpDir, 'command.lock')
    require('child_process').spawn(
        process.execPath,
        ['-e', `setTimeout(()=>require('fs').rmSync(${JSON.stringify(lockPath)},{force:true}),${ms})`],
        { detached: true, stdio: 'ignore' }
    ).unref()
}

function runCli(argv, extraEnv) {
    const started = Date.now()
    const res = spawnSync(process.execPath, [CLI, ...argv], {
        env: {
            ...process.env,
            PATH: fakeBinDir + path.delimiter + process.env.PATH,
            XCHAIN_NODE_LOCK_DIR: tmpDir,
            // Some cases proceed past the lock into a MUTATING action,
            // so pin Docker out of reach: no machine may act on real
            // containers from a unit test.
            DOCKER_HOST: 'unix:///nonexistent/xchain-node-test-docker.sock',
            ...extraEnv
        },
        encoding: 'utf8',
        timeout: 60000
    })
    return { elapsed: Date.now() - started, output: `${res.stdout || ''}${res.stderr || ''}` }
}

describe('mutating command lock wait', () => {
    beforeEach(setUpLock)
    afterEach(tearDownLock)

    it('refuses a held lock immediately when the env var is unset (interactive default)', function () {
        this.timeout(40000)
        const { elapsed, output } = runAutoheal({ XCHAIN_NODE_MUTATING_LOCK_WAIT_MS: '' })
        assert.match(output, /holds the command lock/)
        // Generous bound: the point is that it does not sit through a wait, not
        // that process startup hits any particular millisecond.
        assert.ok(elapsed < 10000, `expected an immediate refusal, took ${elapsed}ms`)
    })
})

describe('mutating command lock wait', () => {
    beforeEach(setUpLock)
    afterEach(tearDownLock)

    it('waits for the holder when XCHAIN_NODE_MUTATING_LOCK_WAIT_MS is set', function () {
        this.timeout(40000)
        const { elapsed, output } = runAutoheal({ XCHAIN_NODE_MUTATING_LOCK_WAIT_MS: '3000' })
        assert.match(output, /holds the command lock/)
        // Lower bound only. A loaded runner can be slower but never faster, so
        // this cannot flake the way an upper bound would.
        assert.ok(elapsed >= 2500, `expected to block for the wait, took only ${elapsed}ms`)
    })
})

describe('mutating command lock wait', () => {
    beforeEach(setUpLock)
    afterEach(tearDownLock)

    it('takes the lock once the holder releases mid-wait', function () {
        this.timeout(40000)
        // The release MUST come from a separate process: spawnSync below blocks
        // this one's event loop, so an in-process timer would not fire until the
        // child had already given up.
        releaseLockAfter(2000)
        const { output } = runAutoheal({ XCHAIN_NODE_MUTATING_LOCK_WAIT_MS: '30000' })
        // It proceeds past the lock and on into preCheck (which fails here with
        // no Docker). Absence of the lock error is the assertion: it acquired
        // rather than timing out.
        assert.doesNotMatch(output, /holds the command lock/)
    })
})

describe('mutating command lock wait', () => {
    beforeEach(setUpLock)
    afterEach(tearDownLock)

    it('lets the re-executed release update outwait a mutator that took the lock in the self-update handoff', function () {
        this.timeout(60000)
        // The child the self-update step spawns: explicit release form, target marker set,
        // no operator wait configured, and another mutator holding the lock it was handed.
        releaseLockAfter(2000)
        const { elapsed, output } = runCli(['update', 'all', 'all', 'all', 'v0.99.0'], {
            XCHAIN_NODE_MUTATING_LOCK_WAIT_MS: '',
            XCHAIN_NODE_UPDATE_TARGET: 'v0.99.0'
        })
        assert.doesNotMatch(output, /holds the command lock/)
        // Lower bound only: it blocked on the held lock rather than failing before reaching it.
        assert.ok(elapsed >= 1500, `expected to wait for the holder, took only ${elapsed}ms`)
    })
})
