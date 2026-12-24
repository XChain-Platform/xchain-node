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
 * Run both dump inspectors over real mariadb-dump 11.8 and 10.11 output.
 ********************************************************************/

'use strict'

const fs = require('fs')
const path = require('path')
const { expect } = require('chai')
const {
    createDumpBlocksHeightInspector
} = require('../../../../src/services/bootstrap_service/dump_blocks_height_inspector')
const {
    createDumpSyncStateInspector
} = require('../../../../src/services/bootstrap_service/dump_sync_state_inspector')

// Read captures trimmed only by deleting whole tuple lines; every other byte is mariadb-dump's.
const FIXTURES = path.join(__dirname, '../../../fixtures/mariadb_dump')

function fixture(name) {
    return fs.readFileSync(path.join(FIXTURES, name))
}

async function run(stream, bytes, chunkSizes = [bytes.length || 1]) {
    const finished = new Promise((resolve, reject) => {
        stream.on('finish', resolve)
        stream.on('error', reject)
    })
    let at = 0
    let chunk = 0
    while (at < bytes.length) {
        const size = chunkSizes[chunk++ % chunkSizes.length]
        stream.write(bytes.subarray(at, at + size))
        at += size
    }
    stream.end()
    await finished
    return stream.getVerdict()
}

const blocks = (bytes, sizes) => run(createDumpBlocksHeightInspector(), bytes, sizes)
const syncState = (bytes, sizes) => run(createDumpSyncStateInspector(), bytes, sizes)

function cutAfter(bytes, marker) {
    const text = bytes.toString('utf8')
    const at = text.indexOf(marker)
    expect(at, `fixture carries ${marker}`).to.be.greaterThan(-1)
    return Buffer.from(text.slice(0, at + marker.length))
}

describe('real mariadb-dump fixtures', function () {
    describe('blocks height inspector layouts', function () {
        it('reads the 11.8 decoder layout across multi-statement extended inserts', async function () {
            expect(await blocks(fixture('decoder_blocks_11.8.sql')))
                .to.deep.equal({ height: 120000, rows: 24, unreadable: [] })
        })

        it('reads the 10.11 decoder layout across multi-statement extended inserts', async function () {
            expect(await blocks(fixture('decoder_blocks_10.11.sql')))
                .to.deep.equal({ height: 120000, rows: 24, unreadable: [] })
        })

        it('reads the 11.8 indexer layout with block_index second and NULL rows skipped', async function () {
            expect(await blocks(fixture('indexer_blocks_11.8.sql')))
                .to.deep.equal({ height: 90005, rows: 35, unreadable: [] })
        })

        it('reports an empty real blocks table as no height', async function () {
            expect(await blocks(fixture('empty_blocks_11.8.sql')))
                .to.deep.equal({ height: null, rows: 0, unreadable: [] })
        })

        it('gives the same verdict for real bytes split at any chunk boundary', async function () {
            for (const name of ['decoder_blocks_11.8.sql', 'decoder_blocks_10.11.sql', 'indexer_blocks_11.8.sql']) {
                const bytes = fixture(name)
                const whole = await blocks(bytes)
                expect(await blocks(bytes, [1]), name).to.deep.equal(whole)
                expect(await blocks(bytes, [3, 17, 1, 29, 2]), name).to.deep.equal(whole)
            }
        })
    })
})

