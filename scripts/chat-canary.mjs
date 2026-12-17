#!/usr/bin/env node
// The chat canary (docs/chat-canary.md): runs the chat scenarios (chat-canary.scenarios.json) against real models through
// a real Taskdesk, the way the apps use it: a message with files, a pick on a question card with a note, several picks, a
// written answer, a question on an option, a done card's next step, media on a card, a model switch in the middle of a
// chat. One chat per engine, the scenarios one after the other in it, so a run stays cheap. It catches what the fakes and
// recorded streams of the unit tests cannot: a provider that changed its CLI, events, tool schemas or limits.
//
// It starts its own test instance of this checkout (an empty data folder and home, never the service's sockets), signs
// it in with what the environment gives, and stops it at the end. Its accounts are not the main instance's, so their
// usage caps do not apply: the canary uses the reserve the caps leave. A provider with no capacity left is skipped
// ("no capacity"), never red.
//
//   node scripts/chat-canary.mjs [--engines claude:sonnet,codex,antigravity] [--scenarios text,ask-single] [--out dir] [--keep]
//   node scripts/chat-canary.mjs --check        # only checks the catalog
//
// Environment (keys never on the command line; the nightly job reads them from the key store):
//   CANARY_CLAUDE_TOKENS     Claude tokens (`claude setup-token`), whitespace-separated: the instance's Claude accounts
//                            (CANARY_CLAUDE_TOKEN for one)
//   CANARY_CODEX_HOMES       Codex sign-in folders (CODEX_HOME), colon-separated: the first is the instance's codex,
//                            the others its codex-2, codex-3, … (Taskdesk switches between them at a limit)
//   CANARY_AGY_HOMES         homes with an Antigravity sign-in (.gemini), colon-separated: the first with capacity is used
//   CANARY_OPENROUTER_KEY    an OpenRouter key (for an engine like openrouter:moonshotai/kimi-k2)
//   CANARY_ENGINES           default for --engines
// Exit 0: no scenario failed (skipped ones do not count). 1: one failed. 2: the canary itself could not run.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  capacityReason,
  catalogProblems,
  combineReplies,
  contractProblems,
  expectProblems,
  fill,
  fixtureFiles,
  lastDone,
  messageWith,
  nextEngine,
  noCapacity,
  openAsk,
  parseEngines,
  parseNdjson,
  rawEngineOf,
  report,
  stepKind,
  streamDiff,
  verdict,
} from './chat-canary-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TURN_MS = Number(process.env.CANARY_TURN_MS) || 6 * 60_000;

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/chat-canary.scenarios.json'), 'utf8'));
const problems = catalogProblems(catalog);
if (problems.length) {
  console.error(`The scenario catalog is broken:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  process.exit(2);
}
if (flag('check')) {
  console.log(`${catalog.scenarios.length} scenarios, catalog fine.`);
  process.exit(0);
}

const run = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
const engines = parseEngines(opt('engines', process.env.CANARY_ENGINES || 'claude:sonnet,codex,antigravity'));
const only = opt('scenarios', '');
const scenarios = only ? catalog.scenarios.filter((s) => only.split(',').includes(s.id)) : catalog.scenarios;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-chat-canary-'));
const out = path.resolve(opt('out', path.join(os.tmpdir(), `chat-canary-${run}`)));
fs.mkdirSync(out, { recursive: true });
const log = (...a) => console.log(`[canary ${new Date().toISOString().slice(11, 19)}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the test instance ----

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** The instance's home: empty but for links to the sign-ins the environment names and the person's own tools. */
function makeHome() {
  const home = path.join(data, 'home');
  fs.mkdirSync(home, { recursive: true });
  const real = process.env.TASKDESK_REAL_HOME || os.homedir();
  // Claude Code and other per-user installs, and git's identity (for agents that look at a repository).
  for (const p of ['.local/bin', '.gitconfig']) if (fs.existsSync(path.join(real, p))) linkInto(home, p, path.join(real, p));
  const codexHomes = (process.env.CANARY_CODEX_HOMES || '').split(':').filter((d) => d && fs.existsSync(path.join(d, 'auth.json')));
  // Only the first Codex home goes in before start; further accounts are linked after POST /api/providers names them
  // (addProvider skips any .codex-accounts/codex-<n> folder that already exists).
  if (codexHomes[0]) linkInto(home, '.codex', codexHomes[0]);
  return { home, codexHomes };
}

function linkInto(home, rel, target) {
  const at = path.join(home, rel);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.rmSync(at, { force: true, recursive: true });
  fs.symlinkSync(target, at);
}

/** Points the instance's .gemini at the next Antigravity home (agy reads $HOME/.gemini at each start). */
function useAgyHome(home, dir) {
  linkInto(home, '.gemini', path.join(dir, '.gemini'));
}

async function startInstance(home) {
  const port = await freePort();
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('TASKDESK_') || k.startsWith('CANARY_')) delete env[k];
  Object.assign(env, {
    HOME: home,
    TASKDESK_MODE: 'server',
    TASKDESK_DATA: path.join(data, 'data'),
    TASKDESK_PORT: String(port),
    TASKDESK_MOBILE: '0',
    TASKDESK_BROWSER: 'off',
    TASKDESK_PUSH_RELAY: 'off',
    TASKDESK_RETRO: 'off',
    TASKDESK_CARE_REPAIR: 'off',
    TASKDESK_RELOGIN: 'off',
    TASKDESK_WHATSAPP: 'off',
    TASKDESK_TELEGRAM: 'off',
    TASKDESK_SLACK: 'off',
    TASKDESK_DISCORD: 'off',
    TASKDESK_EMAIL: 'off',
    TASKDESK_INBOX_SYNC: 'off',
    TASKDESK_VERSION_CHECK: 'off',
    TASKDESK_REPORT_URL: 'off',
    TASKDESK_HEAVY_SLOTS: 'off',
    TASKDESK_RELAY: 'off',
    TASKDESK_RECORD_RAW_STREAMS: path.join(out, 'raw-streams'),
  });
  // Every token is an account of its own (CANARY1, CANARY2, …): at a limit Taskdesk goes on with the next, as live.
  const tokens = (process.env.CANARY_CLAUDE_TOKENS || process.env.CANARY_CLAUDE_TOKEN || '').split(/\s+/).filter(Boolean);
  tokens.forEach((t, i) => Object.assign(env, { [`TASKDESK_ACCOUNT_CANARY${i + 1}_TOKEN`]: t, [`TASKDESK_ACCOUNT_CANARY${i + 1}_EMAIL`]: `canary-${i + 1}` }));
  if (tokens.length) env.TASKDESK_ACCOUNTS = tokens.map((_, i) => `CANARY${i + 1}`).join(' ');
  if (process.env.CANARY_OPENROUTER_KEY) env.OPENROUTER_API_KEY = process.env.CANARY_OPENROUTER_KEY;
  const logFile = fs.openSync(path.join(out, 'service.log'), 'w');
  const child = spawn(process.execPath, [path.join(ROOT, 'server/index.ts')], { env, stdio: ['ignore', logFile, logFile] });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`the instance exited (${child.exitCode}); see ${out}/service.log`);
    if (await fetch(`${url}/api/settings`, { headers: { 'x-taskdesk': '1' } }).then((r) => r.ok, () => false)) return { child, url };
    await sleep(500);
  }
  child.kill();
  throw new Error('the instance did not answer within 60 s');
}

