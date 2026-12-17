// Two computers of one person: the default one (laptop), where chats run, is away; the other one (desk) is online.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { until } from './testuntil.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-macdefault-'));
const data = path.join(dir, 'data');
const cwd = path.join(dir, 'homes', 'td-ann', 'repo');
fs.mkdirSync(path.join(data, 'events'), { recursive: true });
fs.mkdirSync(cwd, { recursive: true });
Object.assign(process.env, {
  TASKDESK_DATA: data, HOME: dir, TASKDESK_MODE: 'server', TASKDESK_MOBILE: '0', TASKDESK_PEOPLE_HOME: path.join(dir, 'homes'),
  TASKDESK_CRASH_RETRIES: '0', TASKDESK_ACCOUNT_USAGE: 'off', TASKDESK_ACCOUNT_TEST_TOKEN: 'tok-test-123',
  TASKDESK_ACCOUNT_TEST_EMAIL: 'team@example.com', TASKDESK_ACCOUNT_TEST_SHARED: '*',
  TASKDESK_CLAUDE: path.join(dir, 'no-claude'), TASKDESK_MAC_GRACE_MS: '600000', // the chat waits until a test ends the grace
});
fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [{ id: 'ann', name: 'Ann', linuxUser: 'td-ann', admin: true, git: { name: 'ann', email: 'ann@example.com' }, gateway: { port: 7400 }, accountOrder: [], allowAgentWake: 'no' }] }));
const laptop = { id: 'nLap', name: 'anns-laptop', pairedAt: 1 };
const desk = { id: 'nDesk', name: 'anns-desk', pairedAt: 2 };
fs.writeFileSync(path.join(data, 'mac.json'), JSON.stringify({ macs: { ann: laptop }, all: { ann: [laptop, desk] }, primary: { ann: 'nLap' }, pending: {} }));

const mc = await import('./macchannel.ts');
const macplace = await import('./macplace.ts');
const store = await import('./store.ts');
const runner = await import('./runner.ts');
const { getProvider } = await import('./providers.ts');
const { asPerson } = await import('./settings.ts');
const { markSocketConn } = await import('./routes/router.ts');

const ips: Record<string, typeof desk> = { '100.64.0.1': laptop, '100.64.0.2': desk };
mc.setWhois(async (ip) => ({ node: { id: ips[ip].id, name: ips[ip].name }, os: 'macOS', login: 'ann@taskdesk.invalid' }));
const server = http.createServer((_q, r) => r.end());
server.on('connection', markSocketConn);
server.on('upgrade', (req, socket, head) => {
  req.headers['x-forwarded-for'] = String(req.headers['x-test-ip']);
  void mc.handleMacUpgrade(req, socket, head, { person: 'ann', actor: { kind: 'person', person: 'ann' } });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const port = (server.address() as { port: number }).port;

const spawns: string[] = [];
const online = (id: string) => mc.macStatus('ann').macs.some((m) => m.id === id && m.online);
/** Connects one of the two; `claude`: does it say Claude Code is there. */
async function connect(ip: string, claude = true) {
  const { id, name } = ips[ip];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/macchannel`, { headers: { 'x-test-ip': ip } });
  ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', host: name, version: '1', agent: `${id}-1`, caps: ['resume', 'spawn'], home: `/Users/on-${name}`, platform: 'mac', agents: { claude: { cli: claude, signedIn: claude } } })));
  ws.on('message', (d) => { if (JSON.parse(String(d)).t === 'spawn') spawns.push(id); });
  await until(`${name} on`, () => online(id));
  return async () => { ws.close(); await until(`${name} off`, () => !online(id)); };
}
const live: (() => Promise<void>)[] = [];
const on = async (ip: string, claude?: boolean) => live.push(await connect(ip, claude));
beforeEach(async () => {
  for (const off of live.splice(0)) await off();
  for (const t of store.listTasks()) store.updateTask(t.id, { status: 'archived', macWait: null });
  spawns.length = 0;
});
after(async () => { for (const off of live.splice(0)) await off(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const say = (id: string, text: string) => asPerson('ann', () => runner.send(id, text, 'continue', 'person', undefined, { person: 'ann' }));
const texts = (id: string) => store.getEvents(id).map((e) => ('text' in e ? String(e.text) : ''));
const look = (id: string) => { const t = store.getTask(id)!; return { status: t.status, pending: t.pending, place: t.place, waits: !!t.macWait }; };
const WAITS = { status: 'working', pending: null, place: 'my-mac', waits: true };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function chat(extra = {}) {
  const t = store.createTask({ prompt: 'work', cwd, model: 'claude-sonnet-4-5', place: 'my-mac', owner: 'ann', createdBy: { kind: 'person', person: 'ann' }, ...extra } as Parameters<typeof store.createTask>[0]);
  await say(t.id, 'work');
  await until('the turn ended', () => !store.getTask(t.id)!.busy, 10_000);
  return t.id;
}

test('the other computer is online (even without Claude Code): the chat waits for the default one', async () => {
  await on('100.64.0.2', false);
  assert.equal(macplace.macAgentProblem(getProvider('claude'), 'ann'), null);
  const id = await chat();
  assert.deepEqual(look(id), WAITS, texts(id).join('\n'));
});

test('the other one connects: the chat is left alone; the default one connects: it goes on there', async () => {
  const id = await chat();
  const n = store.getEvents(id).length;
  await on('100.64.0.2');
  await pause(4000); // onMacReady wakes after 3 s
  assert.equal(store.getEvents(id).length, n, texts(id).slice(n).join('\n'));
  assert.deepEqual(look(id), WAITS);
  await on('100.64.0.1');
  await until('it goes on at the laptop', () => spawns.length > 0, 10_000);
  assert.deepEqual([...new Set(spawns)], ['nLap']);
});
