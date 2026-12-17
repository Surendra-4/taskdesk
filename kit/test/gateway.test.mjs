// The connector gateway (lib/gateway.mjs) and server mode on the Mac (use-server / use-local, lib/export.mjs).
// Real HTTP on 127.0.0.1, a fake stdio MCP server, a fake OAuth service; HOME / TASKDESK_KIT_HOME are temp folders.
// Run: node --test test/*.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'taskdesk')
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ckgw-')))
process.env.HOME = root
process.env.TASKDESK_KIT_HOME = path.join(root, '.config', 'taskdesk')
process.env.TASKDESK_KIT_SECRETS = 'file'
const gw = await import('../lib/gateway.mjs')

const TOKEN = 'gw-test-token-0123456789'
const BOB = 'bob-token-abcdefghijklmn'
const listening = s => new Promise(r => (s.listening ? r() : s.once('listening', r)))
/** alice's own folder (one Linux user per person) with these connectors and keys. */
function own(connectors, keys = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'own-'))
  fs.writeFileSync(path.join(dir, 'connectors.json'), JSON.stringify({ connectors }))
  fs.writeFileSync(path.join(dir, 'secrets.json'), JSON.stringify({ 'taskdesk': { TASKDESK_KIT_GATEWAY_TOKEN: TOKEN, ...keys } }))
  return dir
}
async function start(connectors, extra = {}, keys = {}) {
  const dir = own(connectors, keys)
  const g = gw.serve({ hosts: ['127.0.0.1'], port: 0, single: { name: 'alice', dir }, log: () => {}, ...extra })
  await listening(g.servers[0])
  const base = `http://127.0.0.1:${g.servers[0].address().port}`
  return { g, base, u: `${base}/u/alice`, store: gw.storeAt(dir, 'alice') }
}
const post = (url, body, token = TOKEN, headers = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify(body) })

// A stdio MCP server: answers initialize, tools/list, tools/call (echo); asks its client for roots once; counts starts.
const STARTS = path.join(root, 'starts.log')
const fakeServer = path.join(root, 'fake-mcp.mjs')
fs.writeFileSync(
  fakeServer,
  `import fs from 'node:fs'
import readline from 'node:readline'
fs.appendFileSync(${JSON.stringify(STARTS)}, 'start\\n')
const out = m => process.stdout.write(JSON.stringify(m) + '\\n')
let roots = null
const waiting = []
readline.createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l)
  if (m.method === 'initialize') return out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } })
  if (m.method === 'notifications/initialized') return out({ jsonrpc: '2.0', id: 'ask1', method: 'roots/list' })
  if (m.id === 'ask1') return (roots = m.result), waiting.splice(0).forEach(f => f())
  if (m.method === 'tools/list') return out({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] } })
  // Answers once its roots question is answered (the gateway may still be on its way with it).
  const call = () => out({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify({ args: m.params.arguments, roots }) }] } })
  if (m.method === 'tools/call') return roots ? call() : waiting.push(call)
  if (m.id !== undefined) out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'nope' } })
})
`,
)

test('without hosts the gateway listens on loopback only (a computer comes in over the Taskdesk network)', async () => {
  const g = gw.serve({ port: 0, single: { name: 'alice', dir: own({}) }, log: () => {} })
  try {
    await listening(g.servers[0])
    assert.deepEqual(g.servers.map(x => x.address().address), ['127.0.0.1'])
  } finally {
    await g.close()
  }
})

test('validPerson: a lowercase name of up to 40 characters', () => {
  for (const p of ['alice', 'a', 'a1', 'a-b', 'a'.repeat(40)])
    assert.equal(gw.validPerson(p), true, String(p))
  for (const p of ['Alice', '-alice', 'a_b', 'a.b', 'a b', '..', '', 'a'.repeat(41), 42, null])
    assert.equal(gw.validPerson(p), false, String(p))
})

test('the bearer key is required; health says nothing else', async () => {
  const { g, base, u } = await start({ a: { type: 'stdio' } })
  try {
    assert.equal((await fetch(`${base}/health`)).status, 200)
    assert.equal((await post(`${u}/mcp/a`, {}, null)).status, 403)
    assert.equal((await post(`${u}/mcp/a`, {}, 'wrong')).status, 403)
    assert.equal((await post(`${u}/mcp/a`, {}, `${TOKEN}x`)).status, 403)
    // Same length in characters, longer in bytes: a plain 403, not a 500 that tells the person exists.
    assert.equal((await post(`${u}/mcp/a`, {}, `${TOKEN.slice(0, -1)}é`)).status, 403)
    assert.equal(gw.sameKey(`Bearer ${TOKEN}`, TOKEN), true)
    assert.equal(gw.sameKey(`Bearer ${TOKEN}`, null), false)
    assert.equal(gw.sameKey(undefined, TOKEN), false)
    assert.equal((await post(`${base}/mcp/a`, {})).status, 403, 'no path without a person')
    assert.deepEqual(await (await fetch(`${u}/connectors`, { headers: { authorization: `Bearer ${TOKEN}` } })).json(), { connectors: ['a'] })
    assert.equal((await post(`${u}/mcp/nope`, {})).status, 404)
  } finally {
    await g.close()
  }
})

test("only the person's own key opens their connectors", async () => {
  const { g, base } = await start({ a: { type: 'stdio' } })
  try {
    const list = (p, t) => fetch(`${base}/u/${p}/connectors`, { headers: { authorization: `Bearer ${t}` } })
    assert.equal((await list('alice', BOB)).status, 403, "another key does not open alice's")
    assert.equal((await post(`${base}/u/alice/mcp/a`, {}, BOB)).status, 403)
    assert.equal((await list('nobody', TOKEN)).status, 403, 'an unknown person looks like a wrong key')
    assert.equal((await list('..', TOKEN)).status, 403)
  } finally {
    await g.close()
  }
})

test('a local connector: one shared process; every client gets its own initialize and ids', async () => {
  fs.rmSync(STARTS, { force: true })
  const { g, u } = await start({ loc: { type: 'stdio', command: 'x' } }, { runCommand: () => [process.execPath, fakeServer] })
  try {
    const url = `${u}/mcp/loc`
    for (const id of [1, 'b']) {
      const r = await post(url, { jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } } })
      const j = await r.json()
      assert.equal(j.id, id)
      assert.equal(j.result.serverInfo.name, 'fake')
      assert.equal((await post(url, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202)
    }
    const [x, y] = await Promise.all([
      post(url, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'echo', arguments: { n: 1 } } }).then(r => r.json()),
      post(url, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'echo', arguments: { n: 2 } } }).then(r => r.json()),
    ])
    assert.deepEqual([x.id, y.id], [7, 7])
    assert.deepEqual(JSON.parse(x.result.content[0].text), { args: { n: 1 }, roots: { roots: [] } })
    assert.deepEqual(JSON.parse(y.result.content[0].text).args, { n: 2 })
    const batch = await (await post(url, [{ jsonrpc: '2.0', id: 'l', method: 'tools/list' }, { jsonrpc: '2.0', method: 'notifications/x' }])).json()
    assert.equal(batch.length, 1)
    assert.equal(batch[0].result.tools[0].name, 'echo')
    assert.equal((await fetch(url, { headers: { authorization: `Bearer ${TOKEN}` } })).status, 405, 'no server stream for local connectors')
    assert.equal(fs.readFileSync(STARTS, 'utf8').trim().split('\n').length, 1, 'one process for all clients')
  } finally {
    await g.close()
  }
})

/** A service with OAuth (RFC 9728 + 8414 metadata) whose refresh tokens rotate. */
async function service() {
  const s = { valid: 'at-1', refresh: 'rt-1', refreshes: 0, seen: [], paths: [], down: false }
  const srv = http.createServer((req, res) => {
    const json = (st, b, h = {}) => res.writeHead(st, { 'content-type': 'application/json', ...h }).end(JSON.stringify(b))
    const origin = `http://127.0.0.1:${srv.address().port}`
    s.paths.push(req.url)
    // `down`: its metadata is out for a moment (a restart, a proxy in front of it).
    if (s.down && req.url.startsWith('/.well-known/')) return json(503, { error: 'unavailable' })
    if (req.url === '/.well-known/oauth-protected-resource/mcp') return json(200, { resource: `${origin}/mcp`, authorization_servers: [`${origin}/auth`] })
    if (req.url === '/.well-known/oauth-authorization-server/auth') return json(200, { issuer: `${origin}/auth`, token_endpoint: `${origin}/auth/token` })
    let body = ''
    req.on('data', d => (body += d))
    req.on('end', () => {
      if (req.url === '/auth/token') {
        const p = new URLSearchParams(body)
        if (p.get('grant_type') !== 'refresh_token' || p.get('refresh_token') !== s.refresh || p.get('client_id') !== 'cid') return json(400, { error: 'invalid_grant' })
        s.refreshes++
        s.valid = `at-${s.refreshes + 1}`
        s.refresh = `rt-${s.refreshes + 1}`
        return json(200, { access_token: s.valid, refresh_token: s.refresh, expires_in: 3600 })
      }
      if (req.url === '/mcp') {
        s.seen.push(req.headers.authorization ?? '')
        if (req.headers.authorization !== `Bearer ${s.valid}`) return json(401, { error: 'invalid_token' })
        const m = JSON.parse(body)
        return json(200, { jsonrpc: '2.0', id: m.id, result: { ok: true } }, { 'mcp-session-id': 'sess-1' })
      }
      json(404, {})
    })
  })
  srv.listen(0, '127.0.0.1')
  await listening(srv)
  s.url = `http://127.0.0.1:${srv.address().port}/mcp`
  s.close = () => new Promise(r => srv.close(r))
  return s
}

