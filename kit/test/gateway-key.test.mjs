// A local connector's key is replaced while the gateway's shared server runs (lib/gateway.mjs keyStamp).
// Run: node --test test/gateway-key.test.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, mock, test } from 'node:test'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gwkey-')))
after(() => fs.rmSync(root, { recursive: true, force: true }))
const kit = path.join(root, 'kit')
fs.mkdirSync(kit, { recursive: true })
Object.assign(process.env, { HOME: root, TASKDESK_KIT_HOME: kit, TASKDESK_KIT_SECRETS: 'file' })
const sec = await import('../lib/secrets.mjs')
const gw = await import('../lib/gateway.mjs')

const connectors = JSON.stringify({ connectors: { demo: { type: 'stdio', command: 'x', env: { KEY: '${DEMO_KEY}' } } } })
const fake = path.join(root, 'fake.mjs')
fs.writeFileSync(fake, `import readline from 'node:readline'
readline.createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l)
  if (m.id === undefined) return
  const result = m.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'f', version: '1' } } : { content: [{ type: 'text', text: String(process.pid) }] }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
})`)

async function start(dir) {
  const g = gw.serve({ hosts: ['127.0.0.1'], port: 0, single: { name: 'alice', dir }, log: () => {}, runCommand: () => [process.execPath, fake] })
  await new Promise(r => (g.servers[0].listening ? r() : g.servers[0].once('listening', r)))
  const pid = async () => {
    const r = await fetch(`http://127.0.0.1:${g.servers[0].address().port}/u/alice/mcp/demo`, { method: 'POST', headers: { authorization: 'Bearer gw', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 't' } }) })
    return (await r.json()).result.content[0].text
  }
  return { g, pid }
}

// Another folder than CONFIG_DIR: storeAt reads its secrets.json, no vault call.
const dir = path.join(root, 'own')
fs.mkdirSync(dir)
const keys = k => fs.writeFileSync(path.join(dir, 'secrets.json'), JSON.stringify({ taskdesk: { TASKDESK_KIT_GATEWAY_TOKEN: 'gw', ...k } }))
fs.writeFileSync(path.join(dir, 'connectors.json'), connectors)

test('a replaced key starts a new server; the same key, or one that cannot be read now, does not', async () => {
  keys({ DEMO_KEY: 'one' })
  const { g, pid } = await start(dir)
  try {
    const first = await pid()
    assert.equal(await pid(), first, 'the same key')
    keys({ DEMO_KEY: 'two' })
    const second = await pid()
    assert.notEqual(second, first, 'a replaced key')
    keys({})
    assert.equal(await pid(), second, 'Taskdesk does not answer: the running server goes on')
  } finally {
    await g.close()
  }
})

test('a replaced key only in the vault starts a new server after the cache time; unchanged or unreachable keeps it', async () => {
  const link = JSON.stringify({ v: 1, url: 'http://127.0.0.1:5270', key: 'tdk_test' })
  fs.writeFileSync(path.join(kit, 'secrets.json'), JSON.stringify({ taskdesk: { TASKDESK_KIT_GATEWAY_TOKEN: 'gw', TASKDESK_KIT_VAULT: link } }), { mode: 0o600 })
  fs.writeFileSync(path.join(kit, 'connectors.json'), connectors)
  const vault = { DEMO_KEY: 'one' }
  let up = true
  sec._setCall((_l, _p, o) => (up ? { status: 200, body: { kitapi: 1, value: vault[o.body.name] } } : { status: 0, body: null }))
  mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { g, pid } = await start(kit)
  try {
    const first = await pid()
    assert.equal(await pid(), first, 'the same vault key')
    vault.DEMO_KEY = 'two'
    mock.timers.tick(31_000)
    const second = await pid()
    assert.notEqual(second, first, 'a replaced vault key after the cache time')
    up = false
    mock.timers.tick(31_000)
    assert.equal(await pid(), second, 'Taskdesk does not answer: the running server goes on')
  } finally {
    mock.timers.reset()
    sec._setCall(null)
    await g.close()
  }
})
