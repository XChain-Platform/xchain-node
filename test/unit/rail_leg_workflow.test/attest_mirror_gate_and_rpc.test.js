'use strict'

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

// The attest-mirror stack and the e2e venue commit the same ATTEST chain-response gate. An
// indexer that finds the committed height moved at boot refuses to start, so the stack's
// default has to equal the venue's. The node-proof leg likewise needs the stack's bitcoind
// URL from run-leg.sh, because without it the leg skips and the run still reads green.

const { expect } = require('chai')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')
const yaml = require('js-yaml')
const { SHARED_REGTEST_GATE_ARMS } = require('../../../src/config/regtest_gate_arms')

const ROOT = path.join(__dirname, '../../..')
const COMPOSE = path.join(ROOT, '.github/attest-mirror/compose.yml')
const RUN_LEG = path.join(ROOT, '.github/attest-mirror/run-leg.sh')
const GATE_ENV = 'XC_ATTEST_CHAIN_RESPONSE_REGTEST_ACTIVATION'
const MIRROR_ERA_HEIGHT = '9999999999'
const GATED_SERVICES = ['hub', 'indexer', 'ltc-indexer', 'doge-indexer']
const E2E_DIR = process.env.XCHAIN_E2E_DIR || path.join(ROOT, '..', 'xchain-e2e-test')
const VENUE = path.join(E2E_DIR, 'test', 'helpers', 'attestMirrorVenue.js')

function services () {
    return yaml.load(fs.readFileSync(COMPOSE, 'utf8')).services
}

describe('attest-mirror compose: ATTEST chain-response gate', function () {
    it('is a regtest gate arm the node passes through to hubs and indexers', function () {
        expect(SHARED_REGTEST_GATE_ARMS).to.include(GATE_ENV)
    })

    it('is defaulted by run-leg.sh to the same height as the compose', function () {
        expect(fs.readFileSync(RUN_LEG, 'utf8')).to.include('"${' + GATE_ENV + ':=' + MIRROR_ERA_HEIGHT + '}"')
    })

    for (const name of GATED_SERVICES) {
        it(name + ' reads the gate from the shell with the mirror-era height as its default', function () {
            const value = services()[name].environment[GATE_ENV]
            expect(value).to.equal('${' + GATE_ENV + ':-' + MIRROR_ERA_HEIGHT + '}')
        })
    }

    it('gates every service that carries a regtest network, so none commits the gate at 0', function () {
        const missing = Object.entries(services())
            .filter(([, svc]) => svc.environment && (svc.environment.HUB_NETWORK === 'regtest' ||
                svc.environment.INDEXER_NETWORK === 'regtest'))
            .map(([name]) => name)
            .filter(name => !(services()[name].environment || {})[GATE_ENV])
        expect(missing).to.deep.equal([])
    })

    it('agrees with the e2e venue on the variable name and the height', function () {
        if (!fs.existsSync(VENUE)) {
            if (process.env.XCHAIN_REQUIRE_SIBLINGS === '1') {
                throw new Error('xchain-e2e-test is required but not found at ' + E2E_DIR)
            }
            this.skip()
            return
        }
        const source = fs.readFileSync(VENUE, 'utf8')
        const name = /^const CHAIN_RESPONSE_ENV = '([A-Z0-9_]+)'/m.exec(source)
        const height = /^const MIRROR_ERA_CHAIN_RESPONSE_HEIGHT = '(\d+)'/m.exec(source)
        expect(name, 'venue CHAIN_RESPONSE_ENV').to.not.equal(null)
        expect(height, 'venue MIRROR_ERA_CHAIN_RESPONSE_HEIGHT').to.not.equal(null)
        expect(name[1]).to.equal(GATE_ENV)
        expect(height[1]).to.equal(MIRROR_ERA_HEIGHT)
        for (const svc of GATED_SERVICES) {
            expect(services()[svc].environment[GATE_ENV]).to.equal('${' + name[1] + ':-' + height[1] + '}')
        }
        expect(fs.readFileSync(RUN_LEG, 'utf8')).to.include('"${' + name[1] + ':=' + height[1] + '}"')
    })
})

