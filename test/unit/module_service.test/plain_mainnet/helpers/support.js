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

// First, so the config module loads on a temporary directory when this file runs alone.
require('../../../00_config_directory_isolation.test')

const fs = require('fs')
const os = require('os')
const path = require('path')
const { sinon, expect, makeStubs, loadModuleService, dockerEnvInspectOutput } = require('../../support/helpers')
const { configDir } = require('../../../../../src/config')

// Other unit tests hand the service modules fake collaborators and leave them there, so these
// tests load their own copy of the services and put the shared one back afterwards.
const SERVICES = path.resolve(__dirname, '../../../../../src/services') + path.sep
let configService = null
function freshServices() {
    const shared = {}
    function takeOut() {
        for (const id of Object.keys(require.cache)) {
            if (id.startsWith(SERVICES)) { shared[id] ||= require.cache[id]; delete require.cache[id] }
        }
    }
    before(function () { takeOut(); configService = require('../../../../../src/services/config_service') })
    after(function () { takeOut(); Object.assign(require.cache, shared) })
}

const HOST_NAMES = ['HUB_API_KEY', 'HUB_API_KEY_PREVIOUS', 'HUB_ALLOW_UNAUTHENTICATED', 'HUB_NETWORK', 'HUB_CAPABILITY_CONFIG',
    'XCHAIN_NODE_RECREATE_DROP_ENV', 'CHECKPOINT_VALIDATORS_BTC_MAINNET', 'CHECKPOINT_VALIDATORS_BTC_MAINNET_FROM',
    'CHECKPOINT_VALIDATORS_BTC_MAINNET_NEXT', 'HUB_SEED_URLS', 'HUB_API_URL', 'DOGE_INDEXER_API_URL']
const OWNED_PATHS = ['hub.local', 'hub-capabilities', 'validator', 'litecoin-mainnet', 'dogecoin-mainnet', 'litecoin-testnet',
    'bitcoin-mainnet', 'litecoin-mainnet.local', 'dogecoin-mainnet.local', 'litecoin-testnet.local', 'bitcoin-mainnet.local']

function inConfigDir(...parts) { return path.join(configDir, ...parts) }

// Each test gets a host with no key, no file and no validator, inside the suite's temporary config directory.
function cleanHost() {
    const saved = {}
    freshServices()
    function wipe() {
        if (!configDir.startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('config directory is not isolated')
        for (const name of OWNED_PATHS) fs.rmSync(inConfigDir(name), { recursive: true, force: true })
    }
    beforeEach(function () {
        wipe()
        fs.mkdirSync(configDir, { recursive: true })
        saved.argv = process.argv
        for (const name of HOST_NAMES) { saved[name] = process.env[name]; delete process.env[name] }
        sinon.stub(console, 'log'); sinon.stub(console, 'warn')
    })
    afterEach(function () {
        sinon.restore()
        process.argv = saved.argv
        for (const name of HOST_NAMES) {
            if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]
        }
        wipe()
    })
}

function writeValidatorState(files) {
    fs.mkdirSync(inConfigDir('validator', 'hub-caps'), { recursive: true })
    for (const [name, body] of Object.entries(files)) fs.writeFileSync(inConfigDir('validator', name), body)
}

// Run the real config composition and the real buildAndUp for one command line. `oldEnv` is the env of the
// container already on the host. Returns what the container would be created with.
async function deploy({ argv, module = 'xchain-hub', coin = null, network = null, oldEnv = null, options = {}, rows = [], running = true, stopped = [], stopOutcome = {} }) {
    process.argv = ['node', 'xchain-node', ...argv]
    const stubs = makeStubs()
    stubs.fs.cpSync = sinon.stub()
    stubs.db.getAllModuleContainers = sinon.stub().resolves(rows)
    let run = null
    for (const name of ['stopContainer', 'stopContainerByName']) {
        if (stubs[name]) stubs[name].callsFake(async (id) => { stopped.push(id); return { stopped: true, seconds: 0, killed: false, exitCode: 0, ...stopOutcome } })
    }
    stubs.execFile.callsFake((cmd, args, ...rest) => {
        const opts = typeof rest[0] === 'function' ? {} : (rest[0] || {})
        const done = typeof rest[0] === 'function' ? rest[0] : rest[1]
        const row = rows.find(r => r.container_id === args[args.length - 1])
        if (args.includes('{{json .Config.Env}}') && row) done(null, dockerEnvInspectOutput(row.env))
        else if (args.includes('{{json .Config.Env}}')) {
            if (oldEnv) done(null, dockerEnvInspectOutput(oldEnv)); else done(new Error('No such container'))
        } else if (args.includes('{{json .State.Running}}')) {
            if (oldEnv) done(null, JSON.stringify(running) + '\n'); else done(new Error('No such container'))
        } else if (args[0] === 'run') {
            run = { args, processEnv: opts.env }
            done(null, 'a'.repeat(64) + '\n', '')
        } else done(null, 'image-id\n')
    })
    const service = loadModuleService(stubs, null, {
        './config_service': { ...configService, checkIfModuleExists: () => true }
    })
    await service.buildAndUp(module, coin, network, null, false, null, options)
    const names = run.args.filter((_, i) => run.args[i - 1] === '--env')
    return {
        stopped: stubs.stopContainerByName.args.map(([id]) => id),
        env: Object.fromEntries(names.map(name => [name, run.processEnv[name]])),
        mounts: run.args.filter((_, i) => run.args[i - 1] === '-v'),
        ports: run.args.filter((_, i) => run.args[i - 1] === '-p')
    }
}

module.exports = { fs, expect, configService: () => configService, inConfigDir, cleanHost, writeValidatorState, deploy }
