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
 *********************************************************************
 * hub_address.js - What a hub address may look like, and which ones lead back to this node.
 *
 * Decided from the text of the address and from what this machine knows about itself.
 * No name is looked up, so an outside name passes even where it resolves to this machine.
 ********************************************************************/

'use strict'

const os = require('os')
const { HUB_MODULE_NAME, NODE_PREFIX } = require('../config')
const { normalizeHubUrl, defaultHubUrls } = require('./config_service/database')

const OWN_CONTAINER = (NODE_PREFIX + '-' + HUB_MODULE_NAME).toLowerCase()
// Inside a container these reach the container itself or, through docker, this machine.
const OWN_NAMES = new Set(['localhost.localdomain', 'ip6-localhost', 'ip6-loopback', '0.0.0.0', '[::]', '[::1]', '172.17.0.1'])
const OWN_NAME_PATTERNS = [/(^|\.)localhost$/, /^127\./, /\.docker\.internal$/]

function parse(url) {
    const text = String(url).trim()
    try { return new URL(text.includes('://') ? text : 'http://' + text) } catch { return null }
}

// The host as one spelling: no trailing dot, and an IPv4 address written inside IPv6 as IPv4.
function hostOf(url) {
    const parsed = parse(url)
    if (!parsed) return ''
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
    const mapped = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/.exec(host)
    if (!mapped) return host
    const [high, low] = [parseInt(mapped[1], 16), parseInt(mapped[2], 16)]
    return [high >> 8, high & 255, low >> 8, low & 255].join('.')
}

// The name of a hub container, alone or followed by one of its docker networks.
function isHubContainerName(host) {
    if (host === OWN_CONTAINER || host === HUB_MODULE_NAME) return true
    // A network name holds no dot here, so a domain behind a similar name stays an outside address.
    if (host.startsWith(OWN_CONTAINER + '.')) return !host.slice(OWN_CONTAINER.length + 1).includes('.')
    const [, prefix, network] = new RegExp('^(.+)-' + HUB_MODULE_NAME + '(?:\\.([^.]+))?$').exec(host) || []
    if (!prefix) return false
    return network === undefined ? !prefix.includes('.') : network === prefix || network.startsWith(prefix + '-')
}

// Every address of this machine. On Linux docker's bridges are among them, so their gateways are too.
function isMachineAddress(host) {
    const own = os.networkInterfaces()
    return Object.values(own).flat().some(({ address, family }) =>
        host === (family === 'IPv4' || family === 4 ? address : hostOf('http://[' + address.split('%')[0] + ']')))
}

function isMachineName(host) {
    const name = os.hostname().toLowerCase().replace(/\.$/, '')
    return host === name || host === name.split('.')[0]
}

/**
 * True for an address that leads to the hub of this node. The built-in mainnet hubs never do,
 * whatever this machine is called: their operators' indexers follow them by these names.
 *
 * @param {string} url
 * @returns {boolean}
 */
function isLocalHubUrl(url) {
    const host = hostOf(url)
    if (!host || defaultHubUrls('mainnet').includes(parse(url).origin)) return false
    return OWN_NAMES.has(host) || OWN_NAME_PATTERNS.some(pattern => pattern.test(host)) || isHubContainerName(host)
        || isMachineAddress(host) || isMachineName(host)
}

// The address as the indexer accepts it: it ends at once on any other.
function isHubAddress(url) {
    try { return Boolean(normalizeHubUrl(url)) } catch { return false }
}

module.exports = { isLocalHubUrl, isHubAddress }
