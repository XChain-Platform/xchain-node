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

// Guards the contract HubService's config-push retry loop depends on for its
// error message.
//
// THE DEFECT THIS EXISTS FOR. `callRpc()` catches its own transport errors and
// returns null, so `updateConfig()` reports failure by RETURNING FALSE rather
// than throwing. The retry loop only recorded a cause in its `catch`, so the
// one path that never throws - a 401 from a key-enforcing hub - printed
// "There was a problem trying to update a config in the xchain-hub module"
// and nothing else, dropping the single most informative fact about the
// failure. Observed verbatim during a real regtest hub deploy on 2026-08-30.
// `lastFailures` already carried the reason; the loop simply never read it.
//
// SCOPE. These tests pin the connector half: a non-throwing failure still
// records WHY, per endpoint. They do not drive `updateHubOrExplorer` itself,
// which needs docker, a module registry and a live status snapshot; the loop's
// use of `lastFailures` is a four-line read guarded by this contract holding.

const { expect } = require('chai')
const http       = require('http')
const HubConnector = require('../../src/services/hub_connector')

function server(handler) {
    return new Promise((resolve) => {
        const s = http.createServer(handler)
        s.listen(0, '127.0.0.1', () => resolve(s))
    })
}

describe('HubConnector: a non-throwing failure still records why', () => {
    let srv

    afterEach(async () => {
        if (srv) await new Promise((r) => srv.close(r))
        srv = null
    })

    it('a 401 makes updateConfig return false AND records the status in lastFailures', async () => {
        srv = await server((req, res) => { res.writeHead(401); res.end('unauthorized') })
        const c = new HubConnector('127.0.0.1', srv.address().port)

        const ok = await c.updateConfig({ any: 'config' })

        // This is the shape that fooled the retry loop: falsy, but nothing thrown.
        expect(ok).to.equal(false)
        expect(c.lastFailures).to.be.an('array').that.is.not.empty
        expect(c.lastFailures.join('; ')).to.match(/401/)
        expect(c.lastFailureStatuses).to.deep.equal([401])
    })

    it('an unreachable endpoint records the connection code, not a bare null', async () => {
        // Bind then immediately close, so the port is almost certainly dead.
        srv = await server((req, res) => res.end())
        const port = srv.address().port
        await new Promise((r) => srv.close(r))
        srv = null

        const c = new HubConnector('127.0.0.1', port)
        const ok = await c.updateConfig({ any: 'config' })

        expect(ok).to.equal(false)
        expect(c.lastFailures.join('; ')).to.match(/ECONNREFUSED|ECONNRESET|socket hang up/)
        expect(c.lastFailureStatuses).to.deep.equal([null])
    })

})

describe('HubConnector: malformed success responses still record why', () => {
    let srv, fallbackSrv

    afterEach(async () => {
        if (srv) await new Promise((r) => srv.close(r))
        if (fallbackSrv) await new Promise((r) => fallbackSrv.close(r))
        srv = null
        fallbackSrv = null
    })

    it('a 200 JSON-RPC error records the status and error detail', async () => {
        srv = await server((req, res) => {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({
                jsonrpc: '2.0', id: 1,
                error: { code: -32601, message: 'Method not found' }
            }))
        })
        const c = new HubConnector('127.0.0.1', srv.address().port)

        expect(await c.updateConfig({})).to.equal(false)
        expect(c.lastFailures.join('; ')).to.include('HTTP 200')
        expect(c.lastFailures.join('; ')).to.include('Method not found')
        expect(c.lastFailureStatuses).to.deep.equal([200])
    })

    it('a 200 non-JSON body records the missing result without copying the body', async () => {
        srv = await server((req, res) => {
            res.writeHead(200, { 'content-type': 'text/html' })
            res.end('<html>proxy-only-marker</html>')
        })
        const c = new HubConnector('127.0.0.1', srv.address().port)

        expect(await c.updateConfig({})).to.equal(false)
        expect(c.lastFailures.join('; ')).to.include('HTTP 200')
        expect(c.lastFailures.join('; ')).to.include('no JSON-RPC result')
        expect(c.lastFailures.join('; ')).not.to.include('proxy-only-marker')
    })
})

describe('HubConnector: malformed success responses still record why', () => {
    let srv, fallbackSrv

    afterEach(async () => {
        if (srv) await new Promise((r) => srv.close(r))
        if (fallbackSrv) await new Promise((r) => fallbackSrv.close(r))
        srv = null
        fallbackSrv = null
    })

    it('a null result records its cause and status', async () => {
        srv = await server((req, res) => {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: null }))
        })
        const c = new HubConnector('127.0.0.1', srv.address().port)

        expect(await c.updateConfig({})).to.equal(false)
        expect(c.lastFailures.join('; ')).to.include('HTTP 200')
        expect(c.lastFailures.join('; ')).to.include('null JSON-RPC result')
        expect(c.lastFailureStatuses).to.deep.equal([200])
    })

    it('falls back after a null result', async () => {
        srv = await server((req, res) => res.end(JSON.stringify({ result: null })))
        fallbackSrv = await server((req, res) => res.end(JSON.stringify({ result: { status: 'success' } })))
        const urls = [srv, fallbackSrv].map(s => 'http://127.0.0.1:' + s.address().port)
        const c = new HubConnector(urls)

        expect(await c.updateConfig({})).to.equal(true)
        expect(c.lastFailures.join('; ')).to.include('null JSON-RPC result')
    })

    it('a 503 null result records the malformed response', async () => {
        srv = await server((req, res) => {
            res.writeHead(503, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: null }))
        })
        const c = new HubConnector('127.0.0.1', srv.address().port)

        expect(await c.updateConfig({})).to.equal(false)
        expect(c.lastFailures.join('; ')).to.include('null JSON-RPC result')
        expect(c.lastFailureStatuses).to.deep.equal([503])
    })
})

