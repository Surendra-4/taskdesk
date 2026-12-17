import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { signinHost, signinRedirect, signinResultPage } from './routes/connectors.ts';
import { callbackUrl, finishCallback, loopbackCallback, loopbackRedirect, rememberSignin, takeSignin } from './oauthcallback.ts';

test('only http://localhost callbacks on a free port are opened', () => {
  assert.ok('url' in callbackUrl('http://localhost:54123/callback?code=abc&state=x'));
  assert.ok('url' in callbackUrl(' http://127.0.0.1:33418/oauth/callback?code=1 '));
  for (const bad of [
    'https://localhost:54123/callback',
    'http://example.com:54123/callback',
    'http://10.0.0.5:54123/callback',
    'http://localhost/callback',
    'http://localhost:22/x',
    'http://localhost:5270/api/tasks',
    'http://localhost:5272/x',
    'http://localhost:5710/cb?code=1',
    'http://localhost:9333/cb?code=1',
    'http://localhost:9222/cb?code=1',
    'http://localhost:7400/cb?code=1',
    'http://localhost:50443/cb?code=1',
    'http://user:pw@localhost:54123/callback',
    'file:///etc/passwd',
    'not a url',
  ])
    assert.ok('error' in callbackUrl(bad), bad);
});

test('finishCallback opens the address here and says how it went, without the page', async () => {
  let got = '';
  const srv = http.createServer((req, res) => {
    got = req.url ?? '';
    res.writeHead(req.url?.includes('bad') ? 400 : 200, { 'content-type': 'text/plain' });
    res.end('secret page body');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  try {
    const ok = await finishCallback(`http://localhost:${port}/callback?code=abc`);
    assert.equal(ok.ok, true);
    assert.equal(got, '/callback?code=abc');
    assert.doesNotMatch(ok.message, /secret/);
    const bad = await finishCallback(`http://127.0.0.1:${port}/bad?code=x`);
    assert.equal(bad.ok, false);
    assert.match(bad.message, /400/);
    // Multiplayer: a port owned by another user / root is never fetched and returns the generic "nothing waits" message.
    got = '';
    const foreign = await finishCallback(`http://127.0.0.1:${port}/callback?code=x`, { person: 'bob', multi: true, checkPort: () => 'forbidden' });
    assert.equal(foreign.ok, false);
    assert.match(foreign.message, /Nothing waits/);
    assert.equal(got, '');
  } finally {
    srv.close();
  }
  const gone = await finishCallback(`http://127.0.0.1:${port}/callback?code=x`);
  assert.equal(gone.ok, false);
});

test('gateway sign-in: the redirect and the callback address the kit gets', async () => {
  const { gatewayRedirect, gatewayCallback } = await import('./oauthcallback.ts');
  assert.equal(gatewayRedirect('TD.example.com', 'alice', 'notion'), 'https://td.example.com/oauth/cb/alice/notion');
  for (const [h, p, c] of [
    ['td.example.com/x', 'alice', 'notion'],
    ['td.example.com', '../bob', 'notion'],
    ['td.example.com', 'alice', 'no/tion'],
    ['', 'alice', 'notion'],
  ])
    assert.equal(gatewayRedirect(h, p, c), null, `${h} ${p} ${c}`);
  assert.deepEqual(gatewayCallback('td.example.com', '/oauth/cb/alice/notion', '?code=abc&state=xyz'), {
    person: 'alice',
    connector: 'notion',
    url: 'https://td.example.com/oauth/cb/alice/notion?code=abc&state=xyz',
  });
  assert.ok(gatewayCallback('td.example.com', '/oauth/cb/alice/notion', '?error=access_denied&state=xyz'));
  assert.equal(gatewayCallback('td.example.com', '/oauth/cb/alice/notion', '?code=abc'), null);
  assert.equal(gatewayCallback('td.example.com', '/oauth/cb/alice', '?code=abc&state=x'), null);
  assert.equal(gatewayCallback('td.example.com', '/oauth/cb/alice/notion/extra', '?code=abc&state=x'), null);
  assert.equal(gatewayCallback('td.example.com', '/oauth/cb/%E0%A4%A/notion', '?code=abc&state=x'), null);
});

test('takeSignin: only the answer to a sign-in started for that person and connector, once, within 15 min', () => {
  const t0 = 1_000_000;
  rememberSignin('https://provider.example.com/authorize?client_id=x&state=s1', 'alice', 'notion', t0);
  const cb = 'https://td.example.com/oauth/cb/alice/notion?code=abc&state=s1';
  assert.equal(takeSignin('https://td.example.com/oauth/cb/bob/notion?code=abc&state=s1', 'bob', 'notion', t0), false);
  // A wrong guess used up the state: the person starts again.
  rememberSignin('https://provider.example.com/authorize?state=s2', 'alice', 'notion', t0);
  assert.equal(takeSignin('https://td.example.com/oauth/cb/alice/linear?code=abc&state=s2', 'alice', 'linear', t0), false);
  rememberSignin('https://provider.example.com/authorize?state=s3', 'alice', 'notion', t0);
  assert.equal(takeSignin(cb.replace('s1', 's3'), 'alice', 'notion', t0 + 60_000), true);
  assert.equal(takeSignin(cb.replace('s1', 's3'), 'alice', 'notion', t0 + 60_000), false);
  rememberSignin('https://provider.example.com/authorize?state=s4', 'alice', 'notion', t0);
  assert.equal(takeSignin(cb.replace('s1', 's4'), 'alice', 'notion', t0 + 16 * 60_000), false);
  assert.equal(takeSignin('https://td.example.com/oauth/cb/alice/notion?code=abc', 'alice', 'notion', t0), false);
  rememberSignin('https://provider.example.com/authorize', 'alice', 'notion', t0);
  assert.equal(takeSignin('https://td.example.com/oauth/cb/alice/notion?code=abc&state=', 'alice', 'notion', t0), false);
});

test('signinResultPage: says how a server-browser sign-in went, in the title too, and escapes', () => {
  assert.match(signinResultPage('notion', true), /<title>Signed in to notion<\/title>/);
  const bad = signinResultPage('<x>', false, 'code "expired" & <b>');
  assert.match(bad, /<title>Sign-in to &#60;x&#62; failed<\/title>/);
  assert.match(bad, /code &#34;expired&#34; &#38; &#60;b&#62;/);
  assert.doesNotMatch(bad, /<b>|<x>/);
});

test('a connector sign-in never comes back to the mesh name the system browser cannot resolve', () => {
  const mesh = 'taskdesk.mesh.internal';
  const hosts = ['taskdesk.example.com', mesh];
  // The desktop app on the mesh: the redirect goes to the public name instead.
  assert.equal(signinHost('TASKDESK.mesh.internal', hosts, mesh), 'taskdesk.example.com');
  assert.equal(signinHost(mesh, [mesh, 'td.example.com'], mesh), 'td.example.com');
  // A browser on a public name keeps its own name.
  assert.equal(signinHost('taskdesk.example.com', hosts, mesh), 'taskdesk.example.com');
  // Only the mesh name: no address a browser can open, so no sign-in (instead of a dead link).
  assert.equal(signinHost(mesh, [mesh], mesh), null);
  // No mesh: unchanged.
  assert.equal(signinHost('a.example.com', ['b.example.com', 'a.example.com'], null), 'a.example.com');
  assert.equal(signinHost('other', ['b.example.com'], null), 'b.example.com');
});

test('the desktop app\'s loopback listener: only http://127.0.0.1:<its port>/oauth/cb', () => {
  assert.equal(loopbackRedirect('http://127.0.0.1:43210/oauth/cb'), 'http://127.0.0.1:43210/oauth/cb');
  assert.equal(loopbackRedirect(' http://127.0.0.1:43210/oauth/cb '), 'http://127.0.0.1:43210/oauth/cb');
  for (const bad of [
    'https://127.0.0.1:43210/oauth/cb',
    'http://localhost:43210/oauth/cb',
    'http://[::1]:43210/oauth/cb',
    'http://td.example.com:43210/oauth/cb',
    'http://127.0.0.1:5270/oauth/cb',
    'http://127.0.0.1:5272/oauth/cb',
    'http://127.0.0.1:80/oauth/cb',
    'http://127.0.0.1/oauth/cb',
    'http://127.0.0.1:43210/oauth/cb/alice/notion',
    'http://127.0.0.1:43210/oauth/cb?x=1',
    'http://127.0.0.1:43210/oauth/cb#x',
    'http://u:p@127.0.0.1:43210/oauth/cb',
    'not an address',
    '',
  ])
    assert.equal(loopbackRedirect(bad), null, bad);
  assert.equal(loopbackCallback('http://127.0.0.1:43210/oauth/cb?code=abc&state=s1'), 'http://127.0.0.1:43210/oauth/cb?code=abc&state=s1');
  assert.equal(loopbackCallback('http://127.0.0.1:43210/oauth/cb?error=access_denied&state=s1'), 'http://127.0.0.1:43210/oauth/cb?error=access_denied&state=s1');
  for (const bad of [
    'http://127.0.0.1:43210/oauth/cb?code=abc',
    'http://127.0.0.1:43210/oauth/cb?state=s1',
    'http://127.0.0.1:5270/oauth/cb?code=abc&state=s1',
    'https://td.example.com/oauth/cb?code=abc&state=s1',
    `http://127.0.0.1:43210/oauth/cb?code=${'a'.repeat(9000)}&state=s1`,
  ])
    assert.equal(loopbackCallback(bad), null, bad.slice(0, 80));
});

test('signinRedirect: the desktop app\'s listener only without a public name, and only its own form', () => {
  const req = (host: string) => ({ headers: { host }, socket: {} }) as unknown as http.IncomingMessage;
  const saved = { hosts: process.env.TASKDESK_PUBLIC_HOSTS };
  const loop = 'http://127.0.0.1:43210/oauth/cb';
  try {
    // The public-name side runs in server/kit.test.ts (server mode); here: no public name.
    process.env.TASKDESK_PUBLIC_HOSTS = '';
    assert.deepEqual(signinRedirect(req('taskdesk.mesh.internal'), 'alice', 'notion', loop), { redirect: loop, loopback: true });
    assert.ok('error' in signinRedirect(req('taskdesk.mesh.internal'), 'alice', 'notion', 'http://127.0.0.1:5270/oauth/cb'));
    assert.match((signinRedirect(req('taskdesk.mesh.internal'), 'alice', 'notion', undefined) as { error: string }).error, /desktop app/);
  } finally {
    if (saved.hosts === undefined) delete process.env.TASKDESK_PUBLIC_HOSTS;
    else process.env.TASKDESK_PUBLIC_HOSTS = saved.hosts;
  }
});
