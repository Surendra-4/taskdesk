import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { builtinSecret, googleClient, GOOGLE_KEYS } from '../lib/googleclient.mjs'

// A Taskdesk Cloud server's file (made up values).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gclient-'))
const file = path.join(dir, 'google.json')
const cloud = { phone: '100-phone.apps.googleusercontent.com', desktop: { id: '100-desk.apps.googleusercontent.com', secret: 'GOCSPX-example' } }
fs.writeFileSync(file, JSON.stringify(cloud))
const on = { TASKDESK_OAUTH_DIR: dir }
const none = () => null

test('no Google client of Taskdesk in the repository (Google APIs terms 4(b)(1): none in open source projects)', () => {
  assert.equal(fs.existsSync(new URL('../google-client.json', import.meta.url)), false)
})

test('a self-hosted install (no operator file) has no built-in client', () => {
  const missing = { TASKDESK_OAUTH_DIR: path.join(dir, 'nope') }
  assert.equal(googleClient(missing), null)
  assert.equal(builtinSecret('GOOGLE_OAUTH_CLIENT_ID', none, missing), null)
})

test("builtinSecret: the Cloud's Desktop client while the person stored neither key", () => {
  assert.equal(builtinSecret('GOOGLE_OAUTH_CLIENT_ID', none, on), cloud.desktop.id)
  assert.equal(builtinSecret('GOOGLE_OAUTH_CLIENT_SECRET', none, on), cloud.desktop.secret)
  assert.equal(builtinSecret('LINEAR_API_KEY', none, on), null)
  assert.equal(googleClient(on).phone, cloud.phone)
})

test('builtinSecret: never half of each client', () => {
  for (const own of GOOGLE_KEYS) {
    const stored = (n) => (n === own ? 'mine' : null)
    for (const k of GOOGLE_KEYS) assert.equal(builtinSecret(k, stored, on), null, `${own} stored, ${k}`)
  }
})

test('TASKDESK_GOOGLE_CLIENT=off turns the file off', () => {
  assert.equal(googleClient({ ...on, TASKDESK_GOOGLE_CLIENT: 'off' }), null)
  assert.equal(builtinSecret('GOOGLE_OAUTH_CLIENT_ID', none, { ...on, TASKDESK_GOOGLE_CLIENT: 'OFF' }), null)
})

// Taskdesk Cloud's verified scope list (TAS-456): the Google connector asks for exactly it with the Cloud's client.
import { cloudScopes, launcherArgs, servicesOf, scopeUrl, SCOPES_LAUNCHER } from '../lib/googleclient.mjs'

const conn = { recipe: 'google', type: 'stdio', command: 'uvx', args: ['workspace-mcp@2.7.0', '--tool-tier', 'complete'] }

test('cloudScopes: phase 1 (Calendar only) by default, only with the Cloud Desktop client', () => {
  const env = { GOOGLE_OAUTH_CLIENT_ID: cloud.desktop.id }
  assert.deepEqual(cloudScopes(conn, env, on), ['https://www.googleapis.com/auth/calendar'])
  assert.equal(cloudScopes(conn, { GOOGLE_OAUTH_CLIENT_ID: 'mine.apps.googleusercontent.com' }, on), null, 'own client: full set')
  assert.equal(cloudScopes(conn, env, { TASKDESK_OAUTH_DIR: path.join(dir, 'nope') }), null, 'self-hosted')
  assert.equal(cloudScopes({ ...conn, recipe: 'ms365' }, env, on), null)
})

test("cloudScopes: the operator's desktop.scopes win", () => {
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'gclient2-'))
  fs.writeFileSync(path.join(d2, 'google.json'), JSON.stringify({ desktop: { ...cloud.desktop, scopes: ['calendar', 'drive', 'gmail.modify'] } }))
  assert.deepEqual(cloudScopes(conn, { GOOGLE_OAUTH_CLIENT_ID: cloud.desktop.id }, { TASKDESK_OAUTH_DIR: d2 }), ['calendar', 'drive', 'gmail.modify'].map(scopeUrl))
})

test('launcherArgs: workspace-mcp through the launcher, only the services the scopes serve', () => {
  const s = ['calendar', 'drive', 'gmail.modify'].map(scopeUrl)
  assert.deepEqual(servicesOf(s), ['gmail', 'drive', 'calendar'])
  assert.deepEqual(launcherArgs(conn.args, [scopeUrl('calendar')], '/k/google-scopes.py'), ['--from', 'workspace-mcp@2.7.0', 'python', '/k/google-scopes.py', '--tool-tier', 'complete', '--tools', 'calendar'])
  assert.deepEqual(launcherArgs(['workspace-mcp@2.7.0', '--tools', 'gmail', 'docs', '--single-user'], s, '/k/l.py'), ['--from', 'workspace-mcp@2.7.0', 'python', '/k/l.py', '--single-user', '--tools', 'gmail', 'drive', 'calendar'])
  assert.equal(launcherArgs(['other-mcp@1.0.0'], s), null)
  assert.ok(fs.existsSync(SCOPES_LAUNCHER))
  assert.equal(scopeUrl('openid'), 'openid')
})
