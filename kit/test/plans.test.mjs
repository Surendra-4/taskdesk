// The plan of this person's own sign-ins (lib/plans.mjs): Google's paid tier, a stale token renewed first.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { googlePlan, readAgyToken, tierOf } from '../lib/plans.mjs'

const home = (expiry) => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'td-plans-'))
  fs.mkdirSync(path.join(h, '.gemini', 'antigravity-cli'), { recursive: true })
  fs.writeFileSync(path.join(h, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), JSON.stringify({ token: { access_token: 'tok', expiry }, auth_method: 'consumer' }))
  return h
}

test('the paid tier Google names; nothing else', () => {
  assert.deepEqual(tierOf({ paidTier: { id: 'g1-pro-tier', name: 'Google AI Pro' } }), { id: 'g1-pro-tier', name: 'Google AI Pro' })
  assert.equal(tierOf({ currentTier: { id: 'free-tier' } }), null)
  assert.equal(tierOf(null), null)
})

test('googlePlan: asks with the sign-in, renews a stale token first, null without one', async () => {
  let seen
  const fetcher = async (_u, o) => ((seen = o.headers.Authorization), new Response(JSON.stringify({ paidTier: { id: 'g1-ultra-tier', name: 'Google AI Ultra' } })))
  const fresh = home(new Date(Date.now() + 3_600_000).toISOString())
  assert.deepEqual(await googlePlan({ home: fresh, fetcher }), { id: 'g1-ultra-tier', name: 'Google AI Ultra' })
  assert.equal(seen, 'Bearer tok')
  const stale = home(new Date(Date.now() - 1000).toISOString())
  let renewed = 0
  assert.equal(await googlePlan({ home: stale, fetcher, renew: () => renewed++ }), null)
  assert.equal(renewed, 1)
  assert.equal(readAgyToken(fs.mkdtempSync(path.join(os.tmpdir(), 'td-none-'))), null)
  assert.equal(await googlePlan({ home: fresh, fetcher: async () => new Response('no', { status: 401 }) }), null)
})

test('googlePlan waits for renewal and sends only the replacement token', async (t) => {
  const stale = home(new Date(0).toISOString())
  t.after(() => fs.rmSync(stale, { recursive: true, force: true }))
  const headers = []
  const fetcher = async (_url, opts) => {
    headers.push(opts.headers.Authorization)
    return Response.json({ paidTier: { id: 'pro' } })
  }
  const renew = async () => {
    await new Promise((resolve) => setImmediate(resolve))
    const file = path.join(stale, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
    fs.writeFileSync(file, JSON.stringify({ token: 'replacement' }))
  }
  assert.equal(await googlePlan({ home: stale, fetcher, renew: async () => {} }), null)
  assert.deepEqual(headers, [])
  assert.equal((await googlePlan({ home: stale, fetcher, renew }))?.id, 'pro')
  assert.deepEqual(headers, ['Bearer replacement'])
})