test("an OAuth connector: the server's login, renewed only by the gateway (rotating refresh token saved)", async () => {
  const s = await service()
  const { g, u: base, store } = await start({ oa: { type: 'http', url: s.url } })
  store.saveLogin('oa', { serverUrl: s.url, clientId: 'cid', accessToken: 'at-old', refreshToken: 'rt-1', expiresAt: Date.now() + 3600e3 })
  try {
    const r = await post(`${base}/mcp/oa`, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, TOKEN, { 'mcp-session-id': 'sess-1' })
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('mcp-session-id'), 'sess-1')
    assert.deepEqual((await r.json()).result, { ok: true })
    assert.deepEqual(s.seen, ['Bearer at-old', 'Bearer at-2'], 'refused once, renewed, then accepted')
    assert.doesNotMatch(s.seen.join(), new RegExp(TOKEN), 'the gateway key never reaches the service')
    const saved = store.logins().oa
    assert.equal(fs.statSync(path.join(store.dir, 'gateway-logins.json')).mode & 0o777, 0o600)
    assert.equal(saved.accessToken, 'at-2')
    assert.equal(saved.refreshToken, 'rt-2', 'the rotated refresh token is kept')
    assert.equal((await post(`${base}/mcp/oa`, { jsonrpc: '2.0', id: 2, method: 'ping' })).status, 200)
    assert.equal(s.refreshes, 1, 'no second renewal while the token is valid')
    // Login gone bad at the service: the client gets a 502 with the fix, never a 401 (that would start an OAuth login against the gateway).
    s.refresh = 'revoked'
    s.valid = 'other'
    const bad = await post(`${base}/mcp/oa`, { jsonrpc: '2.0', id: 3, method: 'ping' })
    assert.equal(bad.status, 502)
    assert.match((await bad.json()).error.message, /taskdesk gateway login oa --person alice/)
  } finally {
    await g.close()
    await s.close()
  }
})

test('an OAuth connector: a renewal while the service is out for a moment works again once it is back, without a guessed address', async () => {
  const s = await service()
  const { g, u: base, store } = await start({ oa: { type: 'http', url: s.url } })
  store.saveLogin('oa', { serverUrl: s.url, clientId: 'cid', accessToken: 'at-old', refreshToken: 'rt-1', expiresAt: Date.now() + 3600e3 })
  try {
    s.down = true
    const out = await post(`${base}/mcp/oa`, { jsonrpc: '2.0', id: 1, method: 'ping' })
    assert.equal(out.status, 502, 'no renewal while the service is out')
    assert.match((await out.json()).error.message, /could not be renewed/)
    s.down = false
    const back = await post(`${base}/mcp/oa`, { jsonrpc: '2.0', id: 2, method: 'ping' })
    assert.equal(back.status, 200, 'renewed once the service is back, without restarting the gateway')
    assert.equal(s.refreshes, 1)
    assert.equal(store.logins().oa.accessToken, 'at-2')
    assert.equal(store.logins().oa.error, undefined, 'the login no longer shows as broken')
    assert.ok(!s.paths.includes('/token'), 'the refresh token never went to a guessed endpoint')
  } finally {
    await g.close()
    await s.close()
  }
})

test('an open connector: no sign-in; one made anyway is used; a 401 later makes it a login connector to sign in', async () => {
  const s = await service()
  s.valid = null
  const { g, u: base, store } = await start({ op: { type: 'http', url: s.url, login: 'open' } })
  // The fake answers only "Bearer <valid>"; an open server answers without one, so let it take none first.
  const open = http.createServer((req, res) => {
    s.seen.push(req.headers.authorization ?? '')
    req.resume().on('end', () => (s.valid === null ? res.writeHead(200, { 'content-type': 'application/json' }).end('{"jsonrpc":"2.0","id":1,"result":{}}') : res.writeHead(401).end()))
  })
  open.listen(0, '127.0.0.1')
  await listening(open)
  const cfg = path.join(store.dir, 'connectors.json')
  fs.writeFileSync(cfg, JSON.stringify({ connectors: { op: { type: 'http', url: `http://127.0.0.1:${open.address().port}/mcp`, login: 'open' } } }))
  try {
    assert.equal((await post(`${base}/mcp/op`, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 200)
    assert.deepEqual(s.seen, [''], 'no authorization header for an open server')
    assert.equal(gw.isOpen(store.connectors().op, store.logins().op), true)
    // The server now asks for a sign-in: a 502 with the fix (never a 401), and the connector is no longer open.
    s.valid = 'needs-one'
    const r = await post(`${base}/mcp/op`, { jsonrpc: '2.0', id: 2, method: 'ping' })
    assert.equal(r.status, 502)
    assert.match((await r.json()).error.message, /now asks for a sign-in/)
    const l = store.logins().op
    assert.equal(l.needsLogin, true)
    assert.equal(gw.isOpen(store.connectors().op, l), false)
    assert.equal(gw.loginState(l), 'needs-login', 'shown as a connector to sign in')
    // A sign-in made later replaces the entry: the token is used from then on.
    store.saveLogin('op', { serverUrl: store.connectors().op.url, clientId: 'cid', accessToken: 'tok', expiresAt: Date.now() + 3600e3 })
    assert.equal(gw.isOpen(store.connectors().op, store.logins().op), false)
    s.seen.length = 0
    await post(`${base}/mcp/op`, { jsonrpc: '2.0', id: 3, method: 'ping' })
    assert.equal(s.seen[0], 'Bearer tok')
  } finally {
    await g.close()
    await s.close()
    await new Promise(r => open.close(r))
  }
})

test('a connector with a key: headers filled in on the server', async () => {
  const seen = []
  const up = http.createServer((req, res) => {
    seen.push(req.headers.authorization)
    req.resume().on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end('{"jsonrpc":"2.0","id":1,"result":{}}'))
  })
  up.listen(0, '127.0.0.1')
  await listening(up)
  const { g, u: base } = await start({ keyed: { type: 'http', url: `http://127.0.0.1:${up.address().port}/mcp`, headers: { Authorization: 'Bearer ${UP_KEY}' } } }, {}, { UP_KEY: 'k-123' })
  try {
    assert.equal((await post(`${base}/mcp/keyed`, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 200)
    assert.deepEqual(seen, ['Bearer k-123'])
  } finally {
    await g.close()
    await new Promise(r => up.close(r))
  }
})

test('use-server / use-local on the Mac: everything through the gateway, local logins kept for the way back', async () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ckgwmac-')))
  const bin = path.join(home, 'fakebin')
  fs.mkdirSync(bin)
  fs.writeFileSync(
    path.join(bin, 'claude'),
    `#!${process.execPath}
const fs = require('fs'), f = process.env.HOME + '/.claude.json', a = process.argv.slice(2)
const j = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {}
j.mcpServers ??= {}
if (a[1] === 'add-json') j.mcpServers[a[2]] = JSON.parse(a[3])
if (a[1] === 'remove') {
  delete j.mcpServers[a[2]]
  const cf = process.env.HOME + '/.claude/.credentials.json'
  const c = JSON.parse(fs.readFileSync(cf, 'utf8'))
  for (const k of Object.keys(c.mcpOAuth ?? {})) if (k.split('|')[0] === a[2]) delete c.mcpOAuth[k]
  fs.writeFileSync(cf, JSON.stringify(c))
}
fs.writeFileSync(f, JSON.stringify(j))
`,
    { mode: 0o755 },
  )
  fs.writeFileSync(path.join(bin, 'npx'), '#!/bin/sh\n', { mode: 0o755 })
  const cdir = path.join(home, '.config', 'taskdesk')
  fs.mkdirSync(cdir, { recursive: true })
  fs.mkdirSync(path.join(home, '.claude'))
  const connectors = {
    notion: { type: 'http', url: 'https://mcp.notion.com/mcp', login: 'login' },
    slack: { type: 'stdio', command: 'npx', args: ['-y', 'slack@1.0.0'], env: { T: '${SLACK_TOKEN}' }, requires: ['npx'] },
    'chrome-devtools': { source: 'recipe', recipe: 'chrome-devtools', type: 'stdio', command: 'npx', args: ['-y', 'chrome-devtools-mcp@1.0.0'], requires: ['npx'] },
  }
  fs.writeFileSync(path.join(cdir, 'connectors.json'), JSON.stringify({ connectors }))
  fs.writeFileSync(path.join(cdir, 'secrets.json'), JSON.stringify({ 'taskdesk': { SLACK_TOKEN: 's', TASKDESK_KIT_GATEWAY_TOKEN: TOKEN } }))
  const orig = { notion: { type: 'http', url: 'https://mcp.notion.com/mcp' }, slack: { type: 'stdio', command: 'n', args: [BIN, 'run', 'slack'] }, stripe2: { type: 'http', url: 'https://mcp.stripe.com' } }
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: orig }))
  const creds = { claudeAiOauth: { accessToken: 'own' }, mcpOAuth: { 'notion|h1': { accessToken: 'mac-notion' }, 'stripe2|h2': { accessToken: 'mac-stripe' } } }
  fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify(creds))
  const env = { ...process.env, HOME: home, TASKDESK_KIT_HOME: cdir, TASKDESK_KIT_SECRETS: 'file', PATH: `${bin}:/usr/bin:/bin`, USER: 'alice' }
  const kit = args => new Promise(resolve => {
    const p = require_spawn(process.execPath, [BIN, ...args], { env })
    let out = ''
    p.stdout.on('data', d => (out += d))
    p.stderr.on('data', d => (out += d))
    p.on('exit', status => resolve({ status, out }))
  })
  const { g, base } = await start({ notion: {}, slack: {}, stripe2: {}, 'chrome-devtools': {} })
  try {
    const r = await kit(['use-server', base, '--person', 'alice'])
    assert.equal(r.status, 0, r.out)
    assert.doesNotMatch(r.out, new RegExp(`${TOKEN}|mac-notion|mac-stripe|"s"`), 'no value printed')
    assert.match(r.out, /taken into the kit: stripe2/)
    assert.match(r.out, /keys in the Keychain.*SLACK_TOKEN/)
    assert.match(r.out, /connector logins in Claude Code's Keychain item: notion, stripe2/)
    const reg = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).mcpServers
    for (const n of ['notion', 'slack', 'stripe2']) {
      assert.equal(reg[n].url, `${base}/u/alice/mcp/${n}`)
      assert.match(reg[n].headersHelper, new RegExp(`headers ${n}$`))
    }
    assert.match(r.out, /chrome-devtools: stays on this Mac/)
    assert.deepEqual(reg['chrome-devtools'].args.slice(-2), ['run', 'chrome-devtools'], 'a connector that drives this Mac stays local')
    assert.equal(spawnSync(process.execPath, [BIN, 'headers', 'chrome-devtools'], { env, encoding: 'utf8' }).stdout, '{}')
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude', '.credentials.json'), 'utf8')), creds, 'Mac logins left as they were (unused now)')
    const h = spawnSync(process.execPath, [BIN, 'headers', 'notion'], { env, encoding: 'utf8' })
    assert.equal(h.stdout, `{"Authorization":"Bearer ${TOKEN}"}`)

    const back = await kit(['use-local'])
    assert.equal(back.status, 0, back.out)
    const reg2 = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).mcpServers
    assert.deepEqual(reg2.notion, { type: 'http', url: 'https://mcp.notion.com/mcp' })
    assert.deepEqual(reg2.slack.args.slice(-2), ['run', 'slack'])
    assert.equal(reg2.stripe2.url, 'https://mcp.stripe.com')
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude', '.credentials.json'), 'utf8')), creds, 'logins still there for the way back')
    assert.equal(fs.existsSync(path.join(cdir, 'server.json')), false)
  } finally {
    await g.close()
  }
})


