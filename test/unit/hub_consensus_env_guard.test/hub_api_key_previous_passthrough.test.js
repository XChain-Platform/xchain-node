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

const { expect } = require('chai')
const { bindEnvViews } = require('../../../src/config/env_views')
const { HUB_PASSTHROUGH_VARS } = require('../../../src/services/config_service/networks')
const { makeServiceWithConfig, HUB_MODULE_NAME } = require('../config_service.test/helpers.test')

const NAME = 'HUB_API_KEY_PREVIOUS'
const FIXTURE_VALUE = 'fixture-previous-value'

async function withHostValue(value, fn) {
    const saved = process.env[NAME]
    if (value === undefined) delete process.env[NAME]
    else process.env[NAME] = value
    try {
        await fn()
    } finally {
        if (saved === undefined) delete process.env[NAME]
        else process.env[NAME] = saved
    }
}

function hubConfig() {
    return makeServiceWithConfig('').getDefaultConfig(HUB_MODULE_NAME, null, null)
}

describe('hub rotation key passthrough', () => {
    it('is declared in the hub passthrough list', () => {
        expect(HUB_PASSTHROUGH_VARS).to.include(NAME)
    })

    it('is answered by the host env view', () => {
        const views = bindEnvViews({ read: n => ({ [NAME]: FIXTURE_VALUE })[n], copy: () => ({}) })
        expect(views.HUB_PASSTHROUGH_ENV[NAME]).to.equal(FIXTURE_VALUE)
    })

    it('reaches the hub container env when set', async () => {
        await withHostValue(FIXTURE_VALUE, async () => {
            expect(await hubConfig()).to.have.property(NAME, FIXTURE_VALUE)
        })
    })

    it('is absent from the hub container env when unset', async () => {
        await withHostValue(undefined, async () => {
            expect(await hubConfig()).to.not.have.property(NAME)
        })
    })

    it('is absent from the hub container env when empty', async () => {
        await withHostValue('', async () => {
            expect(await hubConfig()).to.not.have.property(NAME)
        })
    })
})