// ---- its API, as the apps call it ----

let base = '';
async function api(method, p, body) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { 'x-taskdesk': '1', ...(body !== undefined && !(body instanceof Buffer) ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : body instanceof Buffer ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${typeof json === 'string' ? json.slice(0, 200) : JSON.stringify(json).slice(0, 300)}`);
  return json;
}

const events = async (id) => {
  const v = await api('GET', `/api/tasks/${id}/events`);
  return Array.isArray(v) ? v : (v.events ?? []);
};

/** Waits until the task's turn (and any turn the orchestrator starts after it) is over. */
async function settle(id) {
  const t0 = Date.now();
  let seenBusy = false;
  let idleSince = 0;
  for (;;) {
    const t = await api('GET', `/api/tasks/${id}`);
    const busy = t.busy || (t.queue?.length ?? 0) > 0;
    if (busy) {
      seenBusy = true;
      idleSince = 0;
    } else {
      idleSince ||= Date.now();
      const quiet = Date.now() - idleSince;
      if ((seenBusy && quiet > 4000) || (!seenBusy && Date.now() - t0 > 45_000 && quiet > 4000)) return t;
    }
    if (Date.now() - t0 > TURN_MS) throw new Error(`the turn did not end within ${Math.round(TURN_MS / 60_000)} min`);
    await sleep(1500);
  }
}

async function setupProviders(home, codexHomes, agyHomes) {
  await api('POST', '/api/settings', { name: 'Canary', onboarded: true, memory: 'off' });
  const want = new Set(engines.map((e) => e.provider));
  const have = new Set((await api('GET', '/api/providers?fast=1')).providers.map((p) => p.id));
  if (want.has('codex') && !have.has('codex')) {
    await api('POST', '/api/providers', { kind: 'codex' });
    // Link each extra Codex folder after POST /api/providers names the slot (codex-2, codex-3, …).
    for (let i = 1; i < codexHomes.length; i++) {
      try {
        const added = await api('POST', '/api/providers', { kind: 'codex' });
        if (added?.id) linkInto(home, `.codex-accounts/${added.id}`, codexHomes[i]);
      } catch (e) {
        log(`codex account ${i + 1}: ${e.message}`);
      }
    }
  }
  if (want.has('antigravity') && !have.has('antigravity')) {
    if (agyHomes[0]) useAgyHome(home, agyHomes[0]);
    await api('POST', '/api/providers', { kind: 'antigravity' });
  }
  if (want.has('openrouter') && !have.has('openrouter') && process.env.CANARY_OPENROUTER_KEY) {
    await api('POST', '/api/providers', { kind: 'openrouter' });
  }
  // A limit never moves a canary chat to another provider: that would test the wrong model.
  const modes = Object.fromEntries([...want].map((p) => [p, 'ask']));
  await api('POST', '/api/settings', { fallback: { modes } });
}

/** Is the engine's provider signed in and does it have capacity? Codex checks every added account; Antigravity tries the next home. */
async function ready(e, home, agyHomes) {
  const list = (await api('GET', '/api/providers?fast=1')).providers ?? [];
  const info = list.find((p) => p.id === e.provider);
  const accountIds = info?.accountIds?.length > 1 ? info.accountIds : [e.provider];
  if (accountIds.length > 1) {
    let last = null;
    let lastSkip = null;
    for (const aid of accountIds) {
      const st = await api('GET', `/api/providers/${encodeURIComponent(aid)}/status?refresh=1`).catch((err) => ({ ready: false, status: err.message }));
      last = st;
      if (!st.ready) {
        lastSkip ??= `not set up here: ${st.status ?? 'not ready'}`;
        continue;
      }
      const none = noCapacity(st);
      if (!none) {
        // Put the ready account first so Taskdesk's pickAccount starts on it instead of an exhausted slot.
        const order = [aid, ...accountIds.filter((id) => id !== aid)];
        await api('POST', `/api/providers/${encodeURIComponent(e.provider)}/account-order`, { order }).catch(() => {});
        return { status: st, account: aid };
      }
      lastSkip = `no capacity: ${none}`;
    }
    return { skip: lastSkip ?? 'not set up here', status: last };
  }
  for (let i = 0; ; i++) {
    const st = await api('GET', `/api/providers/${encodeURIComponent(e.provider)}/status?refresh=1`).catch((err) => ({ ready: false, status: err.message }));
    if (!st.ready) return { skip: `not set up here: ${st.status ?? 'not ready'}`, status: st };
    const none = noCapacity(st);
    if (!none) return { status: st, account: e.provider };
    if (e.provider === 'antigravity' && agyHomes[i + 1]) {
      log(`antigravity: ${none}, trying the next sign-in`);
      useAgyHome(home, agyHomes[i + 1]);
      continue;
    }
    return { skip: `no capacity: ${none}`, status: st };
  }
}

// ---- one engine's chat ----

async function upload(name) {
  const bytes = fixtureFiles()[name];
  return api('POST', `/api/upload?name=${encodeURIComponent(name)}`, bytes);
}

async function runEngine(e, results, ctx) {
  const record = (scenario, state, why = '') => {
    results.push({ engine: e.id, scenario, state, why });
    log(`${e.id} · ${scenario}: ${state}${why ? ` (${why})` : ''}`);
  };
  const init = ctx.state.get(e.id);
  if (init?.skip) {
    for (const s of scenarios) record(s.id, 'skip', init.skip);
    record('contract', 'skip', init.skip);
    return;
  }
  const model = init?.model ?? (e.model || '');
  const account = init?.account || e.provider;
  let task = null;
  let current = e;
  let exhausted = null; // set once the engine runs out: the rest is skipped
  for (const s of scenarios) {
    if (exhausted) {
      record(s.id, 'skip', exhausted);
      continue;
    }
    const vars = { run, engine: e.provider };
    let seen = task ? new Set((await events(task)).map((x) => x.id)) : new Set();
    let failed = null;
    try {
      for (const step of s.steps) {
        const kind = stepKind(step);
        if (kind === 'expect') {
          const all = await events(task);
          const since = all.filter((x) => !seen.has(x.id));
          const p = expectProblems(step.expect, since, all);
          if (step.expect.onNext) {
            const t = await api('GET', `/api/tasks/${task}`);
            if (t.provider && t.provider !== current.provider && !t.provider.startsWith(`${current.provider}-`)) p.push(`the chat runs on ${t.provider}, not ${current.provider}`);
          }
          if (step.expect.done?.media) {
            for (const m of lastDone(all)?.media ?? []) {
              const res = await fetch(`${base}/media?path=${encodeURIComponent(m)}`, { headers: { 'x-taskdesk': '1' } });
              if (!res.ok) p.push(`its media ${path.basename(m)} does not load: ${res.status}`);
            }
          }
          if (p.length) throw new Error(p.join('; '));
          seen = new Set(all.map((x) => x.id));
          continue;
        }
        if (kind === 'switch') {
          if (engines.length < 2) throw Object.assign(new Error('needs a second engine in the run'), { skip: true });
          const to = nextEngine(engines, current.id, (cand) => !ctx.state.get(cand.id)?.skip);
          if (!to) {
            const other = nextEngine(engines, current.id);
            const why = other ? `${other.id} is skipped: ${ctx.state.get(other.id)?.skip}` : 'no other engine available';
            throw Object.assign(new Error(why), { skip: true });
          }
          const st = ctx.state.get(to.id);
          await api('POST', `/api/tasks/${task}/model`, { provider: st?.account || to.provider, model: to.model || st?.model || '' });
          current = to;
          continue;
        }
        if (kind === 'send') {
          const uploads = [];
          for (const f of step.attach ?? []) uploads.push(await upload(f));
          const text = messageWith(fill(step.send, vars), uploads);
          if (!task) {
            const t = await api('POST', '/api/tasks', { prompt: text, cwd: ctx.work, provider: account, model });
            task = t.id;
            ctx.tasks.push({ engine: e.id, id: task });
          } else await api('POST', `/api/tasks/${task}/reply`, { text, mode: 'continue' });
        } else if (kind === 'pick' || kind === 'picks' || kind === 'answer') {
          const ask = openAsk(await events(task));
          if (!ask) throw new Error('no open question card to answer');
          const labels = kind === 'pick' ? [step.pick] : kind === 'picks' ? step.picks : [];
          const opts = labels.map((l) => (ask.options ?? []).find((o) => o.label.toLowerCase() === l.toLowerCase()));
          if (opts.some((o) => !o)) throw new Error(`the card has no option ${labels.join('/')} (it has ${(ask.options ?? []).map((o) => o.label).join(', ')})`);
          const text = kind === 'answer' ? step.answer : combineReplies(opts.map((o) => o.reply || o.label));
          await api('POST', `/api/tasks/${task}/reply`, { text, mode: 'continue', askId: ask.id, ...(step.note ? { note: step.note } : {}) });
        } else if (kind === 'explain') {
          const ask = openAsk(await events(task));
          if (!ask) throw new Error('no open question card to ask about');
          await api('POST', `/api/tasks/${task}/explain`, { cardId: ask.id, index: step.explain, text: step.text });
        } else if (kind === 'next') {
          const done = lastDone(await events(task));
          if (!done) throw new Error('no done card');
          await api('POST', `/api/tasks/${task}/next`, { index: step.next, ...(step.note ? { note: step.note } : {}) });
        }
        await settle(task);
      }
      record(s.id, 'pass');
    } catch (err) {
      failed = err;
    }
    if (failed) {
      if (failed.skip) {
        record(s.id, 'skip', failed.message);
      } else {
        const t = task ? await api('GET', `/api/tasks/${task}`).catch(() => null) : null;
        const since = task ? (await events(task).catch(() => [])).filter((x) => !seen.has(x.id)) : [];
        const cap = capacityReason(t, since, current.provider);
        if (cap) {
          exhausted = `no capacity: ${cap}`;
          record(s.id, 'skip', exhausted);
        } else record(s.id, 'fail', failed.message);
      }
    }
    if (current !== e && task) {
      // Back to this engine for the next scenarios (the handover scenario moved the chat).
      await api('POST', `/api/tasks/${task}/model`, { provider: account, model }).catch(() => {});
      current = e;
    }
  }
  if (task) {
    const all = await events(task);
    fs.writeFileSync(path.join(out, `events-${e.id.replace(/[^\w.-]+/g, '_')}.json`), JSON.stringify(all, null, 1));
    const c = contractProblems(all);
    record('contract', c.length ? 'fail' : 'pass', c.slice(0, 5).join(' | '));
  } else record('contract', 'skip', exhausted ?? 'no chat');
}

async function main() {
  const started = Date.now();
  const { home, codexHomes } = makeHome();
  const agyHomes = (process.env.CANARY_AGY_HOMES || '').split(':').filter((d) => d && fs.existsSync(path.join(d, '.gemini')));
  const work = path.join(data, 'work');
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(work, 'canary.png'), fixtureFiles()['canary.png']);
  log(`instance in ${data}, report in ${out}`);
  const { child, url } = await startInstance(home);
  base = url;
  const results = [];
  const ctx = { home, agyHomes, work, tasks: [], state: new Map() };
  try {
    await setupProviders(home, codexHomes, agyHomes);
    // Readiness first, so the handover scenario knows which engine it can switch to.
    for (const e of engines) {
      const r = await ready(e, home, agyHomes);
      ctx.state.set(e.id, { skip: r.skip, model: e.model || (r.status?.models ?? []).find(Boolean) || '', account: r.account || e.provider });
      log(`ready ${e.id}: ${r.skip ? `skip (${r.skip})` : `ok (${r.account || e.provider})`}`);
    }
    for (const e of engines) await runEngine(e, results, ctx);
  } finally {
    if (!flag('keep')) {
      for (const t of ctx.tasks) await api('POST', `/api/tasks/${t.id}/stop`, {}).catch(() => {});
      child.kill('SIGTERM');
      await sleep(1500);
      fs.rmSync(data, { recursive: true, force: true });
    } else log(`kept: ${url} (data ${data}); stop it with kill ${child.pid}`);
  }
  let commit = '';
  let fullCommit = '';
  try {
    commit = execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
    fullCommit = execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {}
  const streamDrift = compareRawStreams(path.join(out, 'raw-streams'), engines);
  if (streamDrift.length) fs.writeFileSync(path.join(out, 'stream-diff.json'), JSON.stringify(streamDrift, null, 1));
  const ended = Date.now();
  const all = [...scenarios, { id: 'contract', title: 'Chat rows fit the ChatItem contract' }];
  const md = report({ run, commit, engines, scenarios: all, results, started, ended, streamDrift });
  const v = verdict(results);
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ run, commit, fullCommit, started, ended, engines: engines.map((e) => e.id), verdict: v, streamDrift, results }, null, 1));
  fs.writeFileSync(path.join(out, 'report.md'), md);
  console.log(`\n${md}`);
  process.exit(v.ok ? 0 : 1);
}

function loadFixtureEvents(engine) {
  const dirs = [path.join(ROOT, 'server/engines/fixtures', engine)];
  if (engine === 'codex') dirs.push(path.join(ROOT, 'server/fixtures/codex-appserver'));
  const outEvents = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.ndjson')) continue;
      outEvents.push(...parseNdjson(fs.readFileSync(path.join(dir, f), 'utf8')));
    }
  }
  return outEvents;
}

function compareRawStreams(rawDir, runEngines) {
  if (!fs.existsSync(rawDir)) return [];
  const families = [...new Set(runEngines.map((e) => rawEngineOf(e.provider)))];
  const diffs = [];
  for (const family of families) {
    const file = path.join(rawDir, `${family}.ndjson`);
    if (!fs.existsSync(file)) continue;
    const recorded = parseNdjson(fs.readFileSync(file, 'utf8'));
    const diff = streamDiff(family, recorded, loadFixtureEvents(family));
    diffs.push(diff);
    if (diff.unknown.length) log(`stream-drift · ${family}: ${diff.unknown.length} unknown event type(s): ${diff.unknown.join(', ')}`);
    else log(`stream-drift · ${family}: ok (${diff.total} raw events, ${diff.observed.length} known types)`);
  }
  return diffs;
}

main().catch((e) => {
  console.error(`The canary could not run: ${e.stack || e.message}`);
  process.exit(2);
});