test('the port: --port, then TASKDESK_KIT_GATEWAY_PORT, then gateway.json, then 7391', () => {
  assert.equal(gw.gatewayPort({ env: undefined, config: null }), 7391)
  assert.equal(gw.gatewayPort({ env: undefined, config: { person: 'alice', port: 7393 } }), 7393)
  assert.equal(gw.gatewayPort({ env: '7392', config: { port: 7393 } }), 7392)
  assert.equal(gw.gatewayPort({ flag: '7400', env: '7392', config: { port: 7393 } }), 7400)
  assert.throws(() => gw.gatewayPort({ flag: '80' }), /--port: not a port/)
  assert.throws(() => gw.gatewayPort({ env: 'x' }), /TASKDESK_KIT_GATEWAY_PORT: not a port/)
  const envFile = path.join(root, 'gateway.env')
  fs.writeFileSync(envFile, '# port\nTASKDESK_KIT_GATEWAY_PORT=7395\n')
  assert.equal(gw.envFilePort(envFile), '7395', 'what the template unit reads, the CLI reads too')
  assert.equal(gw.envFilePort(path.join(root, 'none.env')), undefined)
})

test('validRedirect: https anywhere, http only on this machine', () => {
  for (const u of ['https://taskdesk.example.com/oauth/cb/alice/oa', 'http://localhost:53682/callback', 'http://127.0.0.1:53682/callback', 'http://[::1]:53682/callback'])
    assert.equal(gw.validRedirect(u), true, u)
})

test('validRedirect: public http, look-alike hosts, fragments, userinfo and other schemes are refused', () => {
  for (const u of ['http://taskdesk.example.com/cb', 'http://localhost.evil.com/callback', 'https://example.com/callback#frag', 'https://user@example.com/callback', 'javascript:alert(1)', 'ftp://localhost/callback', '', 'not a url'])
    assert.equal(gw.validRedirect(u), false, u)
})

test("one user per person: the gateway serves only that person, from the user's own folder", async () => {
  const dir = own({ a: { type: 'stdio' } })
  assert.throws(() => gw.serve({ hosts: ['127.0.0.1'], port: 0, log: () => {} }), /no person to serve/)
  const g = gw.serve({ hosts: ['127.0.0.1'], port: 0, single: { name: 'alice', dir }, log: () => {} })
  await listening(g.servers[0])
  const base = `http://127.0.0.1:${g.servers[0].address().port}`
  try {
    const list = (p, t) => fetch(`${base}/u/${p}/connectors`, { headers: { authorization: `Bearer ${t}` } })
    assert.deepEqual(await (await list('alice', TOKEN)).json(), { connectors: ['a'] })
    assert.equal((await list('bob', BOB)).status, 403, 'nobody else on this gateway')
    assert.equal((await list('bob', TOKEN)).status, 403)
  } finally {
    await g.close()
  }
})

test('authServer: the resource the server names wins over its URL; else the URL', async () => {
  const meta = resource => async u => {
    const p = new URL(u).pathname
    if (p.startsWith('/.well-known/oauth-protected-resource')) return Response.json({ ...(resource ? { resource } : {}), authorization_servers: ['https://auth.example.com'] })
    if (p === '/.well-known/oauth-authorization-server') return Response.json({ token_endpoint: 'https://auth.example.com/token' })
    return new Response('', { status: 404 })
  }
  assert.equal((await gw.authServer('https://named.example.com/mcp', meta('https://named.example.com'))).resource, 'https://named.example.com')
  assert.equal((await gw.authServer('https://plain.example.com/mcp', meta())).resource, 'https://plain.example.com/mcp')
  // Another service's API, or another path of the same host, is not the connector's own: the token is asked for the
  // connector's address, so that service's sign-in server never issues one for its own API to this connector.
  assert.equal((await gw.authServer('https://helper.example.com/mcp', meta('https://api.other.example.net/mcp'))).resource, 'https://helper.example.com/mcp')
  assert.equal((await gw.authServer('https://paths.example.com/mcp', meta('https://paths.example.com/admin'))).resource, 'https://paths.example.com/mcp')
})

test('ownResource: the connector\'s address or a parent of it on the same origin', () => {
  const own = r => gw.ownResource(r, 'https://mcp.example.com/v1/mcp')
  for (const r of ['https://mcp.example.com/v1/mcp', 'https://mcp.example.com/v1/mcp/', 'https://mcp.example.com/v1', 'https://mcp.example.com', 'https://mcp.example.com/']) assert.equal(own(r), true, r)
  for (const r of ['https://api.example.com', 'https://mcp.example.com.evil.example.net', 'http://mcp.example.com', 'https://mcp.example.com:8443', 'https://mcp.example.com/v', 'https://mcp.example.com/v1/mcp2', 'https://mcp.example.com/other', 'not an address', '',
    // Read as the connector's own here, but written so that another parser may read another address: never sent.
    'https://MCP.example.com:443/', 'https://mcp.example.com/v1/mcp?aud=https://api.example.net', 'https://mcp.example.com/#x', 'https://user@mcp.example.com/', 'https://evil.example.net\t@mcp.example.com', 'https://mcp.example.com/v1/mcp/../', 'https://mcp.example.com/v1//mcp'])
    assert.equal(own(r), false, r)
})

