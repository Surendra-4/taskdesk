// The keep-awake hook (hooks/lid-awake.sh): `recompute` keeps a marker while its process runs and drops it once the
// process is gone. HOME is a temp folder, and `pmset` and `sudo` are stand-ins on the PATH that only record, so the
// Mac's sleep setting is never touched. Run: node --test test/*.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'lid-awake.sh')

/** A temp HOME with an empty marker folder, and a bin folder whose pmset and sudo only record. */
function sandbox() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lidawake-')))
  const bin = path.join(root, 'bin')
  const dir = path.join(root, '.claude', 'awake')
  fs.mkdirSync(bin)
  fs.mkdirSync(dir, { recursive: true })
  const log = path.join(root, 'sudo.log')
  fs.writeFileSync(path.join(bin, 'pmset'), '#!/bin/sh\necho " SleepDisabled\t\t0"\n', { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'sudo'), `#!/bin/sh\necho "$*" >> '${log}'\n`, { mode: 0o755 })
  // The hook runs as a child of this test (node), so its marker holds this process: one that runs.
  const run = (mode, lang, input = '') =>
    spawnSync('bash', [SCRIPT, mode], { input, env: { HOME: root, PATH: `${bin}:/usr/bin:/bin:/usr/sbin`, LANG: lang, LC_ALL: lang }, encoding: 'utf8' })
  return {
    run,
    read: (name) => (fs.existsSync(path.join(dir, `${name}.busy`)) ? fs.readFileSync(path.join(dir, `${name}.busy`), 'utf8').trim() : null),
    sudo: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''),
  }
}

/** A process's start time as `ps -o lstart=` prints it in one language, whitespace normalized like the script does. */
const startedIn = (pid, lang) =>
  spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { PATH: '/usr/bin:/bin', LANG: lang, LC_ALL: lang }, encoding: 'utf8' }).stdout.trim().split(/\s+/).join(' ')

test('a session in a Terminal in another language keeps its marker through the English recompute', (t) => {
  // Without the German locale (some Linux CI images) ps prints English in both: nothing to compare.
  const german = startedIn(process.pid, 'de_DE.UTF-8')
  if (!german || german === startedIn(process.pid, 'C')) return t.skip('the de_DE.UTF-8 locale is not installed here')
  const { run, read, sudo } = sandbox()
  // A Claude Code hook in a German Terminal marks its session busy.
  run('busy', 'de_DE.UTF-8', '{"session_id":"s1"}')
  assert.match(read('s1') ?? '', new RegExp(`^${process.pid} `), 'the hook wrote a marker for its session')
  // The service (en_US.UTF-8) and the sync job (no LANG) check it every minute and every 10 minutes.
  for (const lang of ['en_US.UTF-8', 'C']) {
    assert.equal(run('recompute', lang).status, 0)
    assert.ok(read('s1'), `the marker of the running session is kept by a recompute in ${lang}`)
  }
  assert.match(sudo(), /pmset -a disablesleep 1/, 'sleep stays off while the session works')
  assert.doesNotMatch(sudo(), /disablesleep 0/)
})
