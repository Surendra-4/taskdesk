// Pairing the phone app from the web UI (GET /api/mobile/pair, routes/mobile.ts): only through the server's Taskdesk
// network (the phone invite link, TAS-298). A computer without a server answers "The phone app needs a Taskdesk
// server."; no person (or an agent) gets nothing; no token is ever logged; the phone listener does not offer the route.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-pair-'));
process.env.TASKDESK_DATA = data;
delete process.env.TASKDESK_MOBILE;
const { pairReply, mobileToken, mobileTokenFor, mobileHandler, PHONE_NEEDS_SERVER } = await import('./mobile.ts');
const { isServer } = await import('./mode.ts');
const { LOCAL_CTX } = await import('./ctx.ts');
const { reloadPeople } = await import('./people.ts');
const { Router } = await import('./routes/router.ts');
const pairRoute = await import('./routes/mobile.ts');
after(() => fs.rmSync(data, { recursive: true, force: true }));

const person = (id: string) => ({
  id, name: id.toUpperCase(), linuxUser: `td-${id}`, admin: false,
  git: { name: id, email: `${id}@example.com` }, gateway: { port: 7400 }, accountOrder: [], allowAgentWake: 'no',
});
function setPeople(on: boolean) {
  const file = path.join(data, 'people.json');
  if (on) fs.writeFileSync(file, JSON.stringify({ people: [person('ann'), person('bob')] }));
  else fs.rmSync(file, { force: true });
  reloadPeople();
}
const ctxOf = (id: string) => ({ person: id, actor: { kind: 'person' as const, person: id } });

/** Runs fn and returns everything it wrote to the console. */
async function captured(fn: () => unknown): Promise<string> {
  let out = '';
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig) as (keyof typeof orig)[]) console[k] = (...a: unknown[]) => void (out += a.map(String).join(' ') + '\n');
  try {
    await fn();
  } finally {
    Object.assign(console, orig);
  }
  return out;
}

/** The route through the router, as the web UI's API calls it. */
async function viaRoute(ctx: Parameters<typeof pairReply>[0], method = 'GET', p = '/api/mobile/pair') {
  const router = new Router();
  pairRoute.register(router);
  const s = http.createServer((req, res) => void router.handle(ctx, req, res, new URL(req.url ?? '/', 'http://localhost')));
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  try {
    const r = await fetch(`http://127.0.0.1:${(s.address() as net.AddressInfo).port}${p}`, { method });
    return { status: r.status, cache: r.headers.get('cache-control'), body: (await r.json()) as Record<string, unknown> };
  } finally {
    s.close();
  }
}

