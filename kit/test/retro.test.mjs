// The nightly retro scripts (retro/extract.mjs, retro/ledger.mjs): episodes from task events, the ledger.
// Run: node --test test/*.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'retro')
const T0 = Date.parse('2026-11-20T10:00:00Z')
const at = (min) => T0 + min * 60000

function data() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-'))
  fs.mkdirSync(path.join(d, 'events'))
  fs.writeFileSync(path.join(d, 'tasks.json'), JSON.stringify([
    { id: 'a', title: 'Fix login', owner: 'bob', cwd: '/x' },
    { id: 'b', title: 'Other person', owner: 'alice' },
  ]))
  const ev = (id, list) => fs.writeFileSync(path.join(d, 'events', id + '.jsonl'), list.map((e) => JSON.stringify(e)).join('\n') + '\n')
  ev('a', [
    { id: '1', at: at(0), kind: 'user', by: 'person', person: 'bob', text: 'Fix the login' },
    { id: '2', at: at(10), kind: 'ask', question: 'Merge PR #1?', options: [{ label: 'Merge (Recommended)' }] },
    { id: '3', at: at(11), kind: 'orchestrator', action: 'escalate', reason: 'merge needs OK' },
    { id: '4', at: at(40), kind: 'user', by: 'person', person: 'bob', text: 'Merge PR #1.' },
    { id: '5', at: at(50), kind: 'done', summary: 'Merged.' },
    { id: '6', at: at(60), kind: 'user', by: 'person', person: 'bob', text: 'Still broken on iPhone' },
    { id: '7', at: at(61), kind: 'user', by: 'system', text: 'The Taskdesk service restarted while you were working.' },
    { id: '8', at: at(62), kind: 'user', by: 'person', person: 'bob', text: 'status?' },
    { id: '9', at: at(70), kind: 'ask', question: 'Approve this text?' },
  ])
  ev('b', [
    { id: 'x', at: at(5), kind: 'user', by: 'person', person: 'alice', text: 'hi' },
    { id: 'y', at: at(6), kind: 'ask', question: 'secret question of alice' },
  ])
  return d
}

function extract(d, extra = []) {
  const r = spawnSync('node', [path.join(DIR, 'extract.mjs'), '--data', d, '--person', 'bob', '--since', '2026-11-20T00:00:00Z',
    '--until', '2026-11-21T00:00:00Z', '--metrics', path.join(d, 'm.json'), ...extra], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return { eps: r.stdout.trim().split('\n').map((l) => JSON.parse(l)), m: JSON.parse(fs.readFileSync(path.join(d, 'm.json'), 'utf8')) }
}

test('extract: one episode per interruption, only the person\'s tasks', () => {
  const { eps, m } = extract(data())
  assert.deepEqual(eps.map((e) => e.type), ['ask', 'after-done', 'interjection', 'ask-open'])
  assert.equal(eps[0].reply, 'Merge PR #1.')
  assert.equal(eps[0].waitMin, 30)
  assert.equal(eps[0].orchestrator, 'merge needs OK')
  assert.deepEqual(eps[0].options, ['Merge (Recommended)'])
  assert.equal(eps[1].done, 'Merged.')
  assert.ok(!JSON.stringify(eps).includes('alice'))
  assert.equal(m.asks, 2); assert.equal(m.dones, 1); assert.equal(m.restarts, 1); assert.equal(m.corrections, 1)
})

test('extract: a copied events folder adds events once (dedupe by id)', () => {
  const d = data()
  const copy = path.join(d, 'copy'); fs.cpSync(path.join(d, 'events'), copy, { recursive: true })
  assert.equal(extract(d, ['--events', copy]).eps.length, 4)
})

test('extract: a <task-notification> push is not counted as the person interrupting', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-'))
  fs.mkdirSync(path.join(d, 'events'))
  fs.writeFileSync(path.join(d, 'tasks.json'), JSON.stringify([{ id: 'a', title: 'Watch a build', owner: 'bob', cwd: '/x' }]))
  fs.writeFileSync(path.join(d, 'events', 'a.jsonl'), [
    { id: '1', at: at(0), kind: 'user', by: 'person', person: 'bob', text: 'Watch the build and tell me' },
    { id: '2', at: at(5), kind: 'user', by: 'person', person: 'bob', text: '<task-notification><task-id>x</task-id><summary>Monitor event: build finished</summary></task-notification>' },
    { id: '3', at: at(10), kind: 'user', by: 'person', person: 'bob', text: 'cool, ship it' },
  ].map((e) => JSON.stringify(e)).join('\n') + '\n')
  const { eps, m } = extract(d)
  // the push is skipped outright: it neither becomes its own episode nor counts as an interjection
  assert.deepEqual(eps.map((e) => e.reply ?? e.text), ['cool, ship it'])
  assert.equal(m.interjections, 1)
  assert.equal(m.personMsgs, 1)
})

test('ledger: counts patterns over days, a fixed pattern that comes back is regressed', () => {
  const d = data()
  const { eps } = extract(d)
  fs.writeFileSync(path.join(d, 'e.jsonl'), eps.map((e) => JSON.stringify(e)).join('\n'))
  fs.writeFileSync(path.join(d, 'l.jsonl'), [
    { i: 0, category: 'approval-predictable', avoidable: 'yes', pattern: 'merge-ok', remedy_layer: 'memory', remedy: 'merge on green' },
    { i: 1, category: 'correction', avoidable: 'partly', pattern: 'no-iphone-check', remedy_layer: 'skill', remedy: 'check iPhone' },
    { i: 2, category: 'status-nudge', avoidable: 'yes', pattern: 'merge-ok', remedy_layer: 'memory', remedy: 'x' },
    { i: 3, category: 'new-request', avoidable: 'no', pattern: 'ignored' },
  ].map((x) => JSON.stringify(x)).join('\n'))
  const L = path.join(d, 'ledger.json')
  const run = (day) => spawnSync('node', [path.join(DIR, 'ledger.mjs'), '--ledger', L, '--episodes', path.join(d, 'e.jsonl'),
    '--labels', path.join(d, 'l.jsonl'), '--day', day], { encoding: 'utf8' })
  const r = run('2026-11-20'); assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\*\*merge-ok\*\* ×2/)
  let led = JSON.parse(fs.readFileSync(L, 'utf8'))
  assert.equal(led.patterns.ignored, undefined)
  led.patterns['merge-ok'].status = 'fixed'; led.patterns['merge-ok'].fixedOn = '2026-11-20'
  fs.writeFileSync(L, JSON.stringify(led))
  run('2026-11-21')
  led = JSON.parse(fs.readFileSync(L, 'utf8'))
  assert.equal(led.patterns['merge-ok'].count, 4)
  assert.equal(led.patterns['merge-ok'].status, 'regressed')
  assert.ok(led.days['2026-11-21'])
})
