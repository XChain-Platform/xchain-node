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
const { haltRefusal } = require('../../../src/services/validator_stake_service/spend_halt')

function absent(marker) {
    throw Object.assign(new Error('missing ' + marker), { code: 'ENOENT' })
}

describe('validator spend halt', function () {
    it('halts on any non-empty environment value', function () {
        expect(haltRefusal({ env: { XCHAIN_SPEND_HALT: 'false' }, configDir: '/config', statSync: absent }))
            .to.include('SPENDING IS HALTED').and.to.include('false')
    })

    it('ignores empty environment values and absent markers', function () {
        expect(haltRefusal({ env: { XCHAIN_SPEND_HALT: '  ' }, configDir: '/config', statSync: absent })).to.equal(null)
    })

    it('halts on the node marker and reports its reason', function () {
        const refusal = haltRefusal({ env: {}, configDir: '/config', statSync() {}, readFileSync: () => 'maintenance' })
        expect(refusal).to.include('/config/SPEND-HALT').and.to.include('maintenance')
    })

    it('halts closed when a marker cannot be inspected', function () {
        const statSync = () => { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }) }
        expect(haltRefusal({ env: {}, configDir: '/config', statSync })).to.include('cannot verify marker')
    })

    it('checks an additional marker without replacing the node marker', function () {
        const statSync = marker => { if (marker === '/config/SPEND-HALT') absent(marker) }
        const refusal = haltRefusal({ env: { XCHAIN_SPEND_HALT_FILE: '/shared/halt' }, configDir: '/config',
            statSync, readFileSync: () => 'shared stop' })
        expect(refusal).to.include('/shared/halt').and.to.include('shared stop')
    })
})
