/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 * Config Service Sidecar Lock
 ********************************************************************/

'use strict'

let crypto, fs, path
let lockWaitMs, lockStaleMs, lockPollMs

function configure(dependencies) {
    ({ crypto, fs, path } = dependencies)
    lockWaitMs = dependencies.lockWaitMs ?? 15000
    lockStaleMs = dependencies.lockStaleMs ?? 10000
    lockPollMs = dependencies.lockPollMs ?? 10
}

// Every sidecar write is a read-modify-write, and config loaders run in separate processes
// (a read-only command probing services alongside a mutating one deploying them). Without
// one writer at a time, two loaders that both saw no NODE_PASSWORD each mint their own and
// keep it, while only the last write lands: a container then runs with a password no later
// load reads back. A lock whose recorded pid no longer exists was left by a crashed
// process; one with no readable pid is judged by age, since the critical section is a
// small file read and write that never takes the stale timeout. A reused pid keeps a dead
// holder's lock looking live until the wait times out with an error naming the file.
let lockSleeper = null

function sidecarLockPath(filePath) {
    let target = filePath
    try { target = fs.realpathSync(filePath) } catch { /* not created yet */ }
    return target + ".lock"
}

function tryCreateLock(lockPath) {
    // Exclusive create ("wx"): exactly one process wins the name; it records its pid.
    try { fs.writeFileSync(lockPath, String(process.pid), { mode: 0o600, flag: "wx" }) } catch (err) {
        if (err.code === "EEXIST") return false
        throw err
    }
    return true
}

// The lock's stat when its holder is gone, else null (held, or already released).
function staleLockStat(lockPath) {
    let st
    try { st = fs.statSync(lockPath) } catch { return null }
    let pid = NaN
    try { pid = parseInt(String(fs.readFileSync(lockPath, "utf8")), 10) } catch { return null }
    if (Number.isInteger(pid) && pid > 0) {
        // A recorded holder counts as gone only when the kernel says no such process
        // (EPERM is another user's live process); age never overrides a live pid.
        if (pid === process.pid) return null
        try { process.kill(pid, 0) } catch (err) { if (err.code === "ESRCH") return st }
        return null
    }
    // No readable pid: the holder died between create and write, or wrote garbage.
    return Date.now() - st.mtimeMs > lockStaleMs ? st : null
}

function sameFile(left, right) {
    return !!left && !!right && left.ino === right.ino && left.dev === right.dev
}

function sleepForPoll() {
    if (!lockSleeper) lockSleeper = new Int32Array(new SharedArrayBuffer(4))
    Atomics.wait(lockSleeper, 0, 0, lockPollMs)
}

function createReclaimMarker(reclaimPath) {
    const token = process.pid + ":" + crypto.randomBytes(12).toString("hex")
    try { fs.writeFileSync(reclaimPath, token, { mode: 0o600, flag: "wx" }) } catch (err) {
        if (err.code === "EEXIST") return null
        throw err
    }
    return token
}

function releaseReclaimMarker(reclaimPath, token) {
    try {
        if (String(fs.readFileSync(reclaimPath, "utf8")) === token) fs.unlinkSync(reclaimPath)
    } catch { /* already released */ }
}

function restoreMovedLock(aside, lockPath) {
    const deadline = Date.now() + lockWaitMs
    for (;;) {
        try {
            fs.linkSync(aside, lockPath)
            fs.unlinkSync(aside)
            return
        } catch (err) {
            if (err.code !== "EEXIST" || Date.now() > deadline) throw err
            sleepForPoll()
        }
    }
}

// Serialize stale recovery, then re-read both identity and holder liveness before
// moving the file. Normal acquirers yield while the marker exists, so a restore
// cannot lose the pathname to a third contender.
function breakStaleLock(lockPath, observed) {
    const reclaimPath = lockPath + ".reclaim"
    const token = createReclaimMarker(reclaimPath)
    if (!token) return
    const aside = lockPath + "." + process.pid + "." + crypto.randomBytes(6).toString("hex") + ".stale"
    try {
        const current = staleLockStat(lockPath)
        if (!sameFile(observed, current)) return
        try { fs.renameSync(lockPath, aside) } catch { return }
        const moved = (() => { try { return fs.statSync(aside) } catch { return null } })()
        const movedStale = staleLockStat(aside)
        if (sameFile(observed, moved) && sameFile(moved, movedStale)) {
            try { fs.unlinkSync(aside) } catch { /* already gone */ }
        } else {
            restoreMovedLock(aside, lockPath)
        }
    } finally {
        releaseReclaimMarker(reclaimPath, token)
    }
}

function acquireSidecarLock(lockPath) {
    const dir = path.dirname(lockPath)
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    const reclaimPath = lockPath + ".reclaim"
    const deadline = Date.now() + lockWaitMs
    for (;;) {
        if (tryCreateLock(lockPath)) {
            if (!fs.existsSync(reclaimPath)) return
            releaseSidecarLock(lockPath)
        } else {
            const stale = staleLockStat(lockPath)
            if (stale) breakStaleLock(lockPath, stale)
        }
        if (Date.now() > deadline) {
            if (fs.existsSync(reclaimPath)) {
                throw new Error(`Timed out waiting for the sidecar lock ${lockPath} and reclaim marker ${reclaimPath}; ` +
                    "after confirming no xchain-node command is running, remove both files and retry")
            }
            throw new Error(`Timed out waiting for the sidecar lock ${lockPath}; ` +
                "if no xchain-node command is running, remove that file and retry")
        }
        sleepForPoll()
    }
}

function withSidecarLock(filePath, fn) {
    const lockPath = sidecarLockPath(filePath)
    acquireSidecarLock(lockPath)
    try { return fn() } finally { releaseSidecarLock(lockPath) }
}

// Remove the lock only while it still records this process, so a holder whose lock was
// wrongly broken never deletes the next holder's.
function releaseSidecarLock(lockPath) {
    try {
        if (String(fs.readFileSync(lockPath, "utf8")) === String(process.pid)) fs.unlinkSync(lockPath)
    } catch { /* already released */ }
}

module.exports = { configure, withSidecarLock, sidecarLockPath }