describe('pairing', () => {
  const SERVER_MESH = { server: true, mesh: true };
  test('pairReply: a server of the Taskdesk network pairs with the phone invite link; no token in the answer', () => {
    setPeople(false);
    assert.deepEqual(pairReply(LOCAL_CTX, SERVER_MESH), { status: 200, body: { mesh: true } });
    setPeople(true);
    try {
      assert.deepEqual(pairReply(ctxOf('ann'), SERVER_MESH), { status: 200, body: { mesh: true } });
    } finally {
      setPeople(false);
    }
  });

  test('pairReply: a computer without a server has no phone app; a server without the network has no way in yet', () => {
    setPeople(false);
    assert.deepEqual(pairReply(LOCAL_CTX, { server: false, mesh: false }), { status: 409, body: { error: PHONE_NEEDS_SERVER } });
    assert.deepEqual(pairReply(LOCAL_CTX, { server: false, mesh: true }), { status: 409, body: { error: 'The phone app needs a Taskdesk server.' } });
    const r = pairReply(LOCAL_CTX, { server: true, mesh: false });
    assert.equal(r.status, 409);
    assert.match(String(r.body.error), /no Taskdesk network/);
  });

  test('pairReply: refusals come first (no person, an agent, an unknown person, a mismatched actor, the listener off)', () => {
    setPeople(true);
    try {
      for (const ctx of [
        LOCAL_CTX,
        { person: null, actor: { kind: 'system' as const } },
        { person: 'ann', actor: { kind: 'agent' as const, taskId: 't1', person: 'ann' } },
        ctxOf('eve'),
        { person: 'ann', actor: { kind: 'person' as const, person: 'bob' } },
      ]) {
        for (const opts of [SERVER_MESH, { server: false, mesh: false }]) assert.deepEqual(pairReply(ctx, opts), { status: 403, body: { error: 'Forbidden' } }, JSON.stringify(ctx));
      }
      assert.ok(!fs.existsSync(path.join(data, 'mobile-tokens', 'eve')));
    } finally {
      setPeople(false);
    }
    process.env.TASKDESK_MOBILE = '0';
    try {
      assert.equal(pairReply(LOCAL_CTX, SERVER_MESH).status, 409);
    } finally {
      delete process.env.TASKDESK_MOBILE;
    }
  });

  test('the route: not cached; refused without a person; no token in the answer or the log', async () => {
    setPeople(true);
    try {
      let ann: Awaited<ReturnType<typeof viaRoute>> | undefined;
      let nobody: Awaited<ReturnType<typeof viaRoute>> | undefined;
      const log = await captured(async () => {
        ann = await viaRoute(ctxOf('ann'));
        nobody = await viaRoute(LOCAL_CTX);
        await viaRoute(ctxOf('bob'));
      });
      assert.equal(ann?.status, 409); // no Taskdesk network in this test
      assert.equal(ann?.cache, 'no-store');
      if (!isServer()) assert.deepEqual(ann?.body, { error: PHONE_NEEDS_SERVER });
      assert.equal(nobody?.status, 403);
      assert.deepEqual(nobody?.body, { error: 'Forbidden' });
      for (const t of [mobileTokenFor('ann'), mobileTokenFor('bob'), mobileToken()]) {
        assert.ok(!log.includes(t), 'a token in the log');
        assert.ok(!JSON.stringify(ann?.body).includes(t), 'a token in the answer');
      }
      // Only GET on exactly /api/mobile/pair.
      assert.equal((await viaRoute(ctxOf('ann'), 'POST')).status, 404);
      assert.equal((await viaRoute(ctxOf('ann'), 'GET', '/api/mobile/pair/x')).status, 404);
    } finally {
      setPeople(false);
    }
  });

  test('the route with the Taskdesk network: mesh on a server, the server sentence on a computer', async () => {
    process.env.TASKDESK_MESH_CONTROL = 'https://mesh.example.com';
    process.env.TASKDESK_MESH_NAME = 'taskdesk.mesh.internal';
    setPeople(true);
    try {
      const ann = await viaRoute(ctxOf('ann'));
      if (isServer()) assert.deepEqual([ann.status, ann.body], [200, { mesh: true }]);
      else assert.deepEqual([ann.status, ann.body], [409, { error: PHONE_NEEDS_SERVER }]);
      assert.equal((await viaRoute(LOCAL_CTX)).status, 403);
    } finally {
      delete process.env.TASKDESK_MESH_CONTROL;
      delete process.env.TASKDESK_MESH_NAME;
      setPeople(false);
    }
  });

  test('the phone listener does not offer it (phones add phones through the Taskdesk network)', async () => {
    setPeople(true);
    const router = new Router();
    pairRoute.register(router);
    let called = 0;
    const s = http.createServer(
      mobileHandler(
        (ctx, req, res, url) => {
          called++;
          void Promise.resolve(router.handle(ctx, req, res, url)).then(() => {
            if (!res.headersSent) res.writeHead(404).end('{}');
          });
        },
        (_req, res) => res.end(),
      ),
    );
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(s.address() as net.AddressInfo).port}`;
    try {
      // Even with the phone's own valid bearer token: refused before the API, and no token in the answer.
      const r = await fetch(`${base}/api/mobile/pair`, { headers: { authorization: `Bearer ${mobileTokenFor('bob')}` } });
      assert.equal(r.status, 404);
      assert.ok(!(await r.text()).includes(mobileTokenFor('bob')));
      assert.equal((await fetch(`${base}/api/mobile/pair`, { method: 'POST', headers: { authorization: `Bearer ${mobileTokenFor('bob')}` } })).status, 404);
      assert.equal((await fetch(`${base}/api/mobile/token`, { method: 'POST', headers: { authorization: `Bearer ${mobileTokenFor('bob')}` } })).status, 404);
      assert.equal(called, 0);
    } finally {
      s.close();
      setPeople(false);
    }
  });

  test('an agent never gets an answer, also in single-user mode', () => {
    setPeople(false);
    for (const opts of [SERVER_MESH, { server: false, mesh: false }]) {
      assert.deepEqual(pairReply({ person: null, actor: { kind: 'system' }, via: 't1' }, opts), { status: 403, body: { error: 'Forbidden' } });
    }
  });
});

// TAS-291: a phone that joined the Taskdesk network with a computer's join code (a new server's setup code) asks for its
// own phone-listener token on the web port, POST /api/mobile/token.
describe('POST /api/mobile/token (a phone that joined with a computer code)', async () => {
  const { phoneTokenReply } = await import('./mobile.ts');
  test('single-user: the shared token and the phone listener on the network; an agent or a task call gets nothing', () => {
    setPeople(false);
    const r = phoneTokenReply(LOCAL_CTX, 'taskdesk:5272');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { token: mobileToken(), target: 'taskdesk:5272' });
    assert.equal(phoneTokenReply({ person: null, actor: { kind: 'agent', taskId: 't1' } } as never, 'taskdesk:5272').status, 403);
    assert.equal(phoneTokenReply({ ...LOCAL_CTX, via: 't1' }, 'taskdesk:5272').status, 403);
  });
  test('multiplayer: only the person, only their own token', () => {
    setPeople(true);
    try {
      const r = phoneTokenReply(ctxOf('ann'), 'taskdesk:5272');
      assert.equal(r.status, 200);
      assert.equal(r.body.token, mobileTokenFor('ann'));
      assert.notEqual(r.body.token, mobileTokenFor('bob'));
      assert.equal(phoneTokenReply({ person: null, actor: { kind: 'system' } }, 'taskdesk:5272').status, 403);
      assert.equal(phoneTokenReply({ person: 'ann', actor: { kind: 'agent', taskId: 't1' } } as never, 'taskdesk:5272').status, 403);
    } finally {
      setPeople(false);
    }
  });
  test('no Taskdesk network here: refused, no token', () => {
    const r = phoneTokenReply(LOCAL_CTX, null);
    assert.equal(r.status, 409);
    assert.match(String(r.body.error), /no Taskdesk network/);
    assert.equal(r.body.token, undefined);
  });
  test('the route: POST only, no-store, never on the phone listener', async () => {
    setPeople(false);
    const r = await viaRoute(LOCAL_CTX, 'POST', '/api/mobile/token');
    assert.equal(r.status, 409); // this test has no Taskdesk network
    assert.equal(r.cache, 'no-store');
    const { allowed } = await import('./mobile.ts');
    assert.equal(allowed('POST', ['api', 'mobile', 'token']), false);
  });
});

describe('the phone listener allows the setup (TAS-291)', async () => {
  const { allowed } = await import('./mobile.ts');
  test('tour, checklist, the GitHub device sign-in and Settings › GitHub; not the terminal or the install', () => {
    for (const [m, p] of [['GET', 'onboarding'], ['POST', 'onboarding'], ['GET', 'setup-items'], ['POST', 'setup-items/agent'], ['POST', 'setup-items/github'], ['POST', 'github/login'], ['GET', 'github/login/ab12cd34'], ['GET', 'github/app'], ['POST', 'github/app'], ['POST', 'github/logout']] as const) {
      assert.equal(allowed(m, ['api', ...p.split('/')]), true, `${m} ${p}`);
    }
    for (const [m, p] of [['GET', 'github/logout'], ['DELETE', 'github/app'], ['POST', 'install'], ['GET', 'install'], ['POST', 'terminals'], ['DELETE', 'setup-items'], ['POST', 'setup/create-server']] as const) {
      assert.equal(allowed(m, ['api', ...p.split('/')]), false, `${m} ${p}`);
    }
  });
});