describe('HubConnector: a hub answer carrying an error is not a delivered push', () => {
    let srv

    afterEach(async () => {
        if (srv) await new Promise((r) => srv.close(r))
        srv = null
    })

    function answer(result) {
        return server((req, res) => {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result }))
        })
    }

    it('a {error} result (PBFT not-the-leader) makes updateConfig false and records the text', async () => {
        srv = await answer({ error: 'Not the leader for seq 256 (leader: abc)' })
        const c = new HubConnector('127.0.0.1', srv.address().port)

        const ok = await c.updateConfig({})

        expect(ok).to.equal(false)
        expect(c.lastFailures.join('; ')).to.include('Not the leader for seq 256')
        expect(c.lastFailureStatuses).to.deep.equal([null])
    })

    it('a non-string error value still fails the push', async () => {
        srv = await answer({ error: { message: 'boom' } })
        const c = new HubConnector('127.0.0.1', srv.address().port)

        expect(await c.updateConfig({})).to.equal(false)
        expect(c.lastFailures.join('; ')).to.include('boom')
    })

    it('control: a {status:success} result still reads as delivered', async () => {
        srv = await answer({ status: 'success' })
        const c = new HubConnector('127.0.0.1', srv.address().port)

        expect(await c.updateConfig({})).to.equal(true)
        expect(c.lastFailures).to.be.empty
        expect(c.lastFailureStatuses).to.be.empty
    })
})

describe('HubConnector: a hub answer carrying an error is not a delivered push', () => {
    let srv

    afterEach(async () => {
        if (srv) await new Promise((r) => srv.close(r))
        srv = null
    })

    function answer(result) {
        return server((req, res) => {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result }))
        })
    }

    it('rejects malformed config acknowledgements', async () => {
        for (const result of [false, {}, true, { status: 'degraded', db: false }]) {
            srv = await answer(result)
            const c = new HubConnector('127.0.0.1', srv.address().port)
            expect(await c.updateConfig({})).to.equal(false)
            expect(c.lastFailures.join('; ')).to.include('unexpected updateconfig result')
            expect(c.lastFailureStatuses).to.deep.equal([null])
            await new Promise((r) => srv.close(r))
            srv = null
        }
    })

    it('rejects a degraded 503 body as a config acknowledgement', async () => {
        srv = await server((req, res) => {
            res.writeHead(503, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ result: { status: 'degraded', db: false } }))
        })
        const c = new HubConnector('127.0.0.1', srv.address().port)

        expect(await c.updateConfig({})).to.equal(false)
        expect(c.lastFailures.join('; ')).to.include('unexpected updateconfig result')
        expect(c.lastFailureStatuses).to.deep.equal([null])
    })
})

describe('HubConnector: a non-throwing failure still records why', () => {
    let srv

    afterEach(async () => {
        if (srv) await new Promise((r) => srv.close(r))
        srv = null
    })

    it('names every endpoint it tried, so a multi-endpoint failure is diagnosable', async () => {
        srv = await server((req, res) => { res.writeHead(401); res.end('nope') })
        const live = 'http://127.0.0.1:' + srv.address().port
        const dead = 'http://127.0.0.1:1'
        const c = new HubConnector([live, dead])

        const ok = await c.updateConfig({ any: 'config' })

        expect(ok).to.equal(false)
        expect(c.lastFailures).to.have.lengthOf(2)
        expect(c.lastFailures.join('; ')).to.include(live)
        expect(c.lastFailures.join('; ')).to.include(dead)
        expect(c.lastFailureStatuses).to.deep.equal([401, null])
    })

    it('records both a 200 without a result and an unreachable endpoint', async () => {
        srv = await server((req, res) => {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end('{}')
        })
        const live = 'http://127.0.0.1:' + srv.address().port
        const dead = 'http://127.0.0.1:1'
        const c = new HubConnector([live, dead])

        expect(await c.updateConfig({})).to.equal(false)
        expect(c.lastFailures).to.have.lengthOf(2)
        expect(c.lastFailures.join('; ')).to.include(live)
        expect(c.lastFailures.join('; ')).to.include(dead)
    })

    it('a successful push clears the previous failures rather than leaving them stale', async () => {
        srv = await server((req, res) => {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { status: 'success' } }))
        })
        const c = new HubConnector('127.0.0.1', srv.address().port)
        c.lastFailures = ['stale → from an earlier call']
        c.lastFailureStatuses = [401]

        const ok = await c.updateConfig({ any: 'config' })

        // A stale reason attached to a later success would send an operator
        // chasing a failure that already resolved.
        expect(ok).to.equal(true)
        expect(c.lastFailures).to.be.an('array').that.is.empty
        expect(c.lastFailureStatuses).to.be.an('array').that.is.empty
    })
})
