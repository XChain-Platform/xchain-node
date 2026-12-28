'use strict'

const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')

const HOLDER = path.join(__dirname, 'maintenance_lock_holder.js')

function acquireDatabaseMaintenanceLock({ lockPath, waitSeconds = 900, spawnProcess = spawn }) {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 })
    return new Promise((resolve, reject) => {
        // Its own process group, so a Ctrl-C or hangup the command ignores cannot drop the lock.
        // The holder exits when its pipe closes, so a dead command still frees it.
        const child = spawnProcess('flock', [
            '-w', String(waitSeconds), lockPath, process.execPath, HOLDER
        ], { stdio: ['pipe', 'pipe', 'pipe'], detached: true })
        let output = ''
        let ready = false
        let exited = false
        child.stderr.on('data', (chunk) => { output += chunk.toString() })
        child.stdout.on('data', (chunk) => {
            output += chunk.toString()
            if (ready || !output.split(/\r?\n/).includes('ready')) return
            ready = true
            resolve(() => new Promise((done) => {
                if (exited) return done()
                child.once('exit', () => done())
                child.stdin.end()
            }))
        })
        child.once('error', (err) => {
            if (!ready) reject(new Error('database maintenance lock could not start: ' + err.message))
        })
        child.once('exit', (code) => {
            exited = true
            if (!ready) reject(new Error(`database maintenance lock stayed held for ${waitSeconds} s` +
                (output.trim() ? ` (${output.trim()})` : '') + `; flock exited ${code}`))
        })
    })
}

module.exports = { acquireDatabaseMaintenanceLock }