describe('real mariadb-dump fixtures', function () {
    describe('blocks height inspector refusals', function () {
        it('fails closed on real bytes truncated inside or at the end of a statement', async function () {
            const bytes = fixture('decoder_blocks_11.8.sql')
            const midStatement = await blocks(cutAfter(bytes, '(95932,1600095932,191864,191865),\n'))
            expect(midStatement.unreadable.join(' ')).to.match(/ended inside blocks INSERT/)
            const noTerminator = await blocks(cutAfter(bytes, '(120000,1600120000,240000,240001)'))
            expect(noTerminator.unreadable.join(' ')).to.match(/ended inside blocks INSERT/)
            const bareValues = await blocks(cutAfter(bytes, 'INSERT INTO `blocks` VALUES\n'))
            expect(bareValues.unreadable.join(' ')).to.match(/ended inside blocks INSERT/)
        })

        it('refuses a blocks INSERT that is not the plain VALUES shape', async function () {
            const text = fixture('decoder_blocks_11.8.sql').toString('utf8').replace(
                'INSERT INTO `blocks` VALUES\n(33397,',
                'INSERT INTO `blocks` (`block_index`, `block_time`, `block_hash_id`, `previous_block_hash_id`) VALUES\n(33397,')
            const verdict = await blocks(Buffer.from(text))
            expect(verdict.unreadable.join(' ')).to.match(/not in the plain VALUES shape/)
        })

        it('fails closed on a quoted block_index or a partitioned CREATE in real bytes', async function () {
            const text = fixture('decoder_blocks_11.8.sql').toString('utf8')
            const quoted = await blocks(Buffer.from(text.replace('(33397,', "('33397',")))
            expect(quoted.unreadable.join(' ')).to.match(/unquoted non-negative integer/)
            const partitioned = await blocks(Buffer.from(text.replace(
                ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb3 COLLATE=utf8mb3_unicode_ci;\n/*!40101 SET character_set_client = @saved_cs_client */;\n\n--\n-- Dumping data for table `blocks`',
                ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb3 COLLATE=utf8mb3_unicode_ci\n PARTITION BY HASH (`block_index`)\nPARTITIONS 4;\n/*!40101 SET character_set_client = @saved_cs_client */;\n\n--\n-- Dumping data for table `blocks`')))
            expect(partitioned.height).to.equal(null)
            expect(partitioned.unreadable.join(' ')).to.match(/does not end at its ENGINE line/)
        })
    })
})

describe('real mariadb-dump fixtures', function () {
    describe('sync_state inspector', function () {
        it('recognizes the unedited real statement header on both server versions', async function () {
            for (const name of ['decoder_blocks_11.8.sql', 'decoder_blocks_10.11.sql']) {
                const verdict = await syncState(fixture(name))
                expect(verdict.unreadable.join(' '), name).to.match(/INSERT appeared without a readable CREATE TABLE/)
            }
        })

        it('counts a halt_pending row in the real 11.8 statement-per-line layout', async function () {
            expect(await syncState(fixture('decoder_halt_pending_11.8.sql')))
                .to.deep.equal({ pendingHalt: 1, pendingRewind: 0, rollbackGuardInvalid: 0, unreadable: [] })
        })

        it('gives the same verdict for real bytes split at any chunk boundary', async function () {
            const bytes = fixture('decoder_halt_pending_11.8.sql')
            const whole = await syncState(bytes)
            expect(await syncState(bytes, [1])).to.deep.equal(whole)
            expect(await syncState(bytes, [5, 2, 31])).to.deep.equal(whole)
        })

        it('fails closed when a real statement is truncated or has no tuples', async function () {
            const bytes = fixture('decoder_halt_pending_11.8.sql')
            const truncated = await syncState(cutAfter(bytes, "'2026-12-08 00:00:00'),\n"))
            expect(truncated.pendingHalt).to.equal(0)
            expect(truncated.unreadable.join(' ')).to.match(/could not parse sync_state INSERT/)
            const noTuples = Buffer.from(bytes.toString('utf8').replace(
                /INSERT INTO `sync_state` VALUES\n(?:[^\n]*\n)*?[^\n]*;\n/,
                'INSERT INTO `sync_state` VALUES\n'))
            expect((await syncState(noTuples)).unreadable.join(' ')).to.match(/could not parse sync_state INSERT/)
        })

        it('refuses a sync_state INSERT that is not the plain VALUES shape', async function () {
            const text = fixture('decoder_halt_pending_11.8.sql').toString('utf8').replace(
                'INSERT INTO `sync_state` VALUES\n',
                'INSERT INTO `sync_state` (`state_key`, `state_value`, `updated_at`) VALUES\n')
            const verdict = await syncState(Buffer.from(text))
            expect(verdict.unreadable.join(' ')).to.match(/not in the plain VALUES shape/)
        })
    })
})
