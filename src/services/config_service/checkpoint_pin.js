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
 * XChain Node - Checkpoint Validator Pin
 *
 * A Litecoin or Dogecoin indexer refuses to start on mainnet without the
 * public Bitcoin validator set it judges checkpoints against. The shipped
 * set is three values that belong together, so an operator who sets any one
 * of the names owns all three.
 ********************************************************************/

'use strict'

const { Coin, Network, XChainService } = require('../../config')
const shippedPins = require('../../config/checkpoint_validator_pins.json')

const PIN_NAME = 'CHECKPOINT_VALIDATORS_BTC_MAINNET'
const PIN_NAMES = [PIN_NAME, PIN_NAME + '_FROM', PIN_NAME + '_NEXT']

function shippedPinEnv() {
    const { validators, next_from: nextFrom, next_validators: nextValidators } = shippedPins.mainnet
    return {
        [PIN_NAME]: JSON.stringify(validators),
        [PIN_NAME + '_FROM']: String(nextFrom),
        [PIN_NAME + '_NEXT']: JSON.stringify(nextValidators)
    }
}

function pickPins(env) {
    return Object.fromEntries(PIN_NAMES.filter(name => env && env[name] !== undefined).map(name => [name, env[name]]))
}

/**
 * Add the shipped pin to a mainnet Litecoin or Dogecoin indexer that has none.
 *
 * `configured` is the env composed from the config files, `env` the same with the values
 * carried over from a container being recreated. A carried pin is kept, except a shipped
 * value beside a different one the operator configured: the two would not belong together.
 *
 * @param {{module: string, coin: string, network: string, configured: object, env: object, hostEnv: object}} deploy
 * @returns {object} the env to deploy, the same object when nothing changes
 */
function applyCheckpointPin({ module, coin, network, configured, env, hostEnv }) {
    if (module !== XChainService.XCHAIN_INDEXER || network !== Network.MAINNET) return env
    if (coin !== Coin.LITECOIN && coin !== Coin.DOGECOIN) return env

    const shipped = shippedPinEnv()
    let operator = pickPins(configured)
    if (!Object.keys(operator).length) {
        operator = Object.fromEntries(Object.entries(pickPins(hostEnv)).filter(([, value]) => value !== ''))
    }
    if (!Object.keys(operator).length) {
        return Object.keys(pickPins(env)).length ? env : { ...env, ...shipped }
    }
    if (Object.keys(operator).every(name => operator[name] === shipped[name])) return { ...env, ...operator }
    const kept = Object.fromEntries(Object.entries(env)
        .filter(([name, value]) => !PIN_NAMES.includes(name) || value !== shipped[name]))
    return { ...kept, ...operator }
}

module.exports = { PIN_NAMES, shippedPinEnv, applyCheckpointPin }
