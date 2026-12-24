'use strict'

// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

// The replacement database container is built from the running one's own inspect
// output, never from the install defaults: an install pulls the current image tag
// and applies the current flags, which on an older node is a server upgrade.

const { isDeepStrictEqual } = require('util')
const { BUFFER_POOL_SIZE_PATTERN } = require('../buffer_pool_size')

const POOL_ARG = /^--(?:loose[-_])?innodb[-_]buffer[-_]pool[-_]size(?:=(.*))?$/
const SERVER_DEFAULT_POOL_BYTES = 128 * 1024 ** 2
const UNITS = { '': 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3 }
const CREATE_ENDPOINT_FIELDS = ['IPAMConfig', 'Links', 'Aliases', 'DriverOpts', 'GwPriority']
// The daemon assigns MacAddress and inspect shows it like a configured one, so copying it would pin
// the old container's. A configured one on an older API travels in Config.
const RUNTIME_ENDPOINT_FIELDS = new Set([
    'MacAddress', 'NetworkID', 'EndpointID', 'Gateway', 'IPAddress', 'IPPrefixLen', 'IPv6Gateway',
    'GlobalIPv6Address', 'GlobalIPv6PrefixLen', 'DNSNames'
])

// Bytes for a size such as 512M or 16G, or null when it is not one.
function parseSizeBytes(size) {
    const value = String(size || '').trim()
    if (!BUFFER_POOL_SIZE_PATTERN.test(value)) return null
    const unit = /[KMG]$/.test(value) ? value.slice(-1) : ''
    return parseInt(value, 10) * UNITS[unit]
}

function configuredPoolBytes(cmd) {
    let bytes = SERVER_DEFAULT_POOL_BYTES
    for (const arg of cmd || []) {
        const match = POOL_ARG.exec(arg)
        if (match) bytes = parseSizeBytes(match[1])
    }
    return bytes
}

function withPoolSize(cmd, size) {
    return [...(cmd || []).filter((arg) => !POOL_ARG.test(arg)), '--innodb-buffer-pool-size=' + size]
}

// Docker adds the container's own short id to some alias lists; it must not be copied.
function endpoint(container, network) {
    const source = container.NetworkSettings.Networks[network]
    const copy = {}
    const aliases = (source.Aliases || []).filter((alias) => alias !== container.Id.slice(0, 12))
    if (aliases.length) copy.Aliases = aliases
    for (const key of CREATE_ENDPOINT_FIELDS.filter((name) => name !== 'Aliases')) {
        const value = source[key]
        if (value !== undefined && value !== null && value !== '' && value !== 0 &&
            (!Array.isArray(value) || value.length) &&
            (typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length)) copy[key] = value
    }
    return copy
}

function nonDefault(value) {
    if (value === undefined || value === null || value === '' || value === false || value === 0) return false
    if (Array.isArray(value)) return value.length > 0
    if (typeof value === 'object') return Object.keys(value).length > 0
    return true
}

function endpointRefusals(container) {
    const handled = new Set([...CREATE_ENDPOINT_FIELDS, ...RUNTIME_ENDPOINT_FIELDS])
    const refusals = []
    for (const [network, settings] of Object.entries(container.NetworkSettings.Networks || {})) {
        for (const [field, value] of Object.entries(settings || {})) {
            if (!handled.has(field) && nonDefault(value)) {
                refusals.push(`network ${network} has unhandled endpoint field ${field}`)
            }
        }
    }
    return refusals
}

// The create body for the primary network, plus the networks to connect afterwards.
function createRequest(container, size) {
    const primary = container.HostConfig.NetworkMode
    const body = {
        ...container.Config,
        Cmd: withPoolSize(container.Config.Cmd, size),
        HostConfig: container.HostConfig,
        NetworkingConfig: { EndpointsConfig: { [primary]: endpoint(container, primary) } }
    }
    const connects = Object.keys(container.NetworkSettings.Networks)
        .filter((network) => network !== primary)
        .map((network) => [network, endpoint(container, network)])
    return { body, connects }
}

// Drop the empty values the daemon writes in one shape for a CLI create and another for an API create.
function prune(value) {
    if (Array.isArray(value)) return value.length ? value.map(prune) : undefined
    if (value === null || value === '') return undefined
    if (typeof value !== 'object') return value
    const out = {}
    for (const [key, entry] of Object.entries(value)) {
        const kept = prune(entry)
        if (kept !== undefined) out[key] = kept
    }
    return Object.keys(out).length ? out : undefined
}

function shape(container) {
    const hostConfig = { ...container.HostConfig }
    // Unset reads null after a CLI create and false after an API create.
    if (!hostConfig.OomKillDisable) delete hostConfig.OomKillDisable
    const networks = {}
    for (const name of Object.keys(container.NetworkSettings.Networks)) networks[name] = endpoint(container, name)
    const mounts = (container.Mounts || [])
        .map((m) => ({ Type: m.Type, Name: m.Name, Source: m.Source, Destination: m.Destination, RW: m.RW }))
        .sort((a, b) => String(a.Destination).localeCompare(String(b.Destination)))
    return prune({ Image: container.Image, Config: container.Config, HostConfig: hostConfig, Mounts: mounts, Networks: networks }) || {}
}

// Names of the settings where the new container is not the old one with the new pool size.
function differences(old, fresh, size) {
    const expected = shape({ ...old, Config: { ...old.Config, Cmd: withPoolSize(old.Config.Cmd, size) } })
    const actual = shape(fresh)
    const found = []
    for (const section of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
        const left = expected[section]
        const right = actual[section]
        if (isDeepStrictEqual(left, right)) continue
        if (!left || !right || typeof left !== 'object' || Array.isArray(left)) { found.push(section); continue }
        for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
            if (!isDeepStrictEqual(left[key], right[key])) found.push(section + '.' + key)
        }
    }
    return found
}

// The exact change and everything carried over, with every env value masked.
function describeChange(container, size) {
    const { Config, HostConfig } = container
    const before = Config.Cmd || []
    const after = withPoolSize(before, size)
    const lines = ['Server arguments:']
    for (const arg of before) lines.push((after.includes(arg) ? '    ' : '  - ') + arg)
    for (const arg of after) if (!before.includes(arg)) lines.push('  + ' + arg)
    lines.push('Carried over unchanged:', '    image ' + Config.Image + ' ' + container.Image)
    for (const m of container.Mounts) lines.push(`    mount ${m.Type} ${m.Source} -> ${m.Destination} ${m.RW ? 'rw' : 'ro'}`)
    for (const name of Object.keys(container.NetworkSettings.Networks)) {
        lines.push(`    network ${name} aliases ${(endpoint(container, name).Aliases || []).join(',') || '(none)'}`)
    }
    for (const [port, bindings] of Object.entries(HostConfig.PortBindings || {})) {
        lines.push('    port ' + port + ' -> ' + (bindings || []).map((b) => b.HostIp + ':' + b.HostPort).join(','))
    }
    lines.push('    restart ' + HostConfig.RestartPolicy.Name + ', log ' + JSON.stringify(HostConfig.LogConfig || {}))
    for (const entry of Config.Env || []) lines.push('    env ' + entry.slice(0, entry.indexOf('=')) + '=****')
    return lines
}

module.exports = { parseSizeBytes, configuredPoolBytes, withPoolSize, createRequest, differences, describeChange, endpointRefusals }
