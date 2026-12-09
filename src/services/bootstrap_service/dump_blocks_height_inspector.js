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
 * Read the blocks height from a streamed plaintext MariaDB dump.
 ********************************************************************/

'use strict'

const { Writable } = require('stream')
const { blocksDumpPrefixes } = require('../../db/dump_syntax')

const { create: CREATE_PREFIX, insert: INSERT_PREFIX, insertTable: INSERT_TABLE_PREFIX } = blocksDumpPrefixes()
const MAX_CREATE_BYTES = 1024 * 1024
const ASCII = {
    apostrophe: 0x27,
    backslash: 0x5c,
    comma: 0x2c,
    leftParen: 0x28,
    newline: 0x0a,
    rightParen: 0x29,
    semicolon: 0x3b,
    space: 0x20,
    tab: 0x09,
    carriageReturn: 0x0d
}

function startsWith(buffer, prefix) {
    return buffer.length <= prefix.length
        ? prefix.subarray(0, buffer.length).equals(buffer)
        : buffer.subarray(0, prefix.length).equals(prefix)
}

function isWhitespace(byte) {
    return byte === ASCII.space || byte === ASCII.tab || byte === ASCII.carriageReturn || byte === ASCII.newline
}

class BlocksHeightInspector extends Writable {
    constructor() {
        super({
            write: (...args) => this.writeChunk(...args),
            final: callback => this.finalize(callback)
        })
        this.verdict = { height: null, rows: 0, unreadable: [] }
        this.mode = 'probe'
        this.probe = []
        this.createBytes = []
        this.createLine = []
        this.createSize = 0
        this.sawCreate = false
        this.columnIndex = null
        this.columnCount = 0
        this.insert = null
    }

    fail(detail) {
        this.verdict.unreadable.push(detail)
    }

    resetLine() {
        this.mode = 'probe'
        this.probe = []
    }

    classifyProbe() {
        const probe = Buffer.from(this.probe)
        if (startsWith(probe, CREATE_PREFIX)) {
            if (probe.length === CREATE_PREFIX.length) {
                this.mode = 'create'
                this.createBytes = [...probe]
                this.createLine = [...probe]
                this.createSize = probe.length
            }
            return
        }
        if (startsWith(probe, INSERT_PREFIX)) {
            if (probe.length === INSERT_PREFIX.length) {
                if (!this.sawCreate) {
                    this.fail('blocks INSERT appeared without a readable CREATE TABLE')
                    this.mode = 'discard'
                } else {
                    this.mode = 'insert'
                    this.insert = { phase: 'between', fieldIndex: 0, token: [], escaped: false }
                }
            }
            return
        }
        // Refuse column-list or other blocks INSERT shapes rather than skip their rows.
        if (probe.length > INSERT_TABLE_PREFIX.length && startsWith(probe, INSERT_TABLE_PREFIX)) {
            this.fail('blocks INSERT is not in the plain VALUES shape')
            this.mode = 'discard'
            return
        }
        this.mode = 'skip'
        this.probe = []
    }

    appendCreate(byte) {
        this.createSize++
        if (this.createSize > MAX_CREATE_BYTES) {
            this.fail(`blocks CREATE TABLE exceeds ${MAX_CREATE_BYTES} bytes`)
            this.mode = 'discard'
            this.createBytes = []
            this.createLine = []
            return
        }
        this.createBytes.push(byte)
        this.createLine.push(byte)
    }

    finishCreateLine() {
        const line = Buffer.from(this.createLine).toString('utf8').replace(/\r$/, '')
        this.createLine = []
        if (!/;\s*$/.test(line)) return
        // End the CREATE at its terminator so a partition or other tail cannot swallow the rows.
        if (!/^\) ENGINE=.*;\s*$/.test(line)) {
            this.fail('blocks CREATE TABLE does not end at its ENGINE line')
            this.createBytes = []
            this.createSize = 0
            this.resetLine()
            return
        }

