'use strict'

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')
const { expect } = require('chai')

const SCRIPT = path.join(__dirname, '../../../scripts/publish-bootstraps.sh')
const COMBO = 'xchain-decoder:bitcoin:testnet'

function writeExecutable(file, lines) {
    fs.writeFileSync(file, lines.join('\n') + '\n', { mode: 0o755 })
}

function makeHarness() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xchain-publish-selection-'))
    const bin = path.join(root, 'bin')
    fs.mkdirSync(bin)
    writeExecutable(path.join(bin, 'flock'), ['#!/usr/bin/env bash', 'exit 0'])
    writeExecutable(path.join(bin, 'ssh'), ['#!/usr/bin/env bash', 'printf "ssh %s\\n" "$*" >> "$TRANSPORT_LOG"'])
    writeExecutable(path.join(bin, 'scp'), ['#!/usr/bin/env bash', 'printf "scp %s\\n" "$*" >> "$TRANSPORT_LOG"'])
    writeExecutable(path.join(bin, 'xchain-node'), [
        '#!/usr/bin/env bash',
        'case "$1" in',
        '  --help) printf "%s\\n" "  bootstrap-republish-clear <combo>" ;;',
        '  bootstrap)',
        '    printf "%s\\n" "$XCHAIN_NODE_BOOTSTRAP_DIR" > "$BOOTSTRAP_DIR_LOG"',
        '    [ "$CREATE_MODE" = no-output ] && exit 0',
        '    out="$XCHAIN_NODE_BOOTSTRAP_DIR/$4/$5/$3/bootstrap"; mkdir -p "$out"',
        '    printf archive > "$out/archive.tar.gz"; printf signature > "$out/archive.tar.gz.sig"',
        '    printf "Bootstrap created: %s\\n" "$out/archive.tar.gz" ;;',
        '  bootstrap-republish-clear) printf "%s\\n" "$*" >> "$CLEAR_LOG" ;;',
        '  *) exit 3 ;;',
        'esac'
    ])
    fs.writeFileSync(path.join(root, 'signing-key'), 'test key')
    return { root, bin }
}

function plantSignedArchive(harness, name, when) {
    const dir = path.join(harness.root, 'stage', 'bitcoin', 'testnet', 'xchain-decoder', 'bootstrap')
    fs.mkdirSync(dir, { recursive: true })
    for (const suffix of ['', '.sig']) {
        const file = path.join(dir, name + suffix)
        fs.writeFileSync(file, 'old')
        fs.utimesSync(file, when, when)
    }
}

function runPublish(harness, args = [], overrides = {}) {
    const result = spawnSync(SCRIPT, [COMBO, '--no-forced-due', ...args], {
        encoding: 'utf8',
        env: {
            ...process.env,
            PATH: `${harness.bin}:${process.env.PATH}`,
            STAGE_DIR: path.join(harness.root, 'stage'),
            TMP_DIR: path.join(harness.root, 'tmp'),
            LOCK_FILE: path.join(harness.root, 'publish.lock'),
            ROLL_HOLD_FILE: path.join(harness.root, 'roll-hold'),
            SIGNING_KEY: path.join(harness.root, 'signing-key'),
            SYNC_HOST: 'target',
            SYNC_DIR: '/archive-root',
            BOOTSTRAP_DIR_LOG: path.join(harness.root, 'bootstrap-dir.log'),
            CLEAR_LOG: path.join(harness.root, 'clear.log'),
            TRANSPORT_LOG: path.join(harness.root, 'transport.log'),
            CREATE_MODE: 'archive',
            ...overrides
        },
        timeout: 10000
    })
    return result
}

function readIfPresent(file) {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

describe('publish-bootstraps.sh archive selection', function () {
    this.timeout(10000)

    before(function () {
        if (spawnSync('bash', ['-c', 'mapfile -t x < /dev/null']).status !== 0) this.skip()
    })

    it('rejects a stale fallback without publishing or clearing the marker', function () {
        const harness = makeHarness()
        plantSignedArchive(harness, 'stale.tar.gz', new Date(0))
        const result = runPublish(harness, [], { CREATE_MODE: 'no-output' })
        expect(result.status).to.equal(1)
        expect(result.stdout).to.include('STALE-ARCHIVE')
        expect(readIfPresent(path.join(harness.root, 'transport.log'))).to.equal('')
        expect(readIfPresent(path.join(harness.root, 'clear.log'))).to.equal('')
    })

    it('uses the logged archive from the pinned directory instead of a newer file', function () {
        const harness = makeHarness()
        plantSignedArchive(harness, 'future.tar.gz', new Date(Date.now() + 60000))
        const result = runPublish(harness, ['--no-publish'], {
            XCHAIN_NODE_BOOTSTRAP_DIR: path.join(harness.root, 'wrong-output')
        })
        expect(result.status, result.stderr).to.equal(0)
        expect(result.stdout).to.include('created (not published): archive.tar.gz')
        expect(result.stdout).to.not.include('created (not published): future.tar.gz')
        expect(readIfPresent(path.join(harness.root, 'bootstrap-dir.log')).trim())
            .to.equal(path.join(harness.root, 'stage'))
    })
})