test('authServer: a lookup that got no answer is not kept; a server without metadata gets the default paths, kept', async () => {
  // A connector whose sign-in server is another host (RFC 9728), and that host's metadata (RFC 8414).
  const found = async u => {
    const { host, pathname: p } = new URL(u)
    if (host !== 'auth.example.com' && p === '/.well-known/oauth-protected-resource/mcp') return Response.json({ resource: `https://${host}`, authorization_servers: ['https://auth.example.com'] })
    if (host === 'auth.example.com' && p === '/.well-known/oauth-authorization-server') return Response.json({ token_endpoint: 'https://auth.example.com/token' })
    return new Response('', { status: 404 })
  }
  const back = async (url, flaky) => {
    let fail = flaky
    const f = u => (fail ? fail(u) : found(u))
    await assert.rejects(gw.authServer(url, f), /no answer from the sign-in server/)
    fail = null
    const m = await gw.authServer(url, f)
    assert.equal(m.token_endpoint, 'https://auth.example.com/token', 'asked again once it answers')
    assert.equal(m.resource, new URL(url).origin)
  }
  // No network (a gateway that starts before the network is up), a body cut off, a 503, a bot check in front of it.
  await back('https://net.example.com/mcp', () => Promise.reject(new TypeError('fetch failed')))
  const cut = () => new Response(new ReadableStream({ start: c => c.error(new TypeError('terminated')) }), { status: 200 })
  await back('https://cut.example.com/mcp', async u => (new URL(u).pathname.endsWith('/mcp') ? cut() : new Response('', { status: 404 })))
  await back('https://busy.example.com/mcp', async () => new Response('', { status: 503 }))
  await back('https://edge.example.com/mcp', async () => new Response('<html>', { status: 403, headers: { 'cf-mitigated': 'challenge' } }))

  // The resource's own lookup got no answer while the host's root names another sign-in server: no pick between them.
  await back('https://half.example.com/mcp', async u => {
    const { host, pathname: p } = new URL(u)
    if (host === 'half.example.com' && p === '/.well-known/oauth-protected-resource/mcp') return new Response('', { status: 503 })
    if (host === 'half.example.com' && p === '/.well-known/oauth-protected-resource') return Response.json({ resource: 'https://half.example.com', authorization_servers: ['https://other.example.com'] })
    if (host === 'other.example.com') return Response.json({ token_endpoint: 'https://other.example.com/token' })
    return new Response('', { status: 404 })
  })

  // The sign-in server is known (with a path); its first lookup got no answer, another of its addresses did: used, not
  // kept. Next time the first one says no and the other answers: kept.
  let calls = 0
  let busy = true
  const once = async u => {
    calls++
    const { host, pathname: p } = new URL(u)
    if (host === 'once.example.com' && p === '/.well-known/oauth-protected-resource/mcp') return Response.json({ resource: 'https://once.example.com', authorization_servers: ['https://auth.example.com/tenant'] })
    if (host === 'auth.example.com' && p === '/.well-known/oauth-authorization-server/tenant') return new Response('', { status: busy ? 503 : 404 })
    if (host === 'auth.example.com' && p === '/tenant/.well-known/oauth-authorization-server') return Response.json({ token_endpoint: 'https://auth.example.com/tenant/token' })
    return new Response('', { status: 404 })
  }
  assert.equal((await gw.authServer('https://once.example.com/mcp', once)).token_endpoint, 'https://auth.example.com/tenant/token')
  busy = false
  let asked = calls
  assert.equal((await gw.authServer('https://once.example.com/mcp', once)).token_endpoint, 'https://auth.example.com/tenant/token')
  assert.ok(calls > asked, 'asked again')
  asked = calls
  await gw.authServer('https://once.example.com/mcp', once)
  assert.equal(calls, asked, 'kept once every lookup answered')

  // A server that answers every lookup with a definite no (404, or a page that is not JSON): default paths, asked once.
  calls = 0
  const none = async u => (calls++, new URL(u).pathname.endsWith('openid-configuration') ? new Response('<html>', { status: 200 }) : new Response('', { status: 404 }))
  assert.equal((await gw.authServer('https://old.example.com/mcp', none)).token_endpoint, 'https://old.example.com/token')
  asked = calls
  assert.equal((await gw.authServer('https://old.example.com/mcp', none)).token_endpoint, 'https://old.example.com/token')
  assert.equal(calls, asked, 'kept: no second lookup')
})

/** A service with OAuth discovery, client registration and the authorization-code grant (PKCE checked). */
async function loginService() {
  const s = { registered: [], codes: new Map() }
  const srv = http.createServer((req, res) => {
    const json = (st, b) => res.writeHead(st, { 'content-type': 'application/json' }).end(JSON.stringify(b))
    const origin = `http://127.0.0.1:${srv.address().port}`
    // Like DigitalOcean: the resource it names is the origin, not the /mcp URL; tokens must be asked for it.
    if (req.url === '/.well-known/oauth-protected-resource/mcp') return json(200, { resource: origin, authorization_servers: [origin] })
    if (req.url === '/.well-known/oauth-authorization-server') return json(200, { issuer: origin, token_endpoint: `${origin}/token`, authorization_endpoint: `${origin}/authorize`, registration_endpoint: `${origin}/register` })
    let body = ''
    req.on('data', d => (body += d))
    req.on('end', () => {
      if (req.url === '/register') {
        const j = JSON.parse(body)
        s.registered.push(j.redirect_uris[0])
        return json(201, { client_id: `cid-${s.registered.length}` })
      }
      if (req.url === '/token') {
        const p = new URLSearchParams(body)
        const c = s.codes.get(p.get('code'))
        const ok = c && p.get('resource') === origin && c.resource === origin && p.get('grant_type') === 'authorization_code' && p.get('redirect_uri') === c.redirect && p.get('client_id') === c.client && crypto.createHash('sha256').update(p.get('code_verifier') ?? '').digest('base64url') === c.challenge
        if (!ok) return json(400, { error: 'invalid_grant' })
        s.codes.delete(p.get('code'))
        return json(200, { access_token: 'AT-SECRET', refresh_token: 'RT-SECRET', expires_in: 3600 })
      }
      json(404, {})
    })
  })
  srv.listen(0, '127.0.0.1')
  await listening(srv)
  s.url = `http://127.0.0.1:${srv.address().port}/mcp`
  // What the browser does: the service approves and sends the browser to the redirect with a code.
  s.approve = authorizeUrl => {
    const q = new URL(authorizeUrl).searchParams
    const code = `code-${s.codes.size + 1}-${Math.random()}`
    s.codes.set(code, { redirect: q.get('redirect_uri'), client: q.get('client_id'), challenge: q.get('code_challenge'), resource: q.get('resource') })
    const back = new URL(q.get('redirect_uri'))
    back.searchParams.set('code', code)
    back.searchParams.set('state', q.get('state'))
    return back.toString()
  }
  s.close = () => new Promise(r => srv.close(r))
  return s
}

test('gateway login --start / --finish: no terminal needed, a redirect of our choosing, JSON without secrets', async () => {
  const s = await loginService()
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cklogin-')))
  const cdir = path.join(home, '.config', 'taskdesk')
  fs.mkdirSync(cdir, { recursive: true })
  fs.writeFileSync(path.join(cdir, 'connectors.json'), JSON.stringify({ connectors: { oa: { type: 'http', url: s.url }, keyed: { type: 'http', url: s.url, headers: { A: '${K}' } } } }))
  fs.writeFileSync(path.join(cdir, 'secrets.json'), JSON.stringify({ 'taskdesk': { TASKDESK_KIT_GATEWAY_TOKEN: TOKEN } }))
  fs.writeFileSync(path.join(cdir, 'gateway.json'), JSON.stringify({ person: 'alice', port: 7392 }))
  const env = { ...process.env, HOME: home, TASKDESK_KIT_SECRETS: 'file' }
  delete env.TASKDESK_KIT_HOME
  const kit = args => new Promise(resolve => {
    const p = require_spawn(process.execPath, [BIN, ...args], { env })
    let out = ''
    p.stdout.on('data', d => (out += d))
    p.stderr.on('data', d => (out += d))
    p.on('exit', status => resolve({ status, out }))
  })
  try {
    const redirect = 'https://taskdesk.example.com/oauth/cb/alice/oa'
    const st = await kit(['gateway', 'login', 'oa', '--start', '--redirect', redirect])
    assert.equal(st.status, 0, st.out)
    const j = JSON.parse(st.out)
    assert.deepEqual(Object.keys(j).sort(), ['connector', 'expiresAt', 'redirectUri', 'state', 'url'])
    assert.equal(j.redirectUri, redirect)
    assert.equal(new URL(j.url).searchParams.get('redirect_uri'), redirect)
    assert.equal(new URL(j.url).searchParams.get('code_challenge_method'), 'S256')
    assert.deepEqual(s.registered, [redirect], 'a client registered for that redirect')
    const pending = path.join(cdir, 'gateway-pending.json')
    assert.equal(fs.statSync(pending).mode & 0o777, 0o600)
    const verifier = JSON.parse(fs.readFileSync(pending, 'utf8'))[j.state].verifier
    assert.doesNotMatch(st.out, new RegExp(verifier), 'the PKCE verifier stays on the server')

    const back = s.approve(j.url)
    const wrong = new URL(back)
    wrong.searchParams.set('state', 'other')
    const w = await kit(['gateway', 'login', '--finish', wrong.toString()])
    assert.equal(w.status, 1)
    assert.match(JSON.parse(w.out).error, /unknown or expired/)
    const mism = await kit(['gateway', 'login', 'keyed', '--finish', back])
    assert.equal(mism.status, 1)
    assert.match(JSON.parse(mism.out).error, /belongs to the login of oa/)

    const fin = await kit(['gateway', 'login', 'oa', '--finish', back])
    assert.equal(fin.status, 0, fin.out)
    assert.deepEqual(JSON.parse(fin.out), { connector: 'oa', ok: true })
    assert.doesNotMatch(fin.out, /SECRET/)
    const saved = JSON.parse(fs.readFileSync(path.join(cdir, 'gateway-logins.json'), 'utf8')).oa
    assert.equal(saved.accessToken, 'AT-SECRET')
    assert.equal(saved.refreshToken, 'RT-SECRET')
    assert.equal(saved.redirectUri, redirect)
    assert.equal(saved.clientId, 'cid-1')
    assert.deepEqual(JSON.parse(fs.readFileSync(pending, 'utf8')), {}, 'used up')
    assert.equal((await kit(['gateway', 'login', 'oa', '--finish', back])).status, 1, 'a second finish of the same address fails')

    const status = JSON.parse((await kit(['gateway', 'status', '--json'])).out)
    assert.deepEqual(status.connectors.find(c => c.name === 'oa'), { name: 'oa', kind: 'login', signedIn: true, state: 'ok', expiresAt: status.connectors.find(c => c.name === 'oa').expiresAt, renews: true })
    assert.equal(status.connectors.find(c => c.name === 'keyed').kind, 'key')
    assert.doesNotMatch(JSON.stringify(status), /SECRET/)

    // The service says no: reported, and the waiting login is gone.
    const again = JSON.parse((await kit(['gateway', 'login', 'oa', '--start', '--redirect', redirect])).out)
    assert.deepEqual(s.registered, [redirect], 'same redirect: the registered client is reused')
    const denied = new URL(redirect)
    denied.searchParams.set('error', 'access_denied')
    denied.searchParams.set('state', again.state)
    const d = await kit(['gateway', 'login', '--finish', denied.toString()])
    assert.equal(d.status, 1)
    assert.match(JSON.parse(d.out).error, /access_denied/)

    for (const bad of ['http://taskdesk.example.com/cb', 'javascript:alert(1)', 'https://u:p@x.example.com/cb']) {
      const b = await kit(['gateway', 'login', 'oa', '--start', '--redirect', bad])
      assert.equal(b.status, 1)
      assert.match(JSON.parse(b.out).error, /--redirect/)
    }
    assert.match(JSON.parse((await kit(['gateway', 'login', 'keyed', '--start'])).out).error, /uses a key/)
  } finally {
    await s.close()
  }
})

