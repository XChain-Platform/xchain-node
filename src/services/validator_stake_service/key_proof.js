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
 * XChain Node - Stake Key Proof
 ********************************************************************/

const crypto = require('crypto')

const { PKCS8_ED25519_PREFIX, pubkeyFromSeedHex } = require('../validator_service/capability_layout')

function privateKey(seedHex) {
    if (!/^[0-9a-f]{64}$/.test(seedHex)) throw new Error('validator signing key is not a 64-character lowercase hex seed')
    const der = Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(seedHex, 'hex')])
    return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
}

function keyProofMessage({ network, coin, source, action, version, targetContractIndex, tick }) {
    const fields = ['XCHAIN-KEY-PROOF', '1', network, coin, source, action, String(version)]
    const contract = targetContractIndex !== undefined || tick !== undefined
    if (contract && (targetContractIndex === undefined || tick === undefined)) {
        throw new Error('contract key proof requires both TARGET_CONTRACT_INDEX and TICK')
    }
    if (contract) fields.push(String(targetContractIndex), String(tick))
    return fields.join('|')
}

function signKeyProof(seedHex, fields, expectedPubkey) {
    const key = privateKey(seedHex)
    if (expectedPubkey) {
        const actual = pubkeyFromSeedHex(seedHex)
        if (actual !== expectedPubkey) throw new Error('validator signing key does not match validator.json pubkey')
    }
    return crypto.sign(null, Buffer.from(keyProofMessage(fields), 'utf8'), key).toString('hex')
}

module.exports = { keyProofMessage, signKeyProof }
