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
 * Verify snapshot-exact height inspection of streamed MariaDB dumps.
 ********************************************************************/

'use strict'

const { expect } = require('chai')
const {
    createDumpBlocksHeightInspector
} = require('../../../../src/services/bootstrap_service/dump_blocks_height_inspector')

const DECODER_CREATE = [
    'CREATE TABLE `blocks` (',
    '  `block_index` bigint(20) unsigned NOT NULL,',
    '  `block_hash` varchar(128) NOT NULL,',
    '  `payload` longtext DEFAULT NULL,',
    '  PRIMARY KEY (`block_index`)',
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;',
    ''
].join('\n')

const INDEXER_CREATE = [
    'CREATE TABLE `blocks` (',
    '  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,',
    '  `block_index` bigint(20) unsigned DEFAULT NULL,',
    '  `payload` longtext DEFAULT NULL,',
    '  PRIMARY KEY (`id`)',
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;',
    ''
].join('\n')

async function inspect(input, chunkSizes = [Buffer.byteLength(input)]) {
    const stream = createDumpBlocksHeightInspector()
    const finished = new Promise((resolve, reject) => {
        stream.on('finish', resolve)
        stream.on('error', reject)
    })
    const bytes = Buffer.from(input)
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

describe('dump blocks height inspector', function () {
    it('reads decoder and indexer schemas without hard-coding the column position', async function () {
        expect(await inspect(DECODER_CREATE +
            "INSERT INTO `blocks` VALUES (7,'h7',NULL),(105,'h105','last'),(12,'h12',NULL);\n"))
            .to.deep.equal({ height: 105, rows: 3, unreadable: [] })
        expect(await inspect(INDEXER_CREATE +
            "INSERT INTO `blocks` VALUES (1,NULL,'pending'),(2,44,'done'),(3,9,NULL);\n"))
            .to.deep.equal({ height: 44, rows: 2, unreadable: [] })
    })

    it('keeps tuple syntax inside quoted fields from desynchronizing the stream', async function () {
        const input = DECODER_CREATE + "INSERT INTO `blocks` VALUES " +
            "(8,'h8','contains ),( and \\' quote and \\\\ slash')," +
            "(19,'h19','tail');\n"
        const whole = await inspect(input)
        expect(whole).to.deep.equal({ height: 19, rows: 2, unreadable: [] })
        expect(await inspect(input, [1, 2, 7, 3, 11])).to.deep.equal(whole)
    })

    it('ignores other tables and reports an absent blocks table as empty', async function () {
        const other = "CREATE TABLE `sync_state` (`state_key` text);\n" +
            "INSERT INTO `sync_state` VALUES ('block_index');\n"
        expect(await inspect(other)).to.deep.equal({ height: null, rows: 0, unreadable: [] })
    })

    it('fails closed on missing schema, malformed tuples, and invalid indexes', async function () {
        const missing = await inspect("INSERT INTO `blocks` VALUES (1,'h',NULL);\n")
        expect(missing.unreadable.join(' ')).to.match(/without a readable CREATE TABLE/)

        const malformed = await inspect(DECODER_CREATE +
            "INSERT INTO `blocks` VALUES (1,'unterminated,NULL);\n")
        expect(malformed.unreadable.join(' ')).to.match(/ended inside blocks INSERT|unterminated/)

        const invalid = await inspect(DECODER_CREATE +
            "INSERT INTO `blocks` VALUES (nope,'h',NULL);\n")
        expect(invalid.unreadable.join(' ')).to.match(/non-negative integer/)

        const unsafe = await inspect(DECODER_CREATE +
            "INSERT INTO `blocks` VALUES (9007199254740992,'h',NULL);\n")
        expect(unsafe.unreadable.join(' ')).to.match(/safe integer/)
    })

    it('streams a large blocks table without a total-byte limit', async function () {
        this.timeout(10000)
        const lines = []
        for (let start = 0; start < 200000; start += 1000) {
            const tuples = []
            for (let height = start; height < start + 1000; height++)
                tuples.push(`(${height},'h${height}',NULL)`)
            lines.push(`INSERT INTO \`blocks\` VALUES ${tuples.join(',')};`)
        }
        const verdict = await inspect(DECODER_CREATE + lines.join('\n') + '\n', [13, 4093, 2, 65521])
        expect(verdict).to.deep.equal({ height: 199999, rows: 200000, unreadable: [] })
    })
})