test('gateway login --finish: the token endpoint the sign-in started with, also while discovery gets no answer', async () => {
  // A service without metadata (the default paths). By the time the browser comes back, its discovery answers 503.
  const s = { down: false, paths: [] }
  const srv = http.createServer((req, res) => {
    const json = (st, b) => res.writeHead(st, { 'content-type': 'application/json' }).end(JSON.stringify(b))
    let body = ''
    req.on('data', d => (body += d))
    req.on('end', () => {
      s.paths.push(req.url)
      if (req.url.startsWith('/.well-known/')) return json(s.down ? 503 : 404, {})
      if (req.url === '/register') return json(201, { client_id: 'cid-1' })
      const p = new URLSearchParams(body)
      if (req.url === '/token') return p.get('code') === 'code-1' && p.get('client_id') === 'cid-1' ? json(200, { access_token: 'AT-1', refresh_token: 'RT-1', expires_in: 3600 }) : json(400, { error: 'invalid_grant' })
      json(404, {})
    })
  })
  srv.listen(0, '127.0.0.1')
  await listening(srv)
  const url = `http://127.0.0.1:${srv.address().port}/mcp`
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cklogin-')))
  const cdir = path.join(home, '.config', 'taskdesk')
  fs.mkdirSync(cdir, { recursive: true })
  fs.writeFileSync(path.join(cdir, 'connectors.json'), JSON.stringify({ connectors: { old: { type: 'http', url } } }))
  const env = { ...process.env, HOME: home, TASKDESK_KIT_SECRETS: 'file' }
  delete env.TASKDESK_KIT_HOME
  const kit = args => new Promise(resolve => {
    const p = require_spawn(process.execPath, [BIN, ...args], { env })
    let out = ''
    p.stdout.on('data', d => (out += d))
    p.on('exit', status => resolve({ status, out }))
  })
  try {
    const redirect = 'https://taskdesk.example.com/oauth/cb/alice/old'
    const st = await kit(['gateway', 'login', 'old', '--start', '--redirect', redirect])
    assert.equal(st.status, 0, st.out)
    const back = new URL(redirect)
    back.searchParams.set('code', 'code-1')
    back.searchParams.set('state', JSON.parse(st.out).state)
    s.down = true
    s.paths = []
    const fin = await kit(['gateway', 'login', 'old', '--finish', back.toString()])
    assert.equal(fin.status, 0, fin.out)
    assert.deepEqual(s.paths, ['/token'], 'straight to the token endpoint of the start, no new lookup')
    assert.equal(JSON.parse(fs.readFileSync(path.join(cdir, 'gateway-logins.json'), 'utf8')).old.accessToken, 'AT-1')
  } finally {
    await new Promise(r => srv.close(r))
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('gateway login, interactive: the pasted address still works (default localhost redirect)', async () => {
  const s = await loginService()
  fs.mkdirSync(process.env.TASKDESK_KIT_HOME, { recursive: true })
  fs.writeFileSync(path.join(process.env.TASKDESK_KIT_HOME, 'connectors.json'), JSON.stringify({ connectors: { oi: { type: 'http', url: s.url } } }))
  let link
  const lines = []
  await gw.login('oi', { out: l => (lines.push(l), (link ??= l.match(/http\S+authorize\S+/)?.[0])), ask: async () => s.approve(link) })
  assert.match(lines.join('\n'), /Signed in: oi/)
  assert.equal(new URL(link).searchParams.get('redirect_uri'), gw.LOCAL_REDIRECT)
  assert.equal(gw.loadLogins().oi.accessToken, 'AT-SECRET')
  // A started login waits 15 minutes, then it is gone.
  const st = await gw.startLogin('oi', { redirect: 'https://x.example.com/cb' })
  await assert.rejects(gw.finishLogin(s.approve(st.url), { now: Date.now() + 16 * 60_000 }), /unknown or expired/)
  await s.close()
})

test('gateway login: a bot check in front of the registration says so (Vercel firewall from a datacenter address)', async () => {
  fs.mkdirSync(process.env.TASKDESK_KIT_HOME, { recursive: true })
  fs.writeFileSync(path.join(process.env.TASKDESK_KIT_HOME, 'connectors.json'), JSON.stringify({ connectors: { bc: { type: 'http', url: 'https://bc.example.com/mcp' } } }))
  const f = async (u) => {
    const p = new URL(u).pathname
    if (p.startsWith('/.well-known/oauth-authorization-server')) return Response.json({ issuer: 'https://bc.example.com', authorization_endpoint: 'https://bc.example.com/authorize', token_endpoint: 'https://bc.example.com/token', registration_endpoint: 'https://bc.example.com/register' })
    if (p === '/register') return new Response('<html>Security Checkpoint</html>', { status: 403, headers: { 'x-vercel-mitigated': 'challenge' } })
    return new Response('', { status: 404 })
  }
  await assert.rejects(gw.startLogin('bc', { redirect: 'https://x.example.com/cb', f }), /bc: the service's bot protection blocks this server's address \(403\)/)
  assert.equal(gw.botCheck(new Response('', { status: 403 })), false)
  assert.equal(gw.botCheck(new Response('', { status: 403, headers: { 'cf-mitigated': 'challenge' } })), true)
})

test('gateway login: a refused registration names the service\'s reason (Dropbox: only pre-registered partners)', async () => {
  fs.mkdirSync(process.env.TASKDESK_KIT_HOME, { recursive: true })
  fs.writeFileSync(path.join(process.env.TASKDESK_KIT_HOME, 'connectors.json'), JSON.stringify({ connectors: { nr: { type: 'http', url: 'https://nr.example.com/mcp' } } }))
  const f = async (u) => {
    const p = new URL(u).pathname
    if (p.startsWith('/.well-known/oauth-authorization-server')) return Response.json({ issuer: 'https://nr.example.com', authorization_endpoint: 'https://nr.example.com/authorize', token_endpoint: 'https://nr.example.com/token', registration_endpoint: 'https://nr.example.com/register' })
    if (p === '/register') return Response.json({ error: 'registration_not_supported', error_description: 'Only pre-registered MCP trusted partners are allowed.' }, { status: 403 })
    return new Response('', { status: 404 })
  }
  await assert.rejects(gw.startLogin('nr', { redirect: 'https://x.example.com/cb', f }), /nr: client registration failed \(403: Only pre-registered MCP trusted partners are allowed\.\)/)
})

test('gateway login: an OAuth app of your own (no registration; its secret from the key store)', async () => {
  fs.mkdirSync(process.env.TASKDESK_KIT_HOME, { recursive: true })
  fs.writeFileSync(path.join(process.env.TASKDESK_KIT_HOME, 'connectors.json'), JSON.stringify({ connectors: { own: { type: 'http', url: 'https://own.example.com/mcp', oauthClient: { id: 'my-app', secret: '${OWN_OAUTH_CLIENT_SECRET}' } } } }))
  const calls = []
  const f = async (u) => {
    const p = new URL(u).pathname
    calls.push(p)
    if (p.startsWith('/.well-known/oauth-authorization-server')) return Response.json({ issuer: 'https://own.example.com', authorization_endpoint: 'https://own.example.com/authorize', token_endpoint: 'https://own.example.com/token' })
    return new Response('', { status: 404 })
  }
  await assert.rejects(gw.startLogin('own', { redirect: 'https://x.example.com/cb', f }), /secret is not stored: taskdesk secret set OWN_OAUTH_CLIENT_SECRET/)
  const store = path.join(process.env.TASKDESK_KIT_HOME, 'secrets.json')
  const before = fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, 'utf8')) : {}
  fs.writeFileSync(store, JSON.stringify({ ...before, taskdesk: { ...(before.taskdesk ?? {}), OWN_OAUTH_CLIENT_SECRET: 'shh' } }))
  const st = await gw.startLogin('own', { redirect: 'https://x.example.com/cb', f })
  assert.equal(new URL(st.url).searchParams.get('client_id'), 'my-app')
  assert.ok(!calls.includes('/register'), 'no client registration')
  assert.doesNotMatch(JSON.stringify(st), /shh/)
})

test('gateway login: a service that takes a client metadata document (CIMD) names it; the document address is the client id', async () => {
  fs.mkdirSync(process.env.TASKDESK_KIT_HOME, { recursive: true })
  const doc = 'https://you.github.io/taskdesk-oauth/cimd.json'
  fs.writeFileSync(path.join(process.env.TASKDESK_KIT_HOME, 'connectors.json'), JSON.stringify({ connectors: { cimd: { type: 'http', url: 'https://cimd.example.com/mcp' }, cimdown: { type: 'http', url: 'https://cimd.example.com/mcp', oauthClient: { id: doc } } } }))
  const calls = []
  const f = async (u) => {
    const p = new URL(u).pathname
    calls.push(p)
    if (p.startsWith('/.well-known/oauth-authorization-server')) return Response.json({ issuer: 'https://cimd.example.com', authorization_endpoint: 'https://cimd.example.com/authorize', token_endpoint: 'https://cimd.example.com/token', client_id_metadata_document_supported: true })
    return new Response('', { status: 404 })
  }
  await assert.rejects(gw.startLogin('cimd', { redirect: 'https://x.example.com/oauth/cb/alice/cimd', f }), /cimd: the service takes a client metadata document \(CIMD\).*names https:\/\/x\.example\.com\/oauth\/cb\/alice\/cimd.*--client-id/)
  const hosted = 'https://x.example.com/oauth/client-metadata/alice/cimd.json'
  const own = await gw.startLogin('cimd', { redirect: 'https://x.example.com/oauth/cb/alice/cimd', clientId: hosted, f })
  assert.equal(new URL(own.url).searchParams.get('client_id'), hosted)
  const st = await gw.startLogin('cimdown', { redirect: 'https://x.example.com/oauth/cb/alice/cimdown', f })
  assert.equal(new URL(st.url).searchParams.get('client_id'), doc)
  assert.ok(!calls.includes('/register'), 'no client registration')
})

import { spawn as require_spawn } from 'node:child_process'

// Protected connectors (lib/protected.mjs): only initialize and tools/list without an approval; with one, a server
// of that approval with its access token; a read approval lets only read-only tools through.
const protFake = path.join(root, 'fake-protected.mjs')
fs.writeFileSync(
  protFake,
  `import readline from 'node:readline'
const out = m => process.stdout.write(JSON.stringify(m) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l)
  if (m.method === 'initialize') return out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'prot', version: '1' } } })
  if (m.method === 'tools/list') return out({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'peek', annotations: { readOnlyHint: true }, inputSchema: { type: 'object' } }, { name: 'poke', annotations: { readOnlyHint: false }, inputSchema: { type: 'object' } }] } })
  if (m.method === 'tools/call') return out({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: process.env.TASKDESK_KIT_GRANT_ENV || 'none' }] } })
  if (m.id !== undefined) out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'nope' } })
})
`,
)

test('a protected connector: tools list without approval, calls only with one, read approvals read only', async () => {
  const { g, u, store } = await start({ priv: { type: 'stdio', command: 'x', protected: { provider: 'microsoft', email: 'a@b.example' } } }, { runCommand: () => [process.execPath, protFake] })
  try {
    const url = `${u}/mcp/priv`
    const init = await (await post(url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } } })).json()
    assert.equal(init.result.serverInfo.name, 'prot')
    const list = await (await post(url, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()
    assert.deepEqual(list.result.tools.map(t => t.name), ['peek', 'poke'])
    assert.ok(fs.existsSync(path.join(store.dir, 'protected-cache', 'priv.json')), 'the list is kept for later sessions')
    const blocked = await (await post(url, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'peek', arguments: {} } })).json()
    assert.match(blocked.error.message, /Asks you.*approves it on their phone/)
    const grant = { 'x-taskdesk-grant': 'grant_abc123', 'x-taskdesk-grant-token': 'access-token-xyz', 'x-taskdesk-grant-mode': 'read', 'x-taskdesk-grant-expires': String(Date.now() + 60_000) }
    const peek = await (await post(url, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'peek', arguments: {} } }, TOKEN, grant)).json()
    assert.deepEqual(JSON.parse(peek.result.content[0].text), { MS365_MCP_OAUTH_TOKEN: 'access-token-xyz' })
    const poke = await (await post(url, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'poke', arguments: {} } }, TOKEN, grant)).json()
    assert.match(poke.error.message, /read only/)
    const pokeW = await (await post(url, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'poke', arguments: {} } }, TOKEN, { ...grant, 'x-taskdesk-grant': 'grant_def456', 'x-taskdesk-grant-mode': 'write' })).json()
    assert.equal(pokeW.result.content[0].text.includes('access-token-xyz'), true)
    // Bob's key never opens Alice's protected connector.
    assert.equal((await post(url, { jsonrpc: '2.0', id: 7, method: 'tools/list' }, BOB)).status, 403)
  } finally {
    await g.close()
  }
})

