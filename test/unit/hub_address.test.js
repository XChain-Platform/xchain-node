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

const os = require('os')
const sinon = require('sinon')
const { expect } = require('chai')
const { isLocalHubUrl } = require('../../src/services/hub_address')

const NICS = {
    lo: [{ address: '127.0.0.1', family: 'IPv4' }],
    eth0: [{ address: '203.0.113.7', family: 'IPv4' }, { address: '2001:db8::7', family: 'IPv6' }, { address: 'fe80::1%eth0', family: 'IPv6' }],
    docker0: [{ address: '10.200.0.1', family: 'IPv4' }],
    'br-xchain': [{ address: '172.21.0.1', family: 'IPv4' }]
}

const OWN = {
    'own address': '203.0.113.7:10000', 'own address on another port': '203.0.113.7:18080', 'own IPv6 address': '[2001:db8:0::7]:10000',
    'own link-local address': '[fe80::1]:10000', 'gateway of the default bridge, moved': '10.200.0.1:10000', 'gateway of an own network': '172.21.0.1:10000',
    'usual gateway of the default bridge': '172.17.0.1:10000', 'full host name': 'node7.example.org:10000', 'short host name': 'NODE7:10000',
    'any address': '0.0.0.0:10000', 'any IPv6 address': '[::]:10000', 'IPv6 loopback': '[::1]:10000', 'another loopback address': '127.0.1.1:10000',
    'loopback as a number': '2130706433:10000', 'loopback inside IPv6': '[::ffff:127.0.0.1]:10000', 'own address inside IPv6': '[::ffff:203.0.113.7]:10000',
    localhost: 'localhost:10000', 'localhost.localdomain': 'localhost.localdomain:10000', 'localhost with a dot': 'localhost.:10000',
    'ip6-localhost': 'ip6-localhost:10000', 'ip6-loopback': 'ip6-loopback:10000',
    'docker host': 'host.docker.internal:10000', 'docker gateway': 'gateway.docker.internal:10000',
    'container name': 'xchain-node-xchain-hub:10000', 'service name': 'xchain-hub:10000', 'container of another prefix': 'rail-xchain-hub:10000',
    'container with the shared network': 'xchain-node-xchain-hub.xchain-node:10000',
    'container with a coin network': 'xchain-node-xchain-hub.xchain-node-bitcoin-mainnet:10000',
    'container with an own network': 'xchain-node-xchain-hub.bridge:10000', 'other prefix with its network': 'rail-xchain-hub.rail-bitcoin-mainnet:10000'
}

const ELSEWHERE = {
    'validator01': 'validator01.xchain.io:10021', 'validator02': 'validator02.xchain.io:10022', 'validator03': 'validator03.xchain.io:10023',
    'validator04': 'validator04.xchain.io:10024', 'validator05': 'validator05.xchain.io:10025',
    'another address': '203.0.113.8:10000', 'another IPv6 address': '[2001:db8::8]:10000', 'outside address inside IPv6': '[::ffff:203.0.113.8]:10000',
    'private address': '192.168.7.9:10000', 'host name in another domain': 'node7.example.net:10000', 'longer host name': 'node77.example.org:10000',
    'hub elsewhere': 'xchain-hub.example.com', 'own container name in a domain': 'xchain-node-xchain-hub.example.com',
    'domain that starts like the prefix': 'acme-xchain-hub.acme-corp.com', 'domain that starts like the own prefix': 'xchain-node-xchain-hub.xchain-node-corp.com'
}

describe('addresses that lead back to the hub of this node', function () {
    beforeEach(function () {
        sinon.stub(os, 'networkInterfaces').returns(NICS)
        sinon.stub(os, 'hostname').returns('node7.example.org')
    })
    afterEach(function () { sinon.restore() })

    for (const [table, expected] of [[OWN, true], [ELSEWHERE, false]]) {
        for (const [name, address] of Object.entries(table)) {
            it((expected ? 'own: ' : 'elsewhere: ') + name + ', ' + address, function () {
                expect(isLocalHubUrl('http://' + address)).to.equal(expected)
            })
        }
    }

    it('takes the built-in hubs by name on a machine that is one of them, and looks no name up', function () {
        const lookups = ['lookup', 'resolve', 'resolve4'].map(name => sinon.spy(require('dns'), name))
        for (const number of [1, 2, 3, 4, 5]) {
            os.hostname.returns('validator0' + number + '.xchain.io')
            expect(isLocalHubUrl('http://validator0' + number + '.xchain.io:1002' + number)).to.equal(false)
            expect(isLocalHubUrl('http://validator0' + number + '.xchain.io:10000')).to.equal(true)
        }
        expect(lookups.some(spy => spy.called)).to.equal(false)
    })
})
