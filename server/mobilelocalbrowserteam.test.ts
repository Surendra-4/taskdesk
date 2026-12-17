import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// A shared server: the phone opens a task's files only as a person who may read that task (the web's rule,
// `can(ctx, task, 'read')` in index.ts), with its bearer token (the app's own requests).
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mpvt-data-'));
const homes = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'td-mpvt-homes-')));
process.env.TASKDESK_DATA = data;
process.env.TASKDESK_PEOPLE_HOME = homes;
for (const u of ['td-ann', 'td-bob']) fs.mkdirSync(path.join(homes, u));
// Cleo's home belongs to another Linux user than the service, as on a real shared server (root's /usr stands in for it).
fs.symlinkSync('/usr', path.join(homes, 'td-cleo'));
const person = (id: string) => ({ id, name: id, linuxUser: `td-${id}`, admin: false, git: { name: id, email: `${id}@example.com` }, gateway: { port: 7400 }, accountOrder: [], allowAgentWake: 'no' });
fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [person('ann'), person('bob'), person('cleo')] }));
const work = path.join(homes, 'td-ann', 'work');
fs.mkdirSync(work);
fs.writeFileSync(path.join(work, 'page.html'), '<html><body>hi</body></html>');
fs.writeFileSync(path.join(work, 'server.ts'), 'const internal = 1;');
fs.mkdirSync(path.join(work, 'site'));
fs.writeFileSync(path.join(work, 'site', 'index.html'), '<html><body>site</body></html>');
fs.writeFileSync(path.join(work, 'site', 'notes.txt'), 'private notes');

const { reloadPeople } = await import('./people.ts');
const orig = console.error;
console.error = () => {};
reloadPeople();
console.error = orig;
const { createTask } = await import('./store.ts');
const { localBrowserUrlFor, resolveLocalBrowser } = await import('./localbrowser.ts');
const { setMacPlaces } = await import('./places.ts');
const { fileLocalBrowserUrl } = await import('./tools.ts');
const { mobileHandler, mobileTokenFor } = await import('./mobile.ts');
after(() => {
  // The data folder stays (the store may still write into it at exit), as in the other store tests.
  fs.rmSync(homes, { recursive: true, force: true });
});

test("shared server: the person's own task and a teammate's task open; another person's WhatsApp chat and a wrong token do not", async () => {
  const task = createTask({ prompt: 'p', cwd: work, model: 'sonnet', owner: 'ann' });
  const chat = createTask({ prompt: 'chat', cwd: work, model: 'sonnet', owner: 'ann', channel: 'whatsapp' });
  const url = localBrowserUrlFor(task, 'page.html');
  const chatUrl = localBrowserUrlFor(chat, 'page.html');
  const server = http.createServer(mobileHandler(async () => {}, () => {}));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const get = (u: string, token?: string) => fetch(base + u, token ? { headers: { authorization: `Bearer ${token}` } } : {}).then((r) => r.status);
  try {
    assert.equal(await get(url, mobileTokenFor('ann')), 200);
    assert.equal(await get(chatUrl, mobileTokenFor('ann')), 200);
    // A teammate reads the task (like on the web), never the other person's WhatsApp chat.
    assert.equal(await get(url, mobileTokenFor('bob')), 200);
    assert.equal(await get(chatUrl, mobileTokenFor('bob')), 404);
    // A wrong bearer token is refused, also with the preview's own token in the address.
    assert.equal(await get(url, 'nope'), 404);
  } finally {
    server.close();
  }
});

test('shared server, no bearer token: the page token alone (no login is read from the network)', async () => {
  const { localBrowserCtx } = await import('./mobile.ts');
  const req = (ip: string, auth?: string) => ({ headers: auth ? { authorization: auth } : {}, socket: { remoteAddress: ip } }) as unknown as http.IncomingMessage;
  assert.equal(await localBrowserCtx(req('127.0.0.1')), 'token');
  assert.deepEqual(await localBrowserCtx(req('127.0.0.1', `Bearer ${mobileTokenFor('bob')}`)), { person: 'bob', actor: { kind: 'person', person: 'bob' } });
  assert.equal(await localBrowserCtx(req('127.0.0.1', 'Bearer nope')), null);
});

test("a teammate sees only the files the agent opened, never the rest of the owner's folder (Files is owner-only)", async () => {
  const task = createTask({ prompt: 'p', cwd: work, model: 'sonnet', owner: 'ann' });
  const url = localBrowserUrlFor(task, 'page.html');
  const dir = localBrowserUrlFor(task, 'site');
  const server = http.createServer(mobileHandler(async () => {}, () => {}));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const get = (u: string, token: string) => fetch(base + u, { headers: { authorization: `Bearer ${token}` }, redirect: 'manual' }).then(async (r) => ({ status: r.status, body: await r.text() }));
  const folder = url.replace(/page\.html$/, '');
  try {
    // The owner: the whole folder, as before.
    assert.equal((await get(folder + 'server.ts', mobileTokenFor('ann'))).status, 200);
    assert.match((await get(folder, mobileTokenFor('ann'))).body, /server\.ts/);
    assert.equal((await get(dir + 'notes.txt', mobileTokenFor('ann'))).status, 200);
    // A teammate: the opened page and the opened folder's index, nothing else, no listing.
    assert.equal((await get(url, mobileTokenFor('bob'))).status, 200);
    assert.match((await get(dir, mobileTokenFor('bob'))).body, /site/);
    assert.equal((await get(folder + 'server.ts', mobileTokenFor('bob'))).status, 404);
    assert.equal((await get(folder, mobileTokenFor('bob'))).status, 404);
    assert.equal((await get(dir + 'notes.txt', mobileTokenFor('bob'))).status, 404);
  } finally {
    server.close();
  }
});

test("shared server: a file from the owner's computer opens; a hidden one and another chat's copy do not", { skip: process.getuid?.() === 0 && "/usr is root's own" }, async () => {
  const copy = (taskId: string, f: string) => path.join(data, 'uploads', 'places', taskId, `x-${path.basename(f)}`);
  setMacPlaces({
    id: 'my-mac',
    place: () => ({ id: 'my-mac', name: 'MacBook', mac: true }),
    // As fetchMacFiles does: the service writes the copy.
    fetch: async (_person: string | null, files: string[], taskId: string) =>
      files.map((f) => {
        fs.mkdirSync(path.dirname(copy(taskId, f)), { recursive: true });
        fs.writeFileSync(copy(taskId, f), '<h1>Report</h1>');
        return copy(taskId, f);
      }),
  } as never);
  const chat = () => createTask({ prompt: 'p', cwd: '/site', model: 'sonnet', owner: 'cleo', place: 'my-mac' });
  const task = chat();
  const r = resolveLocalBrowser(await fileLocalBrowserUrl(task.id, '/site/report.html'));
  assert.equal(r.kind, 'file');
  if (r.kind === 'file') fs.closeSync(r.fd);
  await assert.rejects(fileLocalBrowserUrl(task.id, '/.npmrc'), /hidden or secret/);
  assert.throws(() => localBrowserUrlFor(chat(), copy(task.id, 'report.html')), /does not exist/);
});