describe('attest-mirror run-leg.sh: node-proof bitcoind URL and chain-response gate', function () {
    this.timeout(30000)

    const PORTS = ['DB', 'NODE', 'TRACKER', 'DECODER', 'ENCODER', 'INDEXER', 'MINER', 'EXPLORER_HTTP', 'HUB',
        'LTC_NODE', 'LTC_TRACKER', 'LTC_DECODER', 'LTC_ENCODER', 'LTC_INDEXER', 'LTC_MINER',
        'DOGE_NODE', 'DOGE_TRACKER', 'DOGE_DECODER', 'DOGE_ENCODER', 'DOGE_INDEXER', 'DOGE_MINER']

    const made = []
    after(function () {
        for (const dir of made) fs.rmSync(dir, { recursive: true, force: true })
    })

    function runLeg (extraEnv) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-leg-rpc-'))
        made.push(dir)
        const stackDir = path.join(dir, 'xca71')
        const bin = path.join(dir, 'bin')
        const logs = path.join(dir, 'logs')
        const seen = path.join(dir, 'seen.txt')
        fs.mkdirSync(stackDir, { recursive: true })
        fs.mkdirSync(bin)
        fs.mkdirSync(logs)
        fs.copyFileSync(RUN_LEG, path.join(dir, 'run-leg.sh'))
        const envLines = ['RPC_USER=xca71', 'RPC_PASSWORD=pw0123', 'DB_PASSWORD=dbpw']
        PORTS.forEach((p, i) => envLines.push(p + '_HOST_PORT=' + (50000 + i)))
        fs.writeFileSync(path.join(stackDir, '.env'), envLines.join('\n') + '\n')
        const stub = (name, body) => fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 })
        stub('curl', 'exit 0')
        stub('ssh', 'exit 97')
        stub('docker', 'exit 97')
        stub('npx', 'printf "%s\\n%s" "${FULLNODE_BTC_RPC_URL-UNSET}" "${XC_ATTEST_CHAIN_RESPONSE_REGTEST_ACTIVATION-UNSET}" > "' + seen + '"')
        const env = Object.assign({}, process.env, {
            PATH: bin + path.delimiter + process.env.PATH,
            L004_VENUE_ROOT: dir,
            L004_LOG_DIR: logs,
            L004_FED_ENV: path.join(dir, 'none.env'),
            ATTEST_MIRROR_E2E_DIR: dir,
        }, extraEnv || {})
        if (!extraEnv || !('FULLNODE_BTC_RPC_URL' in extraEnv)) delete env.FULLNODE_BTC_RPC_URL
        if (!extraEnv || !(GATE_ENV in extraEnv)) delete env[GATE_ENV]
        const result = spawnSync('bash', [path.join(dir, 'run-leg.sh'), 'leg1', '1', '41000', 'test/federation/multi_hub_node_proof.test.js'],
            { env, encoding: 'utf8' })
        const [url, gate] = fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8').split('\n') : [null, null]
        return { result, url, gate, log: fs.readFileSync(path.join(logs, 'leg1.log'), 'utf8') }
    }

    it('hands the leg this stack\'s bitcoind RPC URL when none is set', function () {
        const { result, url } = runLeg()
        expect(result.status).to.equal(0)
        expect(url).to.equal('http://xca71:pw0123@127.0.0.1:50001')
    })

    it('keeps a URL the caller already supplied', function () {
        const { result, url } = runLeg({ FULLNODE_BTC_RPC_URL: 'http://u:p@10.0.0.9:18443' })
        expect(result.status).to.equal(0)
        expect(url).to.equal('http://u:p@10.0.0.9:18443')
    })

    it('hands the leg process the mirror-era gate the stack compose defaults to, so in-process hubs agree with it', function () {
        const { result, gate } = runLeg()
        expect(result.status).to.equal(0)
        expect(gate).to.equal(MIRROR_ERA_HEIGHT)
    })

    it('keeps a gate height the caller already supplied', function () {
        const { gate } = runLeg({ [GATE_ENV]: '750' })
        expect(gate).to.equal('750')
    })

    it('does not write the URL, and so the RPC password, into the leg log', function () {
        const { log } = runLeg()
        expect(log).to.not.include('pw0123')
    })
})