        const text = Buffer.from(this.createBytes).toString('utf8')
        const columns = text.split('\n').flatMap(entry => {
            const match = entry.match(/^\s*`([^`]+)`\s+/)
            return match ? [match[1]] : []
        })
        const positions = columns.flatMap((name, index) => name === 'block_index' ? [index] : [])
        if (this.sawCreate) this.fail('blocks dump contains more than one CREATE TABLE')
        if (positions.length !== 1 || columns.length === 0) {
            this.fail(`blocks columns are ${columns.join(',') || 'unreadable'}; expected exactly one block_index column`)
        } else if (!this.sawCreate) {
            this.sawCreate = true
            this.columnIndex = positions[0]
            this.columnCount = columns.length
        }
        this.createBytes = []
        this.createSize = 0
        this.resetLine()
    }

    parseBlockIndex(token, quoted) {
        if (quoted) throw new Error('block_index must be an unquoted non-negative integer or NULL')
        const value = Buffer.from(token).toString('ascii').trim()
        if (value === 'NULL') return
        if (!/^\d+$/.test(value)) throw new Error('block_index must be an unquoted non-negative integer or NULL')
        const height = BigInt(value)
        if (height > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('block_index exceeds the JavaScript safe integer range')
        this.verdict.rows++
        this.verdict.height = Math.max(this.verdict.height === null ? 0 : this.verdict.height, Number(height))
    }

    finishField(quoted) {
        const state = this.insert
        if (state.fieldIndex === this.columnIndex) this.parseBlockIndex(state.token, quoted)
        state.fieldIndex++
        state.token = []
    }

    finishTuple() {
        if (this.insert.fieldIndex !== this.columnCount)
            throw new Error(`blocks tuple has ${this.insert.fieldIndex} fields; expected ${this.columnCount}`)
        this.insert.phase = 'afterTuple'
    }

    consumeInsert(byte) {
        const state = this.insert
        if (state.phase === 'between') return this.consumeTupleStart(byte)
        if (state.phase === 'fieldStart') {
            if (isWhitespace(byte)) return
            if (byte === ASCII.apostrophe) {
                state.phase = 'quoted'
                state.escaped = false
                return
            }
            state.phase = 'unquoted'
        }
        if (state.phase === 'quoted' || state.phase === 'afterQuoted') return this.consumeQuoted(byte)
        if (state.phase === 'unquoted') return this.consumeUnquoted(byte)
        if (state.phase === 'afterTuple') return this.consumeAfterTuple(byte)
    }

    consumeTupleStart(byte) {
        if (isWhitespace(byte)) return
        if (byte !== ASCII.leftParen) throw new Error('expected blocks tuple start')
        this.insert.phase = 'fieldStart'
        this.insert.fieldIndex = 0
    }

    consumeQuoted(byte) {
        const state = this.insert
        if (state.phase === 'quoted') {
            if (state.escaped) {
                state.escaped = false
                return
            }
            if (byte === ASCII.backslash) {
                state.escaped = true
                return
            }
            if (byte === ASCII.apostrophe) state.phase = 'afterQuoted'
            return
        }
        if (state.phase === 'afterQuoted') {
            if (isWhitespace(byte)) return
            if (byte === ASCII.comma) {
                this.finishField(true)
                state.phase = 'fieldStart'
                return
            }
            if (byte === ASCII.rightParen) {
                this.finishField(true)
                this.finishTuple()
                return
            }
            throw new Error('unexpected bytes after quoted blocks value')
        }
    }

    consumeUnquoted(byte) {
        const state = this.insert
        if (byte === ASCII.apostrophe) throw new Error('unexpected quote in unquoted blocks value')
        if (byte === ASCII.comma) {
            this.finishField(false)
            state.phase = 'fieldStart'
            return
        }
        if (byte === ASCII.rightParen) {
            this.finishField(false)
            this.finishTuple()
            return
        }
        if (state.fieldIndex === this.columnIndex) state.token.push(byte)
    }

    consumeAfterTuple(byte) {
        if (isWhitespace(byte)) return
        if (byte === ASCII.comma) {
            this.insert.phase = 'between'
            return
        }
        if (byte === ASCII.semicolon) {
            this.mode = 'insertDone'
            return
        }
        throw new Error('expected blocks tuple separator or INSERT terminator')
    }

    consumeByte(byte) {
        if (this.mode === 'probe') {
            if (byte === ASCII.newline) {
                if (this.probe.length >= INSERT_TABLE_PREFIX.length) this.fail('blocks INSERT line ended before VALUES')
                this.probe = []
                return
            }
            this.probe.push(byte)
            this.classifyProbe()
            return
        }
        if (this.mode === 'skip' || this.mode === 'discard') {
            if (byte === ASCII.newline) this.resetLine()
            return
        }
        if (this.mode === 'create') {
            this.appendCreate(byte)
            if (this.mode === 'create' && byte === ASCII.newline) this.finishCreateLine()
            return
        }
        if (this.mode === 'insertDone') {
            if (byte === ASCII.newline) this.resetLine()
            else if (!isWhitespace(byte)) {
                this.fail('unexpected bytes after blocks INSERT terminator')
                this.mode = 'discard'
            }
            return
        }
        try {
            this.consumeInsert(byte)
        } catch (err) {
            this.fail(`could not parse blocks INSERT: ${err.message}`)
            this.mode = 'discard'
        }
    }

    writeChunk(chunk, encoding, callback) {
        for (const byte of chunk) this.consumeByte(byte)
        callback()
    }

    finalize(callback) {
        if (this.mode === 'create') this.fail('dump ended inside blocks CREATE TABLE')
        if (this.mode === 'insert') this.fail('dump ended inside blocks INSERT')
        callback()
    }

    getVerdict() {
        return {
            height: this.verdict.height,
            rows: this.verdict.rows,
            unreadable: [...this.verdict.unreadable]
        }
    }
}

function createDumpBlocksHeightInspector() {
    return new BlocksHeightInspector()
}

module.exports = { createDumpBlocksHeightInspector }