test('a phone-held account: the access of its approval as environment; protect move makes it the server account at "Asks you"', async () => {
  const { moveToServer, grantEnv, PHONE_ACCOUNTS_UNTIL } = await import('../lib/protected.mjs')
  const entry = { type: 'stdio', command: 'uvx', args: ['workspace-mcp@2.7.0'], env: { USER_GOOGLE_EMAIL: 'me@example.com' }, email: 'me@example.com', protected: { provider: 'google', email: 'me@example.com' } }
  const dir = path.join(root, 'grant-g')
  const e = grantEnv(entry, 'tok', { dir, scopes: ['https://www.googleapis.com/auth/drive.readonly'] })
  const file = JSON.parse(fs.readFileSync(path.join(dir, 'me@example.com.json'), 'utf8'))
  assert.equal(file.token, 'tok')
  assert.equal(file.refresh_token, null)
  assert.deepEqual(file.scopes, ['https://www.googleapis.com/auth/drive.readonly'])
  assert.equal(e.env.WORKSPACE_MCP_CREDENTIALS_DIR, dir)
  assert.equal((fs.statSync(path.join(dir, 'me@example.com.json')).mode & 0o777).toString(8), '600')
  // The move: the same name and address, the server's recipe, "Asks you" from the start.
  const added = []
  const add = async (input, o) => added.push([input, o])
  const hasKey = () => true
  // Google without a client on the server: nothing changes, the phone's sign-in stays.
  await assert.rejects(moveToServer('google-private', { load: () => ({ 'google-private': entry }), add, hasKey: () => false }), /no Google sign-in set up yet/)
  assert.equal(added.length, 0)
  assert.deepEqual(await moveToServer('google-private', { load: () => ({ 'google-private': entry }), add, hasKey }), { name: 'google-private', provider: 'google', email: 'me@example.com' })
  assert.deepEqual(added[0], ['google', { name: 'google-private', email: 'me@example.com', level: 'approval', noPrompt: true, quiet: true }])
  await moveToServer('microsoft-home', { load: () => ({ 'microsoft-home': { protected: { provider: 'microsoft', email: 'Me@Example.org' } } }), add })
  assert.equal(added[1][0], 'ms365')
  assert.equal(added[1][1].email, 'me@example.org')
  // One at "Never for agents" stays there.
  await moveToServer('microsoft-off', { load: () => ({ 'microsoft-off': { protected: { provider: 'microsoft', email: 'x@example.org' } } }), add, level: 'never' })
  assert.equal(added[2][1].level, 'never')
  // Moved already (a second click): done, nothing added again.
  assert.equal((await moveToServer('google-private', { load: () => ({ 'google-private': { recipe: 'google', type: 'stdio', email: 'me@example.com', level: 'approval' } }), add, hasKey })).moved, true)
  assert.equal(added.length, 3)
  await assert.rejects(moveToServer('slack', { load: () => ({ slack: { type: 'http' } }), add }), /not an account whose sign-in is on the phone/)
  // Old phone-held accounts work until this day; then this kind goes (server/vault.ts, the phones' approval code).
  assert.equal(PHONE_ACCOUNTS_UNTIL, '2027-06-30')
  assert.ok(Date.now() < Date.parse('2027-07-01'), 'remove the phone-held accounts (protected connectors) now: kit/lib/protected.mjs, server/vault.ts, the phones')
})

test('addConnector with a level: "Asks you" from the start, never registered for sessions', async () => {
  const { addConnector } = await import('../lib/connectors.mjs')
  await assert.rejects(addConnector('https://example.com/mcp', { name: 'x', level: 'sometimes', noPrompt: true, quiet: true }), /level: free, approval, never/)
})

test('a connector at "Never for agents": not listed, every call refused; setLevel takes it out of Claude Code and back', async () => {
  const { g, u: base } = await start({ on: { type: 'stdio', command: process.execPath, args: [fakeServer] }, off: { type: 'stdio', command: process.execPath, args: [fakeServer], level: 'never' } })
  try {
    const list = await (await fetch(`${base}/connectors`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()
    assert.deepEqual(list.connectors, ['on'])
    const r = await (await post(`${base}/mcp/off`, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } })).json()
    assert.match(r.error.message, /turned off for agents/)
  } finally {
    await g.close()
  }
  const { setLevel } = await import('../lib/connectors.mjs')
  let all = { slack: { type: 'http', url: 'https://mcp.example.com/mcp' }, 'google-private': { type: 'stdio', protected: { provider: 'google' } } }
  const calls = []
  const io = { load: () => structuredClone(all), store: x => (all = x), reg: n => calls.push(`reg ${n}`), unreg: n => calls.push(`unreg ${n}`) }
  assert.equal(setLevel('slack', 'never', io), 'never')
  assert.equal(all.slack.level, 'never')
  assert.equal(setLevel('slack', 'free', io), 'free')
  assert.equal(all.slack.level, undefined)
  assert.deepEqual(calls, ['unreg slack', 'reg slack'])
  // "Asks you": out of Claude Code too (Taskdesk hands it to a task after an approval); back to free registers it.
  assert.equal(setLevel('slack', 'approval', io), 'approval')
  assert.equal(all.slack.level, 'approval')
  setLevel('slack', 'free', io)
  assert.deepEqual(calls, ['unreg slack', 'reg slack', 'unreg slack', 'reg slack'])
  assert.throws(() => setLevel('slack', 'sometimes', io), /level: free, approval, never/)
  // A protected connector's level is Taskdesk's (server/vault.ts).
  assert.throws(() => setLevel('google-private', 'never', io), /phone/)
  assert.throws(() => setLevel('nope', 'never', io), /No connector/)
})

