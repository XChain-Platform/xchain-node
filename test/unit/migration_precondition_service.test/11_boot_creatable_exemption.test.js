'use strict'

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const BRIDGE = '2026-09-12-bridge-tables.sql'
const LIST_SHARE = '2026-09-30-list-share-tables.sql'

function classifierCases({ expect, sinon, bootCreatableMigrations }) {
    const migrations = '/fixture/src/sql/migrations'
    const classify = (raw, definitions = ['alpha']) => bootCreatableMigrations(migrations, ['change.sql'], {
        readFileSync: sinon.stub().returns(raw),
        existsSync: sinon.stub().callsFake(file => definitions.some(name => file.endsWith('/' + name + '.sql')))
    })

    it('accepts only idempotent CREATE statements backed by declared tables', () => {
        expect(classify('-- header; ALTER ignored\nCREATE TABLE IF NOT EXISTS `alpha` (id INT);'))
            .to.deep.equal(['change.sql'])
        expect(classify('/* ALTER TABLE hidden; */ CREATE TABLE IF NOT EXISTS alpha (id INT);'))
            .to.deep.equal(['change.sql'])
    })

    it('fails closed on a missing definition or any non-CREATE statement', () => {
        expect(classify('CREATE TABLE IF NOT EXISTS alpha (id INT);', [])).to.deep.equal([])
        expect(classify('CREATE TABLE alpha (id INT);')).to.deep.equal([])
        expect(classify('CREATE TABLE IF NOT EXISTS alpha (id INT); ALTER TABLE alpha ADD x INT;'))
            .to.deep.equal([])
    })
}

function guardCases({ expect, XChainService, assertRequiredMigrationsApplied, makeDeps }) {
    it('exempts a boot-creatable indexer file but not a decoder file', async () => {
        const indexer = makeDeps({ required: [BRIDGE], applied: [] })
        indexer.bootCreatableMigrations.returns([BRIDGE])
        const result = await assertRequiredMigrationsApplied(
            XChainService.XCHAIN_INDEXER, 'bitcoin', 'mainnet', 'master', indexer)
        expect(result.ok).to.equal(true)
        expect(result.missing).to.deep.equal([])

        const decoder = makeDeps({ required: [BRIDGE], applied: [] })
        decoder.bootCreatableMigrations.returns([BRIDGE])
        let thrown = null
        try {
            await assertRequiredMigrationsApplied(
                XChainService.XCHAIN_DECODER, 'bitcoin', 'mainnet', 'master', decoder)
        } catch (err) { thrown = err }
        expect(thrown).to.be.an('error')
        expect(thrown.message).to.include(BRIDGE)
    })

    it('still refuses non-creatable files from a mixed missing set', async () => {
        const widen = '2026-07-24-pubkeys-widen-uncompressed.sql'
        const deps = makeDeps({ required: [BRIDGE, widen], applied: [] })
        deps.bootCreatableMigrations.returns([BRIDGE])
        let thrown = null
        try {
            await assertRequiredMigrationsApplied(
                XChainService.XCHAIN_INDEXER, 'bitcoin', 'mainnet', 'master', deps)
        } catch (err) { thrown = err }
        expect(thrown).to.be.an('error')
        expect(thrown.message).to.include(widen).and.not.include(BRIDGE)
    })
}

function realTreeCase({ path, expect, listDeployPreconditionMigrations,
                        bootCreatableMigrations, INDEXER_MIGRATIONS, INDEXER_PRESENT }) {
    it('classifies exactly the two CREATE-only files in the real indexer tree', function () {
        if (!INDEXER_PRESENT) return this.skip()
        const required = listDeployPreconditionMigrations(INDEXER_MIGRATIONS)
        expect(bootCreatableMigrations(INDEXER_MIGRATIONS, required))
            .to.have.members([BRIDGE, LIST_SHARE])
        expect(path.basename(INDEXER_MIGRATIONS)).to.equal('migrations')
    })
}

module.exports = function registerBootCreatable(deps) {
    describe('boot-creatable migration exemption', function () {
        classifierCases(deps)
        guardCases(deps)
        realTreeCase(deps)
    })
}
