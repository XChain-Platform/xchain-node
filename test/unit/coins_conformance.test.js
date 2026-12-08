'use strict';

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

// Per-repo coin-registry conformance guard. The coin registry (BTC/LTC/DOGE +
// index.js + consensus_pin.js) is CONSENSUS-CRITICAL and vendored byte-identically
// from canonical xchain-hub/src/coins into 10 consumer repos. Until now the
// pin==consensusHash conformance test lived only in xchain-hub's suite and the
// byte-identity drift check only in the aggregate bin/ci-all.sh, so a
// consumer-only edit (coin file + consensus_pin.js changed together in one repo)
// passed that repo's own CI while forking from the canonical hub. This guard
// runs in THIS repo's own suite and asserts BOTH:
//   1. CONFORMANCE - the vendored pin equals the vendored files' consensusHash
//      (catches a pin/coin edit that was not made in lockstep).
//   2. IDENTITY    - every vendored file is byte-identical to the canonical
//      xchain-hub copy (catches any consumer-only edit, even a consistent one).
// When the sibling xchain-hub checkout is absent (standalone deploy), the
// identity tier skips rather than fails, matching ConsensusPrimitiveConformance;
// set XCHAIN_REQUIRE_SIBLINGS=1 in CI (with the sibling checked out, or
// XCHAIN_HUB_DIR pointed at it) so a missing sibling hard-fails instead of
// green-by-skip.

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');
const proxyquire = require('proxyquire').noCallThru();
const { siblingCheckout, skipOrFail } = require('../helpers/sibling_checkout.js');

const coins = require('../../src/coins');
const { CONSENSUS_CONFIG_PIN } = require('../../src/coins/consensus_pin.js');
const { verifyConsensusPinsAtBoot } = require('../../src/operations/consensus_pin_boot.js');

const LOCAL_COINS_DIR = path.join(__dirname, '../../src/coins');
const CLI_PATH  = path.join(__dirname, '../../src/index.js');
const HUB_DIR   = process.env.XCHAIN_HUB_DIR || path.join(__dirname, '../../../xchain-hub');
const CANON_DIR = path.join(HUB_DIR, 'src', 'coins');
const CANON_VERDICT = siblingCheckout(__dirname, CANON_DIR);

// Keep in lockstep with FILES in xchain-hub/bin/sync-coins.sh.
const VENDORED_FILES = ['BTC.js', 'LTC.js', 'DOGE.js', 'index.js', 'consensus_pin.js'];

describe('coin-registry conformance (vendored copy) @regression', function(){

    describe('pin == consensusHash over the vendored files', function(){
        for(const net of coins.NETWORKS){
            const pin = CONSENSUS_CONFIG_PIN[net];
            for(const tick of coins.ALLOWED_COINS){
                it(`${tick}/${net} vendored pin matches the vendored consensusHash`, function(){
                    // Require every coin pinned on an armed network, as the canonical hub pin test does.
                    assert.ok(pin && pin[tick], `${tick}/${net} has no pin; every ALLOWED_COINS coin must be pinned`);
                    assert.strictEqual(coins.consensusHash(tick, net), String(pin[tick]).toLowerCase());
                });
            }
        }
        it('mainnet pins cover every shipped coin', function(){
            assert.deepStrictEqual(Object.keys(CONSENSUS_CONFIG_PIN.mainnet), coins.ALLOWED_COINS);
        });
        it('verifyConsensusPin passes for every network on the vendored bundle', function(){
            for(const net of coins.NETWORKS)
                assert.deepStrictEqual(coins.verifyConsensusPin(net), { ok: true, skipped: false });
        });
    });

    describe('entrypoint consensus pin guard', function(){
        it('runs before command parsing', function(){
            const source = fs.readFileSync(CLI_PATH, 'utf8');
            const verifyAt = source.indexOf('verifyConsensusPinsAtBoot()');
            const parseAt = source.indexOf('parseCommand()');
            assert.ok(verifyAt > -1, 'entrypoint does not invoke the consensus pin guard');
            assert.ok(parseAt > verifyAt, 'command parsing starts before consensus pins are verified');
        });

        it('checks every network and propagates the first mismatch', function(){
            const calls = [];
            const mismatch = new Error('pin mismatch');
            const fakeCoins = {
                NETWORKS: ['mainnet', 'testnet', 'regtest'],
                verifyConsensusPin(network){
                    calls.push(network);
                    if(network === 'testnet') throw mismatch;
                }
            };
            assert.throws(() => verifyConsensusPinsAtBoot(fakeCoins), err => err === mismatch);
            assert.deepStrictEqual(calls, ['mainnet', 'testnet']);
        });

        it('accepts the shipped coin files without skipping verification', function(){
            assert.doesNotThrow(() => verifyConsensusPinsAtBoot(coins));
            assert.deepStrictEqual(coins.verifyConsensusPin('mainnet'), { ok: true, skipped: false });
        });

        for(const tick of coins.ALLOWED_COINS){
            it(`refuses a tampered ${tick} mainnet consensus subset`, function(){
                const bundled = require(`../../src/coins/${tick}.js`);
                const tampered = JSON.parse(JSON.stringify(bundled));
                tampered.networks.mainnet.firstBlock += 1;
                const bootCoins = proxyquire('../../src/coins', {
                    [`./${tick}.js`]: tampered,
                });
                assert.throws(
                    () => verifyConsensusPinsAtBoot(bootCoins),
                    new RegExp(`CONSENSUS CONFIG PIN MISMATCH for ${tick}/mainnet`)
                );
            });
        }
    });

    describe('byte-identity to canonical xchain-hub/src/coins', function(){
        before(function(){
            if(!CANON_VERDICT.usable)
                return skipOrFail(this, CANON_VERDICT, 'the canonical coin-registry guard');
        });

        VENDORED_FILES.forEach(function(f){
            it(f + ' is byte-identical to the canonical xchain-hub copy', function(){
                const local = fs.readFileSync(path.join(LOCAL_COINS_DIR, f), 'utf8');
                const canon = fs.readFileSync(path.join(CANON_DIR, f), 'utf8');
                assert.strictEqual(local, canon,
                    f + ' drifted from canonical xchain-hub/src/coins; run xchain-hub/bin/sync-coins.sh to resync');
            });
        });
    });
});
