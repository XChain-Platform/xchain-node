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
 * XChain Node - Module Healthchecks
 ********************************************************************/

'use strict'

const { env: processEnv } = require('node:process')

const {
    XChainService, HUB_MODULE_NAME, EXPLORER_MODULE_NAME, SYNC_MODULE_NAME,
    DEPENDENCY_HEALTH_START_PERIOD
} = require('../../config')
const { healthcheckCommand } = require('./healthcheck_command')

let config = require('../../config')
let logger = require('../../observability/logger').getLogger()

function configureDependencies(dependencies) {
    ({ config, logger } = dependencies)
}

// HTTP probes default to /status. Custom paths must retain a progress-sensitive
// non-2xx response. Dependency probes inherit the dependency startup window;
// self-judging services keep their own boot window.
const SERVICE_HEALTHCHECK = {
    [XChainService.XCHAIN_DECODER]:       { portKey: 'DECODER_API_PORT',       probe: 'http_get', path: '/live', interval: '15s', timeout: '5s', retries: 3, startPeriod: '60s', autoheal: true },
    [XChainService.XCHAIN_ENCODER]:       { portKey: 'ENCODER_API_PORT',       probe: 'http_get', authEnv: 'API_KEY', interval: '15s', timeout: '5s', retries: 3, startPeriod: DEPENDENCY_HEALTH_START_PERIOD },
    [XChainService.XCHAIN_UTXO_TRACKER]:  { portKey: 'UTXO_TRACKER_API_PORT',  probe: 'http_get', interval: '15s', timeout: '5s', retries: 3, startPeriod: '60s' },
    [XChainService.XCHAIN_INDEXER]:       { portKey: 'INDEXER_API_PORT',       probe: 'http_get', path: '/ready', interval: '15s', timeout: '5s', retries: 3, startPeriod: '60s', autoheal: true },
    [XChainService.XCHAIN_REGTEST_MINER]: { portKey: 'REGTEST_MINER_API_PORT', probe: 'jsonrpc_health', interval: '15s', timeout: '5s', retries: 3, startPeriod: '60s' },
    [HUB_MODULE_NAME]:                    { portKey: 'HUB_PORT',               probe: 'jsonrpc_health', interval: '15s', timeout: '5s', retries: 3, startPeriod: DEPENDENCY_HEALTH_START_PERIOD },
    [EXPLORER_MODULE_NAME]:               { portKey: 'EXPLORER_API_PORT_HTTP', probe: 'jsonrpc_ping', interval: '15s', timeout: '5s', retries: 3, startPeriod: DEPENDENCY_HEALTH_START_PERIOD },
    [SYNC_MODULE_NAME]:                   { portKey: 'SYNC_API_PORT',          probe: 'http_get', path: '/health', interval: '15s', timeout: '5s', retries: 3, startPeriod: '300s' }
}

function resolveStartPeriod(module, fallback) {
    const key = 'XCHAIN_NODE_HEALTH_START_PERIOD_'
        + String(module).toUpperCase().replace(/[^A-Z0-9]+/g, '_')
    const raw = (config.HEALTH_START_PERIOD_ENV || {})[key] || processEnv[key]
    if (!raw) return fallback
    const value = raw.trim()
    if (/^\d+(ms|s|m|h)$/.test(value)) return value
    if (/^\d+$/.test(value)) return value + 's'
    logger.warn('WARNING: ignoring ' + key + '=' + value
        + ': expected bare seconds (900) or a duration with an ms/s/m/h unit (900s)')
    return fallback
}

function healthcheckTarget(hc, port) {
    if (hc.probe === 'jsonrpc_ping' || hc.probe === 'jsonrpc_health') {
        const method = hc.probe === 'jsonrpc_health' ? 'health' : 'ping'
        return {
            url: `http://localhost:${port}/`,
            postData: `{"jsonrpc":"2.0","method":"${method}","id":1}`
        }
    }
    return { url: `http://localhost:${port}${hc.path || '/status'}` }
}

function buildHealthcheckArgs(module, environmentVariables) {
    const hc = SERVICE_HEALTHCHECK[module]
    if (!hc) return []
    const port = environmentVariables[hc.portKey]
    if (!port) {
        logger.warn('WARNING: no healthcheck for ' + module + ': env ' + hc.portKey + ' is unset')
        return []
    }
    const { url, postData } = healthcheckTarget(hc, port)
    return [
        '--health-cmd', healthcheckCommand({ url, postData, timeoutSeconds: parseInt(hc.timeout, 10), authEnv: hc.authEnv }),
        '--health-interval', hc.interval,
        '--health-timeout', hc.timeout,
        '--health-retries', String(hc.retries),
        '--health-start-period', resolveStartPeriod(module, hc.startPeriod)
    ]
}

module.exports = {
    configureDependencies,
    SERVICE_HEALTHCHECK,
    resolveStartPeriod,
    buildHealthcheckArgs
}