test('a connector at "Asks you": not listed; without an approval only its tool list, with one every call', async () => {
  const { g, u: base } = await start({ asks: { type: 'stdio', command: process.execPath, args: [fakeServer], level: 'approval' }, on: { type: 'stdio', command: process.execPath, args: [fakeServer] } })
  try {
    const list = await (await fetch(`${base}/connectors`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()
    assert.deepEqual(list.connectors, ['on'], 'Taskdesk hands it to a task, never the session list')
    const init = await (await post(`${base}/mcp/asks`, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } })).json()
    assert.ok(init.result, 'initialize answers without an approval')
    const tools = await (await post(`${base}/mcp/asks`, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()
    assert.ok(Array.isArray(tools.result?.tools), 'the tool list answers without an approval')
    const call = { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hi' } } }
    const refused = await (await post(`${base}/mcp/asks`, call)).json()
    assert.match(refused.error.message, /asks you first/)
    // A batch with one call in it: every answer is the refusal.
    const batch = await (await post(`${base}/mcp/asks`, [{ jsonrpc: '2.0', id: 4, method: 'tools/list' }, call])).json()
    assert.equal(batch.length, 2)
    assert.ok(batch.every(a => /asks you first/.test(a.error?.message)))
    // No JSON-RPC message at all (a broken body): refused too, nothing passes without an approval.
    const raw = await (await fetch(`${base}/mcp/asks`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: 'not json' })).json()
    assert.match(raw.error.message, /asks you first/)
    assert.deepEqual(gw.asksRefusal('x', Buffer.from('{"jsonrpc":"2.0","method":"notifications/initialized"}')), null)
    // With an approval's headers (Taskdesk sends them after the person approved): the call runs with the kit's own key.
    const ok = await (await post(`${base}/mcp/asks`, call, TOKEN, { 'x-taskdesk-grant': 'grant_0123456789ab', 'x-taskdesk-grant-token': 'k'.repeat(40), 'x-taskdesk-grant-mode': 'write' })).json()
    assert.equal(ok.error, undefined)
    assert.ok(ok.result)
  } finally {
    await g.close()
  }
})

test('forged approval headers from a non-loopback address (e.g. another machine) are ignored for "Asks you" and protected connectors', async () => {
  const { Readable } = await import('node:stream')
  const { g } = await start(
    {
      asks: { type: 'stdio', command: process.execPath, args: [fakeServer], level: 'approval' },
      priv: { type: 'stdio', command: 'x', protected: { provider: 'microsoft', email: 'a@b.example' } },
    },
    { runCommand: () => [process.execPath, protFake] },
  )
  const invoke = (remoteAddress, url, body, extraHeaders = {}) =>
    new Promise((resolve, reject) => {
      const payload = Buffer.from(JSON.stringify(body))
      const req = Readable.from([payload])
      req.method = 'POST'
      req.url = url
      req.headers = {
        authorization: `Bearer ${TOKEN}`,
        'content-type': 'application/json',
        ...extraHeaders,
      }
      req.socket = { remoteAddress }
      let status = 200
      const chunks = []
      const res = {
        headersSent: false,
        writeHead(code) {
          status = code
          this.headersSent = true
        },
        end(chunk) {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
          resolve({ status, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
        },
        destroy(err) {
          reject(err ?? new Error('destroyed'))
        },
      }
      g.servers[0].emit('request', req, res)
    })
  try {
    const forged = {
      'x-taskdesk-grant': 'grant_forged01',
      'x-taskdesk-grant-token': 'k'.repeat(40),
      'x-taskdesk-grant-mode': 'write',
      'x-taskdesk-grant-expires': String(Date.now() + 60_000),
    }
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hi' } } }
    // From another machine: forged approval headers must be ignored for "Asks you" connectors.
    const asksRemote = await invoke('100.64.0.5', '/u/alice/mcp/asks', call, forged)
    assert.match(asksRemote.json.error?.message ?? '', /asks you first/)
    // From another machine: forged approval headers must also be ignored for protected connectors.
    const privRemote = await invoke('100.64.0.5', '/u/alice/mcp/priv', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'peek', arguments: {} } }, forged)
    assert.match(privRemote.json.error?.message ?? '', /asks you first/)
    // From another machine: /grant endpoint still returns 403.
    const grantRemote = await invoke('100.64.0.5', '/u/alice/grant', { id: 'grant_forged01' })
    assert.equal(grantRemote.status, 403)
    // From loopback: the same approval headers work on "Asks you".
    const asksLocal = await invoke('127.0.0.1', '/u/alice/mcp/asks', call, forged)
    assert.equal(asksLocal.json.error, undefined)
    assert.ok(asksLocal.json.result)
  } finally {
    await g.close()
  }
})

test('ensureToken: a server set up without a Mac makes its own gateway key, once; never without a gateway of its own', () => {
  let kept = null
  const store = { get: () => kept, set: v => (kept = v) }
  const made = gw.ensureToken({ ...store, person: 'alice' })
  assert.match(made, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(gw.ensureToken({ ...store, person: 'alice' }), made, 'kept, not made again')
  let set = false
  assert.equal(gw.ensureToken({ get: () => null, set: () => (set = true), person: null }), null)
  assert.equal(set, false, 'no key where no gateway of this user runs')
  assert.equal(gw.ensureToken({ get: () => 'from-the-mac', set: () => assert.fail('kept'), person: 'alice' }), 'from-the-mac')
  // Another writer made one at the same moment and won: the stored key comes back, not the one made here.
  let stored = null
  assert.equal(gw.ensureToken({ get: () => stored, set: () => (stored = 'the-other-writers'), person: 'alice' }), 'the-other-writers')
})

test('a stdio connector that does not start or exits at once: the call fails fast and the gateway keeps running', async () => {
  const dispatch = path.join(root, 'dispatch.sh')
  // `<runCommand> <name>`: "gone" execs a binary that is not there, "quits" exits before reading, "ok" is the fake server.
  fs.writeFileSync(dispatch, `#!/bin/sh\ncase "$1" in\n  gone) exec ${JSON.stringify(path.join(root, 'no-such-binary'))} ;;\n  quits) exit 3 ;;\n  *) exec ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeServer)} ;;\nesac\n`, { mode: 0o755 })
  const { g, u } = await start({ gone: { type: 'stdio', command: 'x' }, quits: { type: 'stdio', command: 'x' }, ok: { type: 'stdio', command: 'x' } }, {
    runCommand: () => [dispatch],
  })
  const notThere = { gone: { type: 'stdio', command: 'x' } }
  const missing = await start(notThere, { runCommand: () => [path.join(root, 'no-such-binary')] })
  try {
    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } } }
    const t0 = Date.now()
    const gone = await (await post(`${missing.u}/mcp/gone`, init)).json()
    assert.ok(Date.now() - t0 < 10_000, 'a spawn error fails the call at once, not after the 120 s initialize timeout')
    assert.match(gone.error?.message ?? '', /did not start|stopped/, JSON.stringify(gone))
    await post(`${u}/mcp/gone`, init)
    await post(`${u}/mcp/quits`, init)
    // Give an EPIPE on the dead child's stdin a moment to surface.
    await new Promise(r => setTimeout(r, 200)) // allow: negative check that a late EPIPE does not end the gateway
    const ok = await (await post(`${u}/mcp/ok`, init)).json()
    assert.equal(ok.result.serverInfo.name, 'fake', 'the gateway still serves its other connectors')
  } finally {
    await g.close()
    await missing.g.close()
  }
})

test('a stopped stdio connector that is slow to exit does not fail the calls of its replacement', async t => {
  // The first child answers at once; later ones answer initialize after 800 ms. Each exits 300 ms after SIGTERM.
  const file = path.join(root, 'slow-exit.mjs')
  const count = path.join(root, 'slow-exit.count')
  fs.writeFileSync(file, `import fs from 'node:fs'
import readline from 'node:readline'
fs.appendFileSync(${JSON.stringify(count)}, 'x')
const later = fs.readFileSync(${JSON.stringify(count)}, 'utf8').length > 1
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 300))
readline.createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l)
  if (m.method !== 'initialize') return
  const answer = () => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { serverInfo: { name: 'pid', version: String(process.pid) } } }) + '\\n')
  later ? setTimeout(answer, 800) : answer()
})
`)
  const timers = t.mock.method(globalThis, 'setTimeout')
  const { g, u } = await start({ loc: { type: 'stdio', command: 'x' } }, { runCommand: () => [process.execPath, file] })
  try {
    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } } }
    const first = await (await post(`${u}/mcp/loc`, init)).json()
    assert.ok(first.result, JSON.stringify(first))
    // The idle timer fires: the first child is told to stop but is still running when the next call starts a new one.
    const idle = timers.mock.calls.findLast(c => c.arguments[1] === 30 * 60_000)
    clearTimeout(idle.result)
    idle.arguments[0]()
    const second = await (await post(`${u}/mcp/loc`, init)).json()
    assert.ok(second.result, `the old child's exit must not fail the new child's initialize: ${JSON.stringify(second)}`)
    assert.notEqual(second.result.serverInfo.version, first.result.serverInfo.version)
  } finally {
    await g.close()
  }
})

