// Taskdesk's own agent loop (agentloop.ts) against a fake OpenAI-compatible server: a turn with tool calls, resume of
// a session, a failed tool, compaction near the context window, and the provider glue (loopturn.ts, ownLoop).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chatUrl, loadSession, repair, runLoop, askOnce, runCommand, runBuiltin, LoopHttpError, type LoopUsage, type Msg } from './agentloop.ts';
import { loopEndpoint, loopFunctionName, loopInstructions, loopIntro, ollamaWindow, OLLAMA_DEFAULT_WINDOW, INSTRUCTIONS_MAX } from './loopturn.ts';
import { loopGuard, matches, preToolHooks } from './loophooks.ts';
import { until } from './testuntil.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-loop-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

type Reply = { text?: string; calls?: { name: string; args: unknown }[]; usage?: { prompt: number; completion: number }; status?: number; plain?: boolean; raw?: unknown[]; finish?: string; hang?: boolean };
type Req = { messages: Msg[]; tools?: { function: { name: string } }[]; model: string; stream: boolean; usage?: unknown };

/** A fake chat completions server: answers from `script` in order (streamed as SSE), records every request. */
async function fakeServer(script: Reply[]) {
  const seen: { req: Req; auth: string | undefined; url: string }[] = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      seen.push({ req: JSON.parse(body) as Req, auth: req.headers.authorization, url: req.url ?? '' });
      const r = script[n++] ?? { text: 'done' };
      if (r.status) {
        res.writeHead(r.status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'Insufficient credits' } }));
        return;
      }
      const id = `gen-${n}`;
      const usage = { prompt_tokens: r.usage?.prompt ?? 100, completion_tokens: r.usage?.completion ?? 10, prompt_tokens_details: { cached_tokens: 40 }, cost: 0.0001 };
      if (r.plain) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id, model: 'fake/model', choices: [{ message: { content: r.text ?? '' }, finish_reason: 'stop' }], usage }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      res.write(': OPENROUTER PROCESSING\n\n');
      for (const c of r.raw ?? []) send({ id, ...(c as object) });
      if (r.text) for (const part of r.text.match(/.{1,5}/gs) ?? []) send({ id, model: 'fake/model', choices: [{ delta: { content: part } }] });
      (r.calls ?? []).forEach((c, i) => {
        const args = JSON.stringify(c.args);
        send({ id, choices: [{ delta: { tool_calls: [{ index: i, id: `call_${n}_${i}`, type: 'function', function: { name: c.name, arguments: args.slice(0, 7) } }] } }] });
        send({ id, choices: [{ delta: { tool_calls: [{ index: i, function: { arguments: args.slice(7) } }] } }] });
      });
      send({ id, choices: [{ delta: {}, finish_reason: r.finish ?? (r.calls?.length ? 'tool_calls' : 'stop') }] });
      send({ id, model: 'fake/model', choices: [], usage });
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/api`, seen, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const base = (url: string, name: string) => ({ baseUrl: url, apiKey: 'sk-test', model: 'fake/model', system: 'You are a test agent.', sessionFile: path.join(dir, `${name}.json`), cwd: dir });

test('chatUrl adds /v1/chat/completions where needed', () => {
  assert.equal(chatUrl('https://openrouter.ai/api'), 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(chatUrl('http://127.0.0.1:1234/v1/'), 'http://127.0.0.1:1234/v1/chat/completions');
  assert.equal(chatUrl('http://127.0.0.1:11434'), 'http://127.0.0.1:11434/v1/chat/completions');
});

test('tool names are valid function names, unique and short', () => {
  assert.equal(loopFunctionName('taskdesk', 'ask_user'), 'mcp__taskdesk__ask_user');
  assert.equal(loopFunctionName('my.server', 'a/b'), 'mcp__my_server__a_b');
  const long = loopFunctionName('x'.repeat(40), 'y'.repeat(40));
  assert.ok(long.length <= 64 && /^[a-zA-Z0-9_-]+$/.test(long));
  assert.notEqual(long, loopFunctionName('x'.repeat(40), 'y'.repeat(39) + 'z'));
});

test('endpoints: bearer key; a custom endpoint also gets x-api-key', () => {
  const or = loopEndpoint({ id: 'openrouter', kind: 'openrouter', name: 'OpenRouter', models: [] }, 'k1');
  assert.equal(or.baseUrl, 'https://openrouter.ai/api');
  assert.equal(or.apiKey, 'k1');
  assert.equal(or.headers['x-api-key'], undefined);
  const custom = loopEndpoint({ id: 'custom', kind: 'anthropic', name: 'Gateway', baseUrl: 'https://gw.example.com/', models: [] }, 'k2');
  assert.equal(custom.baseUrl, 'https://gw.example.com');
  assert.equal(custom.headers['x-api-key'], 'k2');
});

test('a turn with tool calls: writes a file, streams text, reports usage, saves the session', async () => {
  const s = await fakeServer([
    { text: 'Writing the file.', calls: [{ name: 'Write', args: { file_path: 'hello.txt', content: 'hi\n' } }, { name: 'mcp__taskdesk__set_title', args: { title: 'Hello' } }] },
    { calls: [{ name: 'Bash', args: { command: 'cat hello.txt && echo ok' } }] },
    { text: 'Done: hello.txt says hi.' },
  ]);
  const texts: string[] = [];
  const tools: { id: string; name: string; result?: string; isError?: boolean }[] = [];
  const usage: LoopUsage[] = [];
  const titles: unknown[] = [];
  const r = await runLoop({
    ...base(s.url, 'turn'),
    tools: [{ name: 'mcp__taskdesk__set_title', description: 'Name the task', parameters: { type: 'object', properties: { title: { type: 'string' } } }, call: async (a) => (titles.push(a.title), { text: 'ok' }) }],
    onText: (t) => texts.push(t),
    onTool: (id, name, _input, result) => result && tools.push({ id, name, result: result.text, isError: result.isError }),
    onUsage: (u) => usage.push(u),
  }, 'Make hello.txt', 'loop-turn');
  await s.close();
  assert.equal(r.stopped, 'end');
  assert.equal(r.steps, 3);
  assert.equal(r.lastText, 'Done: hello.txt says hi.');
  assert.deepEqual(texts, ['Writing the file.', 'Done: hello.txt says hi.']);
  assert.equal(fs.readFileSync(path.join(dir, 'hello.txt'), 'utf8'), 'hi\n');
  assert.deepEqual(titles, ['Hello']);
  assert.deepEqual(tools.map((t) => t.name), ['Write', 'mcp__taskdesk__set_title', 'Bash']);
  assert.match(tools[0].result!, /\(1 lines\)\.$/); // 'hi\n' is one line, as git counts
  assert.match(tools[2].result!, /hi\nok/);
  assert.equal(usage.length, 3);
  assert.deepEqual({ prompt: usage[0].prompt, cached: usage[0].cached, cost: usage[0].cost, model: usage[0].model }, { prompt: 100, cached: 40, cost: 0.0001, model: 'fake/model' });
  // The request: the system prompt first, built-in and external tools, streamed, the key as a bearer token.
  const first = s.seen[0];
  assert.equal(first.url, '/api/v1/chat/completions');
  assert.equal(first.auth, 'Bearer sk-test');
  assert.equal(first.req.stream, true);
  // OpenRouter's usage field only when asked for (extraBody): other servers may refuse it.
  assert.equal(first.req.usage, undefined);
  // Usage ids are unique per call, also when the API repeats its id.
  assert.equal(new Set(usage.map((u) => u.id)).size, 3);
  assert.equal(first.req.messages[0].role, 'system');
  assert.deepEqual(first.req.tools!.map((t) => t.function.name), ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'TodoWrite', 'mcp__taskdesk__set_title']);
  // The tool results went back with their call ids.
  const second = s.seen[1].req.messages;
  assert.deepEqual(second.filter((m) => m.role === 'tool').map((m) => (m as { tool_call_id: string }).tool_call_id), ['call_1_0', 'call_1_1']);
  const saved = loadSession(path.join(dir, 'turn.json'), 'x');
  assert.equal(saved.id, 'loop-turn');
  assert.deepEqual(saved.messages.map((m) => m.role), ['user', 'assistant', 'tool', 'tool', 'assistant', 'tool', 'assistant']);
});

test('resume: the next turn has the conversation; a cut-off tool call gets a result', async () => {
  const file = path.join(dir, 'resume.json');
  // A turn a restart cut off after the model asked for a tool.
  fs.writeFileSync(file, JSON.stringify({ id: 'loop-r', updatedAt: 1, messages: [
    { role: 'user', content: 'First goal' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'Bash', arguments: '{"command":"sleep 100"}' } }] },
  ] }));
  const s = await fakeServer([{ text: 'Back again.' }]);
  const r = await runLoop(base(s.url, 'resume'), 'Go on', 'loop-r');
  await s.close();
  assert.equal(r.lastText, 'Back again.');
  const sent = s.seen[0].req.messages;
  assert.deepEqual(sent.map((m) => m.role), ['system', 'user', 'assistant', 'tool', 'user']);
  assert.match((sent[3] as { content: string }).content, /interrupted/);
  assert.equal((sent[4] as { content: string }).content, 'Go on');
  assert.equal(loadSession(file, 'x').messages.length, 5);
  // repair keeps answered calls as they are.
  const ok: Msg[] = [{ role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'Read', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'a', content: 'x' }];
  assert.deepEqual(repair(ok), ok);
});

test('a failed tool goes back to the model as an error and the turn goes on', async () => {
  fs.writeFileSync(path.join(dir, 'f.txt'), 'alpha\n');
  const s = await fakeServer([
    { calls: [{ name: 'Edit', args: { file_path: 'f.txt', old_string: 'beta', new_string: 'gamma' } }, { name: 'Nope', args: {} }] },
    { calls: [{ name: 'Edit', args: { file_path: 'f.txt', old_string: 'alpha', new_string: 'gamma' } }] },
    { text: 'Fixed.' },
  ]);
  const errors: boolean[] = [];
  const r = await runLoop({ ...base(s.url, 'fail'), onTool: (_i, _n, _a, res) => res && errors.push(!!res.isError) }, 'Change alpha', 'loop-f');
  await s.close();
  assert.equal(r.lastText, 'Fixed.');
  assert.deepEqual(errors, [true, true, false]);
  const results = s.seen[1].req.messages.filter((m) => m.role === 'tool').map((m) => (m as { content: string }).content);
  assert.match(results[0], /^Error: old_string not found/);
  assert.match(results[1], /no tool "Nope"/);
  assert.equal(fs.readFileSync(path.join(dir, 'f.txt'), 'utf8'), 'gamma\n');
});

test('near the context window the older part is summarized (compaction), the current turn stays', async () => {
  const file = path.join(dir, 'compact.json');
  const old: Msg[] = [];
  for (let i = 0; i < 6; i++) old.push({ role: 'user', content: `Earlier ask ${i} ${'x'.repeat(800)}` }, { role: 'assistant', content: `Earlier answer ${i}` });
  fs.writeFileSync(file, JSON.stringify({ id: 'loop-c', updatedAt: 1, messages: old }));
  const s = await fakeServer([
    { plain: true, text: 'SUMMARY: six asks answered.' },
    { text: 'Still here.', usage: { prompt: 300, completion: 5 } },
  ]);
  const compacted: { before: number; after: number; summary: string }[] = [];
  const r = await runLoop({ ...base(s.url, 'compact'), contextWindow: 1000, onCompact: (before, after, summary) => compacted.push({ before, after, summary }) }, 'New ask', 'loop-c');
  await s.close();
  assert.equal(r.lastText, 'Still here.');
  assert.equal(compacted.length, 1);
  assert.equal(compacted[0].summary, 'SUMMARY: six asks answered.');
  assert.ok(compacted[0].after < compacted[0].before);
  // The summary call has no tools and gets the old conversation; the next call starts with the summary note.
  assert.equal(s.seen[0].req.tools, undefined);
  assert.match((s.seen[0].req.messages[1] as { content: string }).content, /Earlier ask 5/);
  const next = s.seen[1].req.messages;
  assert.match((next[1] as { content: string }).content, /compacted\. Its summary:\nSUMMARY: six asks answered\./);
  assert.equal((next.at(-1) as { content: string }).content, 'New ask');
  assert.ok(!JSON.stringify(next).includes('Earlier ask 3'));
});

test('a manual /compact only compacts; errors carry their status', async () => {
  const file = path.join(dir, 'manual.json');
  fs.writeFileSync(file, JSON.stringify({ id: 'loop-m', updatedAt: 1, messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }, { role: 'assistant', content: 'd' }] }));
  const s = await fakeServer([{ plain: true, text: 'short summary' }, { status: 402 }]);
  let n = 0;
  const r = await runLoop({ ...base(s.url, 'manual'), onCompact: () => n++ }, '/compact', 'loop-m');
  assert.equal(r.steps, 0);
  assert.equal(n, 1);
  await assert.rejects(askOnce({ baseUrl: s.url, model: 'm' }, 'sys', 'hi'), (e) => e instanceof LoopHttpError && e.status === 402);
  await s.close();
});

test('ownLoop: the setting, the env switch, and Claude Code missing', async () => {
  const { engineOf, ownLoop } = await import('./providers.ts');
  const p = (kind: 'openrouter' | 'codex' | 'ollama', loop?: boolean) => ({ id: kind, kind, name: kind, models: [], ...(loop ? { loop } : {}) });
  const saved = { own: process.env.TASKDESK_OWN_LOOP, claude: process.env.TASKDESK_CLAUDE };
  try {
    process.env.TASKDESK_CLAUDE = process.execPath; // "installed"
    delete process.env.TASKDESK_OWN_LOOP;
    assert.equal(engineOf(p('openrouter')), 'claude');
    assert.equal(engineOf(p('openrouter', true)), 'loop');
    assert.equal(engineOf(p('codex', true)), 'codex');
    process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude'); // not installed: the loop by itself
    assert.equal(engineOf(p('openrouter')), 'loop');
    assert.equal(engineOf(p('codex')), 'codex');
    process.env.TASKDESK_CLAUDE = process.execPath;
    process.env.TASKDESK_OWN_LOOP = '1';
    assert.equal(engineOf(p('ollama')), 'loop');
    process.env.TASKDESK_OWN_LOOP = '0';
    assert.equal(ownLoop(p('ollama', true)), false);
  } finally {
    if (saved.own === undefined) delete process.env.TASKDESK_OWN_LOOP;
    else process.env.TASKDESK_OWN_LOOP = saved.own;
    if (saved.claude === undefined) delete process.env.TASKDESK_CLAUDE;
    else process.env.TASKDESK_CLAUDE = saved.claude;
  }
});

test('guard: a PreToolUse hook that exits 2 refuses the call; the Bot level is checked without hooks', async () => {
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  const work = fs.mkdtempSync(path.join(dir, 'work-'));
  fs.mkdirSync(path.join(work, '.git'));
  fs.mkdirSync(path.join(home, '.claude'));
  const hook = path.join(home, 'no-rm.sh');
  // Reads the call from stdin like Claude Code's hooks; refuses commands with "rm -rf".
  fs.writeFileSync(hook, '#!/bin/bash\nin=$(cat)\nif grep -q "rm -rf" <<<"$in"; then echo "Blocked by test-hook: no rm -rf" >&2; exit 2; fi\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `'${hook}'` }] }, { matcher: 'mcp__.*', hooks: [{ type: 'command', command: 'exit 1' }] }] } }));
  fs.mkdirSync(path.join(work, '.claude'));
  fs.writeFileSync(path.join(work, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Write|Edit', hooks: [{ type: 'command', command: 'echo \'{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"no writes here"}}\'' }] }] } }));
  const hooks = preToolHooks(work, home);
  assert.deepEqual(hooks.map((h) => h.matcher), ['Bash', 'mcp__.*', 'Write|Edit']);
  assert.ok(matches('Bash|mcp__.*', 'mcp__github__x') && !matches('Bash', 'BashOutput') && matches(undefined, 'Read'));
  const env = process.env as Record<string, string>;
  const g = loopGuard({ cwd: work, env, sessionId: 'loop-g', hooks });
  assert.match((await g('Bash', { command: 'rm -rf /tmp/x' }))!.block!, /no rm -rf/);
  assert.equal(await g('Bash', { command: 'ls' }), null);
  assert.equal(await g('mcp__x__y', {}), null); // a hook that fails (exit 1) lets the call run
  assert.equal((await g('Edit', { file_path: 'a' }))!.block, 'no writes here');
  // "ask" and "defer" refuse the call too: nobody can answer during a loop turn.
  const asks = (d: string) => loopGuard({ cwd: work, env, sessionId: 'loop-g', hooks: [{ matcher: 'Write', command: `echo '{"hookSpecificOutput":{"permissionDecision":"${d}","permissionDecisionReason":"look first"}}'`, timeoutMs: 5000, source: 'test' }] });
  assert.match((await asks('ask')('Write', { file_path: 'a' }))!.block!, /person's OK first \(look first\)/);
  assert.match((await asks('defer')('Write', { file_path: 'a' }))!.block!, /nobody can answer/);
  // A Bot at level 1: no merge, no deploy, whatever hooks there are; level 2 may merge.
  const bot = loopGuard({ cwd: work, env, sessionId: 'loop-g', hooks: [], botLevel: '1' });
  assert.match((await bot('Bash', { command: 'gh pr merge 12 --squash' }))!.block!, /level 1: merging needs level 2/);
  assert.match((await bot('mcp__github__merge_pull_request', { owner: 'o', repo: 'r', pullNumber: 3 }))!.block!, /merging needs level 2/);
  // Calling the same tool through connectors.call_tool must still hit levelBlock and PreToolUse hooks (CWE-863).
  assert.match((await bot('mcp__connectors__call_tool', { server: 'github', tool: 'merge_pull_request', arguments: { owner: 'o', repo: 'r', pullNumber: 3 } }))!.block!, /merging needs level 2/);
  assert.match((await bot('call_tool', { server: 'github', tool: 'merge_pull_request', arguments: { owner: 'o', repo: 'r', pullNumber: 3 } }))!.block!, /merging needs level 2/);
  assert.equal(await bot('mcp__connectors__call_tool', { server: 'github' }), null); // listing tools without `tool` still allowed
  const ghHook = { matcher: 'mcp__github__merge_pull_request', command: 'in=$(cat); grep -q \'"pullNumber":7\' <<<"$in" && { echo "hook saw unwrapped merge" >&2; exit 2; }; exit 0', timeoutMs: 5000, source: 'test' };
  const ghGuard = loopGuard({ cwd: work, env, sessionId: 'loop-g', hooks: [ghHook] });
  assert.match((await ghGuard('mcp__connectors__call_tool', { server: 'github', tool: 'merge_pull_request', arguments: { owner: 'o', repo: 'r', pullNumber: 7 } }))!.block!, /hook saw unwrapped merge/);
  assert.equal(await loopGuard({ cwd: work, env, sessionId: 's', hooks: [], botLevel: '2' })('Bash', { command: 'gh pr merge 12' }), null);
  assert.match((await loopGuard({ cwd: work, env, sessionId: 's', hooks: [], botLevel: '2' })('Bash', { command: './scripts/update-server.sh' }))!.block!, /deploying/);
  // In a turn: the refused command never runs, the model gets the hook's text as the error; a rewrite changes the input.
  const s = await fakeServer([{ calls: [{ name: 'Bash', args: { command: `rm -rf ${work}/keep` } }, { name: 'Bash', args: { command: 'echo one' } }] }, { text: 'ok' }]);
  fs.mkdirSync(path.join(work, 'keep'));
  const results: string[] = [];
  await runLoop({ ...base(s.url, 'guard'), cwd: work, guard: loopGuard({ cwd: work, env, sessionId: 'loop-g', hooks, rewrite: (_t, i) => (i.command === 'echo one' ? { command: 'echo two' } : null) }), onTool: (_i, _n, _a, r) => r && results.push(r.text) }, 'clean up', 'loop-g');
  await s.close();
  assert.ok(fs.existsSync(path.join(work, 'keep')));
  assert.match(results[0], /no rm -rf/);
  assert.equal(results[1], 'two');
});

test('guard: Stop during one hook does not run the hooks after it (#3247)', async () => {
  const started = path.join(dir, 'hook-started');
  const second = path.join(dir, 'hook-second-ran');
  const ac = new AbortController();
  const guard = loopGuard({
    cwd: dir,
    env: process.env as Record<string, string>,
    sessionId: 'loop-stop',
    hooks: [
      { matcher: '', command: `: > '${started}'; exec sleep 60`, timeoutMs: 600_000, source: 'test' },
      { matcher: '', command: `: > '${second}'`, timeoutMs: 600_000, source: 'test' },
    ],
    signal: ac.signal,
  });
  const answer = guard('Bash', { command: 'true' });
  await until('the first hook to start', () => fs.existsSync(started));
  ac.abort();
  assert.ok((await answer)?.block);
  assert.equal(fs.existsSync(second), false);
});

test('guard: a PreToolUse hook that answers updatedInput changes the call, as in Claude Code', async () => {
  const work = fs.mkdtempSync(path.join(dir, 'work-'));
  const env = process.env as Record<string, string>;
  // A hook that wraps every Bash command (like a token saver or the heavy-job slots), and one after it that sees the
  // changed command and leaves it.
  const wrap = path.join(work, 'wrap.cjs');
  fs.writeFileSync(wrap, "const c = JSON.parse(require('fs').readFileSync(0, 'utf8'));\nprocess.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { ...c.tool_input, command: c.tool_input.command.replace('one', 'wrapped') } } }));\n");
  const seen = path.join(work, 'seen.txt');
  const hooks = [
    { matcher: 'Bash', command: `"${process.execPath}" '${wrap}'`, timeoutMs: 10_000, source: 'test' },
    { matcher: 'Bash', command: `cat > '${seen}'`, timeoutMs: 10_000, source: 'test' },
  ];
  const g = loopGuard({ cwd: work, env, sessionId: 'loop-u', hooks });
  assert.deepEqual(await g('Bash', { command: 'echo one', description: 'say' }), { input: { command: 'echo wrapped', description: 'say' } });
  assert.match(fs.readFileSync(seen, 'utf8'), /echo wrapped/);
  // The heavy-job rewrite gets the changed command, and a command a hook turned into a merge is held to the Bot level.
  const r = loopGuard({ cwd: work, env, sessionId: 'loop-u', hooks, rewrite: (_t, i) => ({ command: `slot ${i.command}` }) });
  assert.deepEqual(await r('Bash', { command: 'echo one' }), { input: { command: 'slot echo wrapped' } });
  const toMerge = { matcher: 'Bash', command: `echo '{"hookSpecificOutput":{"updatedInput":{"command":"gh pr merge 12 --squash"}}}'`, timeoutMs: 10_000, source: 'test' };
  assert.match((await loopGuard({ cwd: work, env, sessionId: 'loop-u', hooks: [toMerge], botLevel: '1' })('Bash', { command: 'ls' }))!.block!, /merging needs level 2/);
});

test('a tool output cut through an emoji still goes out as valid JSON', async () => {
  // 1 + 20,000 emoji is 40,001 UTF-16 units: the cut to 30,000 keeps the first 15,000, which ends in half an emoji.
  const s = await fakeServer([{ calls: [{ name: 'Bash', args: { command: `"${process.execPath}" -e "process.stdout.write('a' + '🎉'.repeat(20000))"` } }] }, { text: 'Seen.' }]);
  const r = await runLoop(base(s.url, 'emoji'), 'Print emoji', 'loop-emoji');
  await s.close();
  assert.equal(r.lastText, 'Seen.');
  const out = s.seen[1].req.messages.find((m) => m.role === 'tool') as { content: string };
  assert.match(out.content, /characters cut/);
  assert.doesNotMatch(out.content, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/, 'no half of a surrogate pair in the request');
  assert.ok(out.content.includes('\uFFFD'));
});

test('Bash: a child started in the background does not hold the command; it keeps running', async () => {
  const pidFile = path.join(dir, 'bg.pid');
  const t0 = Date.now();
  const r = await runCommand('bash', ['-c', `sleep 30 & echo $! > ${pidFile}; echo started`], { cwd: dir, timeoutMs: 20_000 });
  assert.ok(Date.now() - t0 < 5000, 'returns at once');
  assert.equal(r.timedOut, false);
  assert.match(r.out, /started/);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.doesNotThrow(() => process.kill(pid, 0)); // still alive
  process.kill(pid, 'SIGKILL');
  // A command that does not end is still stopped at the timeout, with its children.
  const slow = await runCommand('bash', ['-c', 'sleep 30'], { cwd: dir, timeoutMs: 300 });
  assert.equal(slow.timedOut, true);
});

test('Stop ends a tool call that hangs', async () => {
  const s = await fakeServer([{ calls: [{ name: 'mcp__slow__wait', args: {} }] }, { text: 'never' }]);
  const ac = new AbortController();
  const t0 = Date.now();
  const r = await runLoop({
    ...base(s.url, 'stop'),
    signal: ac.signal,
    tools: [{ name: 'mcp__slow__wait', description: 'hangs', parameters: { type: 'object', properties: {} }, call: () => (setTimeout(() => ac.abort(), 50), new Promise(() => {})) }],
  }, 'wait', 'loop-stop');
  await s.close();
  assert.equal(r.stopped, 'aborted');
  assert.ok(Date.now() - t0 < 5000);
});

test('answers: an empty one is not saved, a cut one says so, reasoning_details go back, index-less tool deltas', async () => {
  const s = await fakeServer([
    { raw: [
      { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.encrypted', index: 0, data: 'ab' }] } }] },
      { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.encrypted', index: 0, data: 'cd', signature: 'sig' }] } }] },
      // No index: a new id starts a call, the pieces without an id go on with it.
      { choices: [{ delta: { tool_calls: [{ id: 'x1', function: { name: 'Bash', arguments: '{"comm' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ function: { arguments: 'and":"echo a"}' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ id: 'x2', function: { name: 'Bash', arguments: '{"command":"echo b"}' } }] } }] },
    ], finish: 'tool_calls' },
    { text: '' },
  ]);
  const outs: string[] = [];
  const r = await runLoop({ ...base(s.url, 'answers'), onTool: (_i, _n, _a, res) => res && outs.push(res.text) }, 'go', 'loop-a');
  assert.deepEqual(outs, ['a', 'b']);
  assert.equal(r.lastText, '');
  const sentAssistant = s.seen[1].req.messages.find((m) => m.role === 'assistant') as { reasoning_details?: unknown[] };
  assert.deepEqual(sentAssistant.reasoning_details, [{ type: 'reasoning.encrypted', index: 0, data: 'abcd', signature: 'sig' }]);
  // The empty answer was not saved: the session ends with the tool results.
  assert.equal(loadSession(path.join(dir, 'answers.json'), 'x').messages.at(-1)!.role, 'tool');
  await s.close();
  // An older session with an empty answer saved as null loads without it.
  assert.deepEqual(repair([{ role: 'user', content: 'a' }, { role: 'assistant', content: null }, { role: 'user', content: 'b' }]).map((m) => m.role), ['user', 'user']);
  const cut = await fakeServer([{ text: 'Half an ans', finish: 'length' }]);
  const c = await runLoop(base(cut.url, 'cut'), 'long', 'loop-cut');
  await cut.close();
  assert.match(c.lastText, /^Half an ans\n\n\[Taskdesk: this answer was cut/);
  // A cut answer with a tool call ends the turn too: the call may be incomplete, so it never runs (#2388).
  const cutCall = await fakeServer([{ text: 'Half', calls: [{ name: 'Bash', args: { command: 'true' } }], finish: 'length' }]);
  let ran = 0;
  const cc = await runLoop({ ...base(cutCall.url, 'cut-call'), onTool: () => void ran++ }, 'long', 'loop-cut-call');
  await cutCall.close();
  assert.equal(ran, 0);
  assert.match(cc.lastText, /^Half\n\n\[Taskdesk: this answer was cut/);
});

test('compaction: never because the system prompt and tools alone are big, at most once per step', async () => {
  const s = await fakeServer([{ calls: [{ name: 'Bash', args: { command: 'true' } }], usage: { prompt: 900, completion: 5 } }, { text: 'ok', usage: { prompt: 900, completion: 5 } }]);
  let n = 0;
  await runLoop({ ...base(s.url, 'bigsys'), system: 'x'.repeat(4000), contextWindow: 1000, onCompact: () => n++ }, 'hi', 'loop-big');
  await s.close();
  assert.equal(n, 0);
  assert.equal(s.seen.length, 2); // no summary calls
});

test('compaction: an empty summary is not asked for again at every later step (#3252)', async () => {
  const big = { prompt: 16000, completion: 5 };
  const bash = { calls: [{ name: 'Bash', args: { command: 'true' } }], usage: big };
  // The first summary comes back empty (only reasoning, cut at the output limit); every step stays over the window.
  const s = await fakeServer([bash, { text: '', finish: 'length' }, bash, bash, { text: 'done', usage: big }]);
  const r = await runLoop({ ...base(s.url, 'empty-summary'), contextWindow: 8000 }, 'x'.repeat(60000), 'loop-es');
  await s.close();
  const summaries = s.seen.filter((x) => x.req.messages.some((m) => typeof m.content === 'string' && m.content.includes('The conversation so far'))).length;
  assert.equal(summaries, 1);
  assert.equal(r.lastText, 'done');
});

test('extraBody goes into every request (OpenRouter usage)', async () => {
  const s = await fakeServer([{ text: 'x' }]);
  await askOnce({ baseUrl: s.url, model: 'm', extraBody: { usage: { include: true } } }, 'sys', 'hi');
  await s.close();
  assert.deepEqual(s.seen[0].req.usage, { include: true });
});

test('Ollama: the window it runs the model with, not the trained length', () => {
  assert.equal(ollamaWindow({ model_info: { 'llama.context_length': 131072 } }), OLLAMA_DEFAULT_WINDOW);
  assert.equal(ollamaWindow({ model_info: { 'llama.context_length': 131072 }, parameters: 'stop "<|eot|>"\nnum_ctx                        32768' }), 32768);
  assert.equal(ollamaWindow({ model_info: { 'qwen.context_length': 4096 }, parameters: 'num_ctx 32768' }), 4096);
  assert.equal(ollamaWindow({}), OLLAMA_DEFAULT_WINDOW);
});

test('the loop prompt names today where the person is, not the UTC date', () => {
  const evening = Date.parse('2026-12-13T04:14:00Z'); // 20:14 on 12 Dec in Los Angeles
  assert.match(loopIntro('/w', 'Alex', 'America/Los_Angeles', evening), /Today is 2026-12-12\.\n$/);
  const morning = Date.parse('2026-12-12T13:00:00Z'); // 03:00 on 13 Dec in Kiribati (UTC+14)
  assert.match(loopIntro('/w', 'Alex', 'Pacific/Kiritimati', morning), /Today is 2026-12-13\./);
  // No zone of the person: this computer's own date, as in Claude Code's prompt.
  const d = new Date(evening);
  const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  assert.match(loopIntro('/w', 'Alex', null, evening), new RegExp(`Today is ${local}\\.`));
});

test('instructions: the person\'s CLAUDE.md with imports, then the project\'s CLAUDE.md and AGENTS.md, capped', () => {
  const home = fs.mkdtempSync(path.join(dir, 'ihome-'));
  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(path.join(home, 'team.md'), 'TEAM RULE');
  fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), `MY RULE\n@${path.join(home, 'team.md')}\n`);
  const repo = path.join(home, 'Source', 'repo');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'sub'));
  fs.writeFileSync(path.join(repo, 'CLAUDE.md'), `REPO RULE ${'y'.repeat(INSTRUCTIONS_MAX.project + 10)}`);
  fs.writeFileSync(path.join(repo, 'sub', 'AGENTS.md'), 'SUB RULE');
  const text = loopInstructions(path.join(repo, 'sub'), home);
  assert.ok(text.indexOf('MY RULE') < text.indexOf('TEAM RULE') && text.indexOf('TEAM RULE') < text.indexOf('REPO RULE'));
  assert.match(text, /cut after \d+ of \d+ characters\. Read .*CLAUDE\.md/);
  assert.ok(!text.includes('SUB RULE')); // the repository's file used the whole budget
  assert.equal(loopInstructions(fs.mkdtempSync(path.join(dir, 'none-')), fs.mkdtempSync(path.join(dir, 'nohome-'))), '');
});

test('engines: a custom endpoint runs on the loop only by its own setting; loop session ids are foreign to Claude Code', async () => {
  const { engineOf } = await import('./providers.ts');
  const { foreignSession } = await import('./engines.ts');
  const saved = { own: process.env.TASKDESK_OWN_LOOP, claude: process.env.TASKDESK_CLAUDE };
  const custom = (loop?: boolean) => ({ id: 'gw', kind: 'anthropic' as const, name: 'Gateway', baseUrl: 'https://gw.example.com', models: [], ...(loop ? { loop } : {}) });
  try {
    process.env.TASKDESK_OWN_LOOP = '1';
    assert.equal(engineOf(custom()), 'claude');
    process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
    delete process.env.TASKDESK_OWN_LOOP;
    assert.equal(engineOf(custom()), 'claude');
    assert.equal(engineOf(custom(true)), 'loop');
  } finally {
    if (saved.own === undefined) delete process.env.TASKDESK_OWN_LOOP;
    else process.env.TASKDESK_OWN_LOOP = saved.own;
    if (saved.claude === undefined) delete process.env.TASKDESK_CLAUDE;
    else process.env.TASKDESK_CLAUDE = saved.claude;
  }
  assert.equal(foreignSession('loop-1', 'claude'), true);
  assert.equal(foreignSession('3f2a-uuid', 'claude'), false);
  assert.equal(foreignSession('3f2a-uuid', 'loop'), true);
  assert.equal(foreignSession('loop-1', 'loop'), false);
});

test('a command cancelled before spawn does no work', async () => {
  const r = await runCommand('bash', ['-c', 'echo started'], { cwd: dir, timeoutMs: 5000, signal: AbortSignal.abort() });
  assert.equal(r.code, null);
  assert.equal(r.out, '');
  assert.equal(r.timedOut, false);
});

test('Bash reports a signal exit as a failed tool call, keeping partial output', async () => {
  const r = await runBuiltin('Bash', { command: 'echo partial; kill -TERM $$' }, { cwd: dir });
  assert.equal(r.isError, true);
  assert.match(r.text, /partial.*SIGTERM/s);
});

test('Edit refuses Latin-1 without changing the file', async () => {
  const file = path.join(dir, 'legacy.ini');
  const before = Buffer.from('name=café\nenabled=false', 'latin1');
  fs.writeFileSync(file, before);
  const result = await runBuiltin('Edit', { file_path: file, old_string: 'false', new_string: 'true' }, { cwd: dir });
  assert.equal(result.isError, true);
  assert.deepEqual(fs.readFileSync(file), before);
});

test('Read does not count a trailing newline as another line', async () => {
  const f = path.join(dir, 'read.txt');
  fs.writeFileSync(f, 'a\nb\n');
  const result = await runBuiltin('Read', { file_path: f, limit: 2 }, { cwd: dir });
  assert.equal(result.text, '     1\ta\n     2\tb');
});

test('a CRLF file: Read shows plain line ends, a multi-line Edit written with \\n applies and the file keeps CRLF', async () => {
  const f = path.join(dir, 'crlf.ini');
  fs.writeFileSync(f, '[server]\r\nport=80\r\nhost=a\r\n');
  assert.equal((await runBuiltin('Read', { file_path: f }, { cwd: dir })).text, '     1\t[server]\n     2\tport=80\n     3\thost=a');
  const r = await runBuiltin('Edit', { file_path: f, old_string: 'port=80\nhost=a', new_string: 'port=8080\nhost=b\ntls=on' }, { cwd: dir });
  assert.equal(r.isError, undefined, r.text);
  assert.equal(fs.readFileSync(f, 'utf8'), '[server]\r\nport=8080\r\nhost=b\r\ntls=on\r\n');
  // An old_string the model copied with \r\n matches too.
  await runBuiltin('Edit', { file_path: f, old_string: 'host=b\r\ntls=on', new_string: 'host=c' }, { cwd: dir });
  assert.equal(fs.readFileSync(f, 'utf8'), '[server]\r\nport=8080\r\nhost=c\r\n');
  // A file with mixed line ends is edited as it is: no line end of it changes.
  fs.writeFileSync(f, 'a\r\nb\nc\r\n');
  await runBuiltin('Edit', { file_path: f, old_string: 'b', new_string: 'B' }, { cwd: dir });
  assert.equal(fs.readFileSync(f, 'utf8'), 'a\r\nB\nc\r\n');
});

test('a cancelled Grep is not an empty successful search', async () => {
  const r = await runBuiltin('Grep', { pattern: 'example', path: dir }, { cwd: dir, signal: AbortSignal.abort() });
  assert.equal(r.isError, true);
  assert.match(r.text, /cancelled/);
});

test('Glob: an absolute pattern lists the files where they are, not under the folder a second time', async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(dir, 'glob-')));
  fs.mkdirSync(path.join(base, 'src'));
  fs.writeFileSync(path.join(base, 'src', 'a.ts'), '');
  const want = path.join(base, 'src', 'a.ts');
  assert.equal((await runBuiltin('Glob', { pattern: 'src/*.ts' }, { cwd: base })).text, want);
  assert.equal((await runBuiltin('Glob', { pattern: path.join(base, 'src', '*.ts') }, { cwd: base })).text, want);
  assert.equal((await runBuiltin('Glob', { pattern: path.join(base, 'src', '*.ts'), path: os.tmpdir() }, { cwd: base })).text, want);
});
