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
 * XChain Node - Validator Service: the BTC publisher signer
 *
 * From the attest_chain_response_activation height every attestation response
 * is an ATTEST v7 that binds only on a BTC indexer, so the hub publishes it
 * through a second operator signer, HUB_BTC_SIGNER_MODULE. This writes that
 * module and its btc.env beside the DOGE signer in the mounted signer directory,
 * holding a dedicated BTC publisher key: the stake key stays out of the hub.
 ********************************************************************/

let fs = require('fs')
let path = require('path')
let config = require('../../config')
let {
    SIGNER_DIR, COIN_NETWORKS, PUBLIC_ENCODER_BASE, isRegularFile,
    BTC_SIGNER_BASENAME, BTC_SIGNER_ENV_BASENAME, BTC_SIGNER_CONTAINER_PATH
} = require('./validator_paths')
const { SIGNER_TEMPLATE } = require('./signer')
let { encoderKeyLines, getSignerMountDir, signerDirExists } = require('./signer')
let { makeCoinWallet, appendBtcPublisherWallet } = require('./wallets')
let logger = require('../../observability/logger').getLogger()

// The DOGE template on the BTC_* settings, declaring
// chains ['BTC'] so the hub hands it only payloads that settle on BTC (the
// chain-era ATTEST v7, which binds only on a BTC indexer). Derived rather than
// copied so the two-phase publish pipeline and its guards stay one text; every
// edit must land exactly once, so a template change that moves one fails at load.
// btc.env loads with override: the module runs inside the hub process, whose own
// env may carry other BTC_* values, and only btc.env matches the key beside it.
function deriveTemplate(base, edits) {
    let out = base
    for (const [from, to, count] of edits) {
        const hits = out.split(from).length - 1
        if (hits !== (count || 1)) throw new Error('BTC signer template: expected ' + (count || 1) + ' of ' + JSON.stringify(from) + ', found ' + hits)
        out = out.split(from).join(to)
    }
    return out
}

const BTC_SIGNER_TEMPLATE = deriveTemplate(SIGNER_TEMPLATE, [
    [' * The hub\'s on-chain publishers (PRICE rounds, ANCHOR checkpoints) hand this\n' +
     ' * module a raw wire payload. It funds and reveals the two-phase P2SH encoding\n' +
     ' * through the encoder named in .env, signing with the DOGE publisher key that\n' +
     ' * lives beside this file.',
     ' * The hub\'s AttestationPublisher hands this module the chain-era ATTEST v7\n' +
     ' * response wire, which binds only on a BTC indexer. It funds and reveals the\n' +
     ' * two-phase P2SH encoding through the encoder named in btc.env, signing with\n' +
     ' * the BTC publisher key that lives beside this file (never the stake key).'],
    ['HUB_SIGNER_MODULE written by', 'HUB_BTC_SIGNER_MODULE written by'],
    ['path.join(__dirname, \'.env\')', 'path.join(__dirname, \'btc.env\')', 2],
    ['\'btc.env\'), quiet: true });', '\'btc.env\'), quiet: true, override: true });'],
    [config.DOGE_SIGNER_ENV_SOURCE, config.BTC_SIGNER_ENV_SOURCE],
    ['[\'DOGE_NETWORK\', signerEnv.network], [\'DOGE_WIF\', signerEnv.wif], [\'DOGE_ADDRESS\', signerEnv.address], [\'DOGE_ENCODER_URL\', signerEnv.encoderUrl]',
     '[\'BTC_NETWORK\', signerEnv.network], [\'BTC_WIF\', signerEnv.wif], [\'BTC_ADDRESS\', signerEnv.address], [\'BTC_ENCODER_URL\', signerEnv.encoderUrl]'],
    ['signerEnv.dogeEncoderApiKey', 'signerEnv.btcEncoderApiKey', 2],
    ['doge-signer: ', 'btc-signer: ', 3],
    ['module.exports = {\n', 'module.exports = {\n    chains: [\'BTC\'],\n']
])

function btcSignerFile() { return path.join(SIGNER_DIR, BTC_SIGNER_BASENAME) }
function btcSignerEnvFile() { return path.join(SIGNER_DIR, BTC_SIGNER_ENV_BASENAME) }

