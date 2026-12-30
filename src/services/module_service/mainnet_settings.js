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
 * XChain Node - Module Service
 * Settings a mainnet service cannot start without
 ********************************************************************/

const { readContainerEnv } = require('./carry_container_env')
const { completePlainMainnetHubEnv, startsPlainMainnetHub } = require('../hub_service/plain_mainnet_hub')
const { applyCheckpointPin } = require('../config_service/checkpoint_pin')
const { applyMainnetHubSource, stopFollowersOfLocalHub } = require('../mainnet_hub_source')

// Supply the settings only where nothing set them.
// They are added after the carry, so a value the old container holds is seen first.
async function supplyMainnetSettings(module, coin, network, configured, carried, containerName, deps) {
    const { HUB_MODULE_NAME, config, db, execFileAsync, stopModuleContainer, stopContainerByName, getContainerStopSettings } = deps
    if (module === HUB_MODULE_NAME && String(carried.env.HUB_NETWORK || '').toLowerCase() === 'mainnet') {
        const containerEnv = await readContainerEnv(containerName, { execFileAsync })
        const env = await completePlainMainnetHubEnv(carried.env, containerEnv, { droppedKeys: carried.droppedKeys })
        if (startsPlainMainnetHub(env, containerEnv)) {
            await stopFollowersOfLocalHub({ db, execFileAsync, stopIndexer: (...target) =>
                stopModuleContainer(stopContainerByName, ...target, undefined, getContainerStopSettings) })
        }
        return env
    }
    const env = applyCheckpointPin({ module, coin, network, configured, env: carried.env, hostEnv: config.hostEnv() })
    return applyMainnetHubSource({ module, network, configured, env })
}

module.exports = { supplyMainnetSettings }
