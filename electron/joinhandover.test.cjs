const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./joinhandover.cjs');

const BUNDLE = { v: 1, id: 'b1', from: 'laptop', name: 'Sina', settings: {}, tour: { marks: {} }, onboardedAt: 1, items: {}, task: { title: 'Setup', events: [] }, logins: { claude: null, github: null }, kit: { v: 1, secret: 'KEY-VALUE' }, git: null };

function fakeFetch(routes) {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url, init });
    const r = routes[`${init.method || 'GET'} ${url}`];
    if (!r) throw new Error('unreachable');
    if (r instanceof Error) throw r;
    return { status: r.status, json: async () => r.json };
  };
  f.calls = calls;
  return f;
}

test('movesSetup: only when the app showed its own service, never a mesh server', () => {
  assert.equal(h.movesSetup({ url: 'http://127.0.0.1:5270', mesh: null }), true);
  assert.equal(h.movesSetup({ url: 'http://localhost:5271/', mesh: null }), true);
  assert.equal(h.movesSetup({ url: 'http://127.0.0.1:41000', mesh: { control: 'x' } }), false);
  assert.equal(h.movesSetup({ url: 'https://taskdesk.example.com', mesh: null }), false);
  assert.equal(h.movesSetup({ url: 'not a url', mesh: null }), false);
  assert.equal(h.localBase('http://127.0.0.1:5271/x'), 'http://127.0.0.1:5271');
  assert.equal(h.localBase('https://taskdesk.example.com'), h.LOCAL_SERVICE);
});

test('moveSetup reads here, posts to the server with its secret, then marks it done here', async () => {
  const f = fakeFetch({
    'GET http://l/api/join-handover/bundle': { status: 200, json: BUNDLE },
    'POST http://s/api/join-handover': { status: 200, json: { task: 't9', moved: ['your name (Sina)'], signIn: [{ id: 'claude', account: null }], failed: [] } },
    'POST http://l/api/join-handover/done': { status: 200, json: { ok: true } },
  });
  const logs = [];
  const r = await h.moveSetup({ local: 'http://l', server: 'http://s', serverHeaders: { 'X-Taskdesk-Net': 'sec' }, localKey: 'k'.repeat(43), serverName: 'box', fetchImpl: f, log: (l) => logs.push(l) });
  assert.equal(r.state, 'moved');
  assert.equal(r.task, 't9');
  assert.deepEqual(r.signIn, [{ id: 'claude', account: null }]);
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[0].init.headers['x-taskdesk'], '1');
  const post = f.calls[1].init;
  assert.equal(post.headers['X-Taskdesk-Net'], 'sec');
  assert.equal(post.headers['x-taskdesk'], '1');
  assert.deepEqual(JSON.parse(post.body).bundle.id, 'b1');
  assert.deepEqual(JSON.parse(f.calls[2].init.body), { server: 'box', task: 't9' });
  // The local service never gets the server's secret, and nothing logged holds a key.
  assert.equal(f.calls[0].init.headers['X-Taskdesk-Net'], undefined);
  assert.equal(f.calls[0].init.headers['x-taskdesk-handover'], 'k'.repeat(43), 'the one-time key goes to this computer only');
  assert.equal(post.headers['x-taskdesk-handover'], undefined);
  assert.ok(!logs.join('\n').includes('KEY-VALUE'));
  assert.ok(!JSON.stringify(r).includes('KEY-VALUE'));
});

test('moveSetup: an older side or no local service is skipped, a server error fails, never throws', async () => {
  const old = await h.moveSetup({ local: 'http://l', server: 'http://s', fetchImpl: fakeFetch({ 'GET http://l/api/join-handover/bundle': { status: 404, json: null } }) });
  assert.equal(old.state, 'skipped');
  const none = await h.moveSetup({ local: 'http://l', server: 'http://s', fetchImpl: fakeFetch({}) });
  assert.equal(none.state, 'skipped');
  const oldServer = await h.moveSetup({
    local: 'http://l',
    server: 'http://s',
    fetchImpl: fakeFetch({ 'GET http://l/api/join-handover/bundle': { status: 200, json: BUNDLE }, 'POST http://s/api/join-handover': { status: 404, json: null } }),
  });
  assert.equal(oldServer.state, 'skipped');
  const bad = await h.moveSetup({
    local: 'http://l',
    server: 'http://s',
    fetchImpl: fakeFetch({ 'GET http://l/api/join-handover/bundle': { status: 200, json: BUNDLE }, 'POST http://s/api/join-handover': { status: 400, json: { error: 'bundle.v must be 1' } } }),
  });
  assert.deepEqual(bad, { state: 'failed', why: 'the server answered 400: bundle.v must be 1' });
  assert.ok(!bad.why.includes('KEY-VALUE'));
  const down = await h.moveSetup({
    local: 'http://l',
    server: 'http://s',
    fetchImpl: fakeFetch({ 'GET http://l/api/join-handover/bundle': { status: 200, json: BUNDLE }, 'POST http://s/api/join-handover': new Error('ECONNREFUSED') }),
  });
  assert.equal(down.state, 'failed');
  const wrongV = await h.moveSetup({ local: 'http://l', server: 'http://s', fetchImpl: fakeFetch({ 'GET http://l/api/join-handover/bundle': { status: 200, json: { v: 2 } } }) });
  assert.equal(wrongV.state, 'failed');
});

test('armHandover: a fresh 0600 key file each time, disarm removes it', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'td-arm-'));
  const k1 = h.armHandover(d);
  const k2 = h.armHandover(d);
  assert.notEqual(k1, k2);
  assert.ok(k2.length >= 43);
  const f = path.join(d, h.KEY_FILE);
  assert.equal(fs.readFileSync(f, 'utf8'), k2);
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  h.disarmHandover(d);
  assert.ok(!fs.existsSync(f));
  fs.rmSync(d, { recursive: true });
});