function btcSignerExists() {
    return isRegularFile(btcSignerFile()) && isRegularFile(btcSignerEnvFile())
}

// Write the BTC publisher signer beside the DOGE one. `btc` is a fresh single-key
// wallet on the BTC network; its WIF goes only into the 0600 btc.env here and the
// wallets backup the caller appends to.
function writeBtcSignerFiles(network, btc) {
    if (!fs.existsSync(SIGNER_DIR)) fs.mkdirSync(SIGNER_DIR, { recursive: true })
    const coins = COIN_NETWORKS[network]
    fs.writeFileSync(btcSignerFile(), BTC_SIGNER_TEMPLATE, { mode: 0o644 })
    const env = [
        '# BTC publisher signer config, written by `xchain-node validator init`. Mode 0600.',
        '# The hub publishes chain-era ATTEST responses on BTC from BTC_ADDRESS; fund it.',
        '# BTC_ENCODER_URL: the encoder that builds and relays the BTC transactions.',
        'BTC_NETWORK=' + coins.stake,
        'BTC_ADDRESS=' + btc.address,
        'BTC_ENCODER_URL=' + (config.BTC_ENCODER_URL || (PUBLIC_ENCODER_BASE + coins.stakeCoin)),
        'BTC_WIF=' + btc.wif,
        ...encoderKeyLines(),
        ''
    ].join('\n')
    fs.writeFileSync(btcSignerEnvFile(), env, { mode: 0o600 })
    fs.chmodSync(btcSignerEnvFile(), 0o600)
}

// The container path the hub loads as HUB_BTC_SIGNER_MODULE, or null. Only the
// generated signer directory is mounted at SIGNER_CONTAINER_DIR; an operator
// signer directory names its own BTC module through the host environment.
function getBtcSignerContainerPath() {
    if (!getSignerMountDir() || !btcSignerExists()) return null
    return BTC_SIGNER_CONTAINER_PATH
}

/**
 * Give the generated signer directory its BTC publisher, once.
 *
 * From the attest_chain_response_activation height every attestation response is an
 * ATTEST v7 that binds only on a BTC indexer, and a hub with no BTC route for it
 * names the missing settings at ERROR and on its /health stats. The route is
 * a dedicated BTC wallet and signer beside the DOGE one: never the stake key, which
 * stays out of the hub-mounted directory. Additive like every repair: an existing
 * BTC signer is kept, and an operator signer directory (XCHAIN_NODE_HUB_SIGNER_DIR)
 * or a node with no generated signer is left alone. A btc.env with no btc-signer.js
 * beside it holds a key this run did not mint, so it is never overwritten: the
 * repair logs it and mints nothing. Returns the new address, or null.
 */
function ensureBtcPublisher(network) {
    if (!network || !COIN_NETWORKS[network]) return null
    if (config.XCHAIN_NODE_HUB_SIGNER_DIR || !signerDirExists() || btcSignerExists()) return null
    if (isRegularFile(btcSignerEnvFile())) {
        logger.warn('BTC publisher: ' + btcSignerEnvFile() + ' exists without ' + BTC_SIGNER_BASENAME +
            '; leaving it untouched and minting no new key. Restore the signer module beside it, or move btc.env aside.')
        return null
    }
    const btc = makeCoinWallet(COIN_NETWORKS[network].stake, null)
    appendBtcPublisherWallet(btc)
    writeBtcSignerFiles(network, btc)
    return btc.address
}

function configureDependencies(dependencies) {
    ;({
        fs, path, config, SIGNER_DIR, COIN_NETWORKS, PUBLIC_ENCODER_BASE, isRegularFile,
        BTC_SIGNER_BASENAME, BTC_SIGNER_ENV_BASENAME, BTC_SIGNER_CONTAINER_PATH,
        encoderKeyLines, getSignerMountDir, signerDirExists, makeCoinWallet, appendBtcPublisherWallet
    } = dependencies)
    if (dependencies.logger) logger = dependencies.logger
}

module.exports = {
    BTC_SIGNER_TEMPLATE, btcSignerExists, writeBtcSignerFiles, getBtcSignerContainerPath, ensureBtcPublisher,
    configureDependencies
}
