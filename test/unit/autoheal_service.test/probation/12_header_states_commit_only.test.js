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

const fs         = require('fs')
const path       = require('path')
const { expect } = require('chai')

describe('Autoheal header recovery rule', () => {
    it('states that only a post-restart commit clears ready indexer history', () => {
        const source = fs.readFileSync(path.resolve(__dirname, '../../../../src/services/autoheal_service.js'), 'utf8')
        const header = source.slice(0, source.indexOf('const { db }'))
            .replace(/^\s*\* ?/gm, '').replace(/\s+/g, ' ').toLowerCase()
        expect(header).to.not.include('or a ready status')
        expect(header).to.include('a ready status without a post-restart commit keeps the count')
    })
})
