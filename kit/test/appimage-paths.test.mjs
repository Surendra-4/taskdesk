// The paths the kit writes into Claude Code's settings when it runs from the Linux AppImage (#3937): never the mount
// (/tmp/.mount_…, a new one on every start), always the app's stable link (electron/localservice.cjs `linkService`).
// Two starts are played with the real kit: copied into a fake mount, run by a Node linked into it, with a fake `claude`.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const { linkService, serviceLink } = createRequire(import.meta.url)('../../electron/localservice.cjs')
const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = process.platform === 'win32'

// `claude mcp remove|add-json <name> …`: what the kit uses of it.
const CLAUDE = `#!${process.execPath}
const fs = require('fs'), f = process.env.HOME + '/.claude.json', [, , , verb, name, json] = process.argv
const j = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {}
j.mcpServers ??= {}
if (verb === 'remove') delete j.mcpServers[name]
if (verb === 'add-json') j.mcpServers[name] = JSON.parse(json)
fs.writeFileSync(f, JSON.stringify(j))
`

function fakeHome(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ckappimage-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  fs.mkdirSync(path.join(home, 'bin'))
  fs.writeFileSync(path.join(home, 'bin', 'claude'), CLAUDE, { mode: 0o755 })
  fs.mkdirSync(path.join(home, '.config', 'taskdesk'), { recursive: true })
  fs.writeFileSync(path.join(home, '.config', 'taskdesk', 'connectors.json'), JSON.stringify({ connectors: { local: { type: 'stdio', command: 'true', args: [] } } }))
  const mount = name => {
    const root = path.join(home, `.mount_${name}`, 'taskdesk', 'resources', 'service')
    fs.cpSync(KIT, path.join(root, 'kit'), { recursive: true, filter: f => f !== path.join(KIT, 'test') })
    fs.mkdirSync(path.join(root, 'runtime', 'bin'), { recursive: true })
    fs.symlinkSync(process.execPath, path.join(root, 'runtime', 'bin', 'node'))
    return root
  }
  const env = { HOME: home, PATH: `${path.join(home, 'bin')}:/usr/bin:/bin`, TASKDESK_KIT_SECRETS: 'file' }
  const apply = root => {
    const r = spawnSync(path.join(root, 'runtime', 'bin', 'node'), [path.join(root, 'kit', 'bin', 'taskdesk'), 'apply'], { env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr || r.stdout)
  }
  const registered = () => JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).mcpServers.local
  return { home, env, mount, apply, registered }
}

test('a connector registered from an AppImage still starts after the app was mounted somewhere else', { skip }, t => {
  const { home, env, mount, apply, registered } = fakeHome(t)
  const one = mount('TaskdeAAAAAA')
  linkService({ home, root: one })
  apply(one)
  const before = registered()
  assert.equal(before.command, path.join(serviceLink(home), 'runtime', 'bin', 'node'))
  assert.deepEqual(before.args, [path.join(serviceLink(home), 'kit', 'bin', 'taskdesk'), 'run', 'local'])

  // The app quits (its mount goes) and starts again from a new one. Nothing registers the connector again.
  fs.rmSync(path.join(home, '.mount_TaskdeAAAAAA'), { recursive: true })
  linkService({ home, root: mount('TaskdeBBBBBB') })
  const r = spawnSync(before.command, before.args, { env, encoding: 'utf8' })
  assert.equal(r.error, undefined)
  assert.equal(r.status, 0, r.stderr)
})

test('a kit the link does not lead to keeps its own path', { skip }, t => {
  const { home, mount, apply, registered } = fakeHome(t)
  linkService({ home, root: mount('TaskdeAAAAAA') })
  const other = mount('checkout')
  apply(other)
  assert.equal(registered().args[0], path.join(other, 'kit', 'bin', 'taskdesk'))
  fs.unlinkSync(serviceLink(home))
  fs.symlinkSync(path.join(home, 'gone'), serviceLink(home))
  apply(other)
  assert.equal(registered().args[0], path.join(other, 'kit', 'bin', 'taskdesk'), 'a link that leads nowhere')
})
