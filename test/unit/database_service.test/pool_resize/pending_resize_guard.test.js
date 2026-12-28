'use strict'

// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the rest of the CLI may do to the database while a resize is unfinished.

const fs = require('fs')
const os = require('os')
const path = require('path')
const { sinon, expect, makeStubs, loadDatabaseService } = require('../helpers/harness')

describe('db pool resize: unfinished resize guard', function () {
    it('creates no database container while a pool resize is unfinished', async function () {
        const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-pending-'))
        fs.writeFileSync(path.join(stateDir, 'db-pool-resize-journal.json'), '{}')
        const stubs = makeStubs({ getDbRootPassword: sinon.stub().returns('rootpass') })
        stubs.execFileAsync.onFirstCall().rejects(new Error('No such container'))
        const ds = loadDatabaseService(stubs, { XCHAIN_NODE_LOCK_DIR: stateDir })
        let threw = null
        try {
            await ds.buildDatabaseModule('', '')
        } catch (err) { threw = err }
        expect(threw && threw.message).to.match(/db-pool-resize/)
        const verbs = stubs.execFileAsync.getCalls().map(call => call.args[1] && call.args[1][0])
        expect(verbs).to.not.include.members(['pull'])
        expect(verbs).to.not.include.members(['run'])
        expect(stubs.forceRemoveContainerByName.called).to.equal(false)
    })
})