test('accessToken: failedToken refreshes once across concurrent and sequential 401s, handles non-rotating tokens and undefined expiresAt', async () => {
  const dir = fs.mkdtempSync(path.join(root, 'tok-'))
  let login = { accessToken: 'old-tok', refreshToken: 'rt-1', clientId: 'cid', expiresAt: Date.now() + 300_000, serverUrl: 'https://svc.example.com/mcp' }
  const store = {
    name: 'alice',
    dir,
    logins: () => (login ? { svc: login } : {}),
    saveLogin: (_n, v) => (login = v),
  }
  let tokenCalls = 0
  const f = async url => {
    const u = String(url)
    if (u.includes('.well-known/oauth-authorization-server')) return Response.json({ token_endpoint: 'https://auth.example.com/token' })
    if (u.includes('.well-known/')) return new Response('', { status: 404 })
    tokenCalls++
    // Non-rotating refresh token, no expires_in (undefined expiresAt).
    return Response.json({ access_token: `new-tok-${tokenCalls}`, refresh_token: 'rt-1' })
  }
  const c = { type: 'http', url: 'https://svc.example.com/mcp' }
  // Two concurrent force refreshes with the same failedToken share one token request.
  const [a, b] = await Promise.all([
    gw.accessToken(store, 'svc', c, { force: true, failedToken: 'old-tok', f }),
    gw.accessToken(store, 'svc', c, { force: true, failedToken: 'old-tok', f }),
  ])
  assert.equal(a, 'new-tok-1')
  assert.equal(b, 'new-tok-1')
  assert.equal(tokenCalls, 1)

  // A subsequent 401 retry that saw the same failedToken reuses the already-refreshed token without refreshing again.
  const reused = await gw.accessToken(store, 'svc', c, { force: true, failedToken: 'old-tok', f })
  assert.equal(reused, 'new-tok-1')
  assert.equal(tokenCalls, 1)

  // A 401 on the new token triggers a fresh renewal even though refreshToken did not rotate and expiresAt is undefined.
  const renewed = await gw.accessToken(store, 'svc', c, { force: true, failedToken: 'new-tok-1', f })
  assert.equal(renewed, 'new-tok-2')
  assert.equal(tokenCalls, 2)
})

test('sealedCall: a remote connector runs with the minted access token alone and never refreshes it here', async () => {
  const seen = []
  let tokenCalls = 0
  const f = async (url, init = {}) => {
    const u = String(url)
    if (u.includes('.well-known/')) return Response.json({ token_endpoint: 'https://iso.example.com/token' })
    if (u === 'https://iso.example.com/token') {
      tokenCalls++
      return Response.json({ access_token: 'never', expires_in: 3600 })
    }
    const auth = init.headers?.authorization ?? ''
    seen.push(auth)
    if (auth === 'Bearer old-A') return new Response('expired', { status: 401 })
    return Response.json({ jsonrpc: '2.0', id: 1, result: { auth } })
  }
  const { g, u } = await start({ iso: { type: 'http', url: 'https://iso.example.com/mcp', level: 'approval', sealed: true } }, { f })
  try {
    gw.takeCred('alice', { id: 'grant_isoA', token: 'a'.repeat(20), name: 'iso', cred: { v: 1, minted: { accessToken: 'old-A', expiresAt: Date.now() + 3600_000 } }, until: Date.now() + 60_000 })
    gw.takeCred('alice', { id: 'grant_isoB', token: 'b'.repeat(20), name: 'iso', cred: { v: 1, minted: { accessToken: 'tok-B', expiresAt: Date.now() + 3600_000 } }, until: Date.now() + 60_000 })
    const call = (id, t) => post(`${u}/mcp/iso`, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x' } }, TOKEN, { 'x-taskdesk-grant': id, 'x-taskdesk-grant-token': t, 'x-taskdesk-grant-mode': 'write' })
    const resB = await (await call('grant_isoB', 'b'.repeat(20))).json()
    assert.equal(resB.result?.auth, 'Bearer tok-B')
    // A 401 cannot be refreshed here: there is no refresh token on the server.
    const resA = await (await call('grant_isoA', 'a'.repeat(20))).json()
    assert.ok(resA.error, 'the refused call fails')
    assert.equal(tokenCalls, 0)
  } finally {
    await g.close()
  }
})

test('gateway login: finishing one sign-in keeps another one that started meanwhile (#1869)', async () => {
  fs.mkdirSync(process.env.TASKDESK_KIT_HOME, { recursive: true })
  const svc = { type: 'http', url: 'https://par.example.com/mcp', oauthClient: { id: 'app' } }
  fs.writeFileSync(path.join(process.env.TASKDESK_KIT_HOME, 'connectors.json'), JSON.stringify({ connectors: { alpha: svc, beta: svc } }))
  let release
  const held = new Promise(r => (release = r))
  const f = async (u) => {
    const p = new URL(u).pathname
    if (p.startsWith('/.well-known/oauth-authorization-server')) return Response.json({ issuer: 'https://par.example.com', authorization_endpoint: 'https://par.example.com/authorize', token_endpoint: 'https://par.example.com/token' })
    if (p === '/token') return (await held, Response.json({ access_token: 'AT', expires_in: 3600 }))
    return new Response('', { status: 404 })
  }
  const back = st => `https://x.example.com/cb?code=c&state=${st.state}`
  const a = await gw.startLogin('alpha', { redirect: 'https://x.example.com/cb', f })
  const finishing = gw.finishLogin(back(a), { f })
  const b = await gw.startLogin('beta', { redirect: 'https://x.example.com/cb', f })
  release()
  assert.equal((await finishing).connector, 'alpha')
  assert.equal((await gw.finishLogin(back(b), { f })).connector, 'beta')
  const left = JSON.parse(fs.readFileSync(gw.PENDING, 'utf8'))
  assert.ok(!left[a.state] && !left[b.state])
})

test("a connector's sign-in goes with it: gone after remove, never handed to another address under its name", async () => {
  const s = await loginService()
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ckgone-')))
  const cdir = path.join(home, '.config', 'taskdesk')
  fs.mkdirSync(cdir, { recursive: true })
  fs.writeFileSync(path.join(home, 'claude'), '#!/bin/sh\n', { mode: 0o755 })
  const env = { ...process.env, HOME: home, TASKDESK_KIT_HOME: cdir, TASKDESK_KIT_SECRETS: 'file', PATH: `${home}:/usr/bin:/bin` }
  const kit = (...args) => new Promise(resolve => require_spawn(process.execPath, [BIN, ...args], { env, stdio: 'ignore' }).on('exit', resolve))
  const file = path.join(cdir, 'gateway-logins.json')
  const login = { serverUrl: 'https://a.example.com/mcp', clientId: 'cid', accessToken: 'at', refreshToken: 'rt' }
  const signedIn = l => fs.writeFileSync(file, JSON.stringify({ acme: l, other: login }))
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8'))
  try {
    fs.writeFileSync(path.join(cdir, 'connectors.json'), JSON.stringify({ connectors: { acme: { source: 'url', type: 'http', url: login.serverUrl, login: 'login' } } }))
    signedIn(login)
    assert.equal(await kit('remove', 'acme'), 0)
    assert.deepEqual(saved(), { other: login }, 'gone with its connector, the others stay')
    // Another address takes the name while a sign-in for the first one is saved (an add over the old connector).
    signedIn(login)
    assert.equal(await kit('add', s.url, '--name', 'acme'), 0)
    assert.equal(saved().acme, undefined, 'not handed to the other address')
    // Added again at the same address: the sign-in stays.
    signedIn({ ...login, serverUrl: s.url })
    assert.equal(await kit('add', s.url, '--name', 'acme'), 0)
    assert.equal(saved().acme.accessToken, 'at')
  } finally {
    await s.close()
  }
})

test('a local connector stays alive while a call exceeds idleMs and stops once idle afterwards', async () => {
  const slowServer = path.join(root, 'slow-mcp.mjs')
  fs.writeFileSync(
    slowServer,
    `import readline from 'node:readline'
const out = m => process.stdout.write(JSON.stringify(m) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l)
  if (m.method === 'initialize') return out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'slow', version: '1' } } })
  if (m.method === 'tools/call') {
    const ms = Number(m.params?.arguments?.delayMs ?? 0)
    const reply = () => out({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: String(process.pid) }] } })
    if (ms > 0) setTimeout(reply, ms)
    else reply()
  }
})
`,
  )
  const { g, u } = await start(
    { slow: { type: 'stdio', command: 'x' } },
    { runCommand: () => [process.execPath, slowServer], idleMs: 120 },
  )
  try {
    const call = (id, delayMs) =>
      post(`${u}/mcp/slow`, { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'wait', arguments: { delayMs } } }).then(r => r.json())
    // Call lasts 260ms (> 120ms idleMs): the busy counter keeps the idle timer from stopping the process mid-call.
    const first = await call(1, 260)
    const pid1 = Number(first.result?.content?.[0]?.text)
    assert.ok(pid1 > 0, `expected slow call to succeed, got: ${JSON.stringify(first)}`)
    // A follow-up call immediately after still hits the same process.
    const second = await call(2, 0)
    assert.equal(Number(second.result?.content?.[0]?.text), pid1)
    // Once idle past idleMs, the process is stopped and the next call starts a fresh one.
    await new Promise(r => setTimeout(r, 220)) // allow: wait past idleMs (120ms) so the idle timer stops the connector
    const third = await call(3, 0)
    const pid3 = Number(third.result?.content?.[0]?.text)
    assert.ok(pid3 > 0 && pid3 !== pid1, `expected a new process after idle stop, got pid=${pid3} (was ${pid1})`)
  } finally {
    await g.close()
  }
})
