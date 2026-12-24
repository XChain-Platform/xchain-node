'use strict'

// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

// The docker and server calls the pool resize makes. Create and connect go to the Engine
// API on its socket, which takes the inspected config verbatim and keeps env values out of argv.

const fs = require('fs')
const http = require('http')
const { execFile } = require('child_process')
const { promisify } = require('util')
const config = require('../../../config')
const { sleep } = require('../../../utils/helpers')
const { PING_SQL } = require('../../../db/connectivity')
const { SHOW_DATABASES_SQL, BUFFER_POOL_BYTES_SQL } = require('../../../db/server_reads')
const { executeDockerMariaDbCommand } = require('../mariadb_exec')

const run = promisify(execFile)
const SERVER_PORT_HEX = '0CEA'
const ESTABLISHED = '01'
const MAPPED_V4_PREFIX = '0000000000000000FFFF0000'
const IPV6_LOOPBACK = '00000000000000000000000001000000'
const STOP_CLIENT_WAIT_MS = 15 * 60 * 1000
const BUFFER = { maxBuffer: 64 * 1024 * 1024 }

async function docker(args, options = {}) {
    const { stdout } = await run('docker', args, { env: config.childProcessEnv(), ...BUFFER, ...options })
    return String(stdout)
}

function socketPath() {
    const host = config.childProcessEnv().DOCKER_HOST
    if (!host) return '/var/run/docker.sock'
    if (host.startsWith('unix://')) return host.slice('unix://'.length)
    throw new Error('DOCKER_HOST is not a local unix socket')
}

function apiPost(path, body) {
    return new Promise((resolve, reject) => {
        const payload = JSON.stringify(body)
        const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
        const request = http.request({ socketPath: socketPath(), method: 'POST', path, headers }, (response) => {
            let text = ''
            response.on('data', (chunk) => { text += chunk })
            response.on('end', () => {
                let parsed = {}
                try { parsed = text ? JSON.parse(text) : {} } catch { parsed = {} }
                if (response.statusCode >= 300) {
                    reject(new Error(`docker API ${path} answered ${response.statusCode}: ${parsed.message || ''}`))
                } else resolve(parsed)
            })
        })
        request.on('error', reject)
        request.end(payload)
    })
}

// Remote addresses of established connections to the server port, from /proc/net/tcp{,6}.
function parsePeers(table) {
    const peers = []
    for (const line of table.split('\n')) {
        const fields = line.trim().split(/\s+/)
        if (fields[3] !== ESTABLISHED || fields[1].split(':')[1] !== SERVER_PORT_HEX) continue
        const address = fields[2].split(':')[0]
        if (address === IPV6_LOOPBACK) continue
        if (address.length === 32 && !address.startsWith(MAPPED_V4_PREFIX)) { peers.push('ipv6:' + address); continue }
        const octets = [6, 4, 2, 0].map((at) => parseInt(address.slice(-8).slice(at, at + 2), 16))
        if (octets[0] !== 127) peers.push(octets.join('.'))
    }
    return peers
}

async function inspect(ref) {
    try {
        return JSON.parse(await docker(['inspect', '--type', 'container', ref]))[0]
    } catch (err) {
        if (/no such (object|container)/i.test(String(err.stderr || err.message))) return null
        throw err
    }
}

async function runningContainers() {
    const ids = (await docker(['ps', '-q', '--no-trunc'])).split('\n').filter(Boolean)
    return ids.length ? JSON.parse(await docker(['inspect', '--type', 'container', ...ids])) : []
}

async function availableMemory() {
    try {
        const match = /^MemAvailable:\s+(\d+) kB$/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'))
        return match ? Number(match[1]) * 1024 : null
    } catch {
        return null
    }
}

async function ping(ref, password) {
    try {
        await executeDockerMariaDbCommand(ref, password, PING_SQL, '-N')
        return true
    } catch {
        return false
    }
}

// -1 asks docker to wait for the process however long it takes, so the server is never killed. Docker
// applies the budget itself; a busy host can take minutes more to reap the process, so the client waits long.
async function stop(ref, seconds) {
    await docker(['stop', '-t', String(seconds), ref], { timeout: STOP_CLIENT_WAIT_MS })
}

async function logsSince(ref, since) {
    const { stdout, stderr } = await run('docker', ['logs', '--since', since, ref], { env: config.childProcessEnv(), ...BUFFER })
    return String(stdout) + String(stderr)
}

function restartPolicyValue(policy) {
    if (!policy || !policy.Name) return 'no'
    return policy.MaximumRetryCount ? `${policy.Name}:${policy.MaximumRetryCount}` : policy.Name
}

const engine = {
    inspect,
    runningContainers,
    availableMemory,
    ping,
    stop,
    logsSince,
    imageId: async (image) => (await docker(['image', 'inspect', '--format', '{{.Id}}', image])).trim(),
    establishedPeers: async (ref) => parsePeers(await docker(['exec', ref, 'cat', '/proc/net/tcp', '/proc/net/tcp6'])),
    processNames: async (ref) => (await docker(['top', ref, '-eo', 'pid,comm'])).split('\n').slice(1)
        .map((line) => line.trim().split(/\s+/).slice(1).join(' ')).filter(Boolean),
    databases: async (ref, password) => (await executeDockerMariaDbCommand(ref, password, SHOW_DATABASES_SQL, '-B -N')).split('\n'),
    bufferPoolBytes: async (ref, password) => Number(await executeDockerMariaDbCommand(ref, password, BUFFER_POOL_BYTES_SQL, '-B -N')),
    start: async (ref) => { await docker(['start', ref]) },
    rename: async (ref, name) => { await docker(['rename', ref, name]) },
    setRestartPolicy: async (ref, policy) => { await docker(['update', '--restart', restartPolicyValue(policy), ref]) },
    create: async (name, body) => (await apiPost('/containers/create?name=' + encodeURIComponent(name), body)).Id,
    connect: async (network, ref, endpoint) => {
        await apiPost(`/networks/${encodeURIComponent(network)}/connect`, { Container: ref, EndpointConfig: endpoint })
    },
    now: () => Date.now(),
    sleep
}

module.exports = { engine, parsePeers }
