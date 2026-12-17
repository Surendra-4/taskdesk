const test = require('node:test');
const assert = require('node:assert/strict');
const c = require('./setupclaim.cjs');
const { cases } = require('./setupclaim.cases.json');

test('the vectors the server sealed open here, with the same write secret', async () => {
  for (const v of cases) {
    const t = c.parseToken(v.claim);
    const keys = await c.deriveKeys(t.key);
    assert.equal(keys.write, v.write);
    assert.deepEqual(await c.open(v.sealed, keys, t.id), v.state);
    // And sealing here with the same nonce gives the same bytes.
    assert.equal(await c.seal(v.state, keys, c.unb64url(v.nonce)), v.sealed);
  }
});

test('open refuses another key, a changed byte and a state of another id', async () => {
  const [a, b] = cases;
  const ka = await c.deriveKeys(c.parseToken(a.claim).key);
  const kb = await c.deriveKeys(c.parseToken(b.claim).key);
  await assert.rejects(c.open(a.sealed, kb, c.parseToken(a.claim).id), /does not open/);
  const raw = c.unb64url(a.sealed);
  raw[20] ^= 1;
  await assert.rejects(c.open(c.b64url(raw), ka, c.parseToken(a.claim).id), /does not open/);
  await assert.rejects(c.open(a.sealed, ka, c.parseToken(b.claim).id), /another setup token/);
  await assert.rejects(c.open('x', ka), /unreadable/);
});

test('tokens: made fresh, found in links and user data, refused when cut', async () => {
  const t = await c.makeToken();
  assert.match(t, /^tdc1_[\w-]{22}_[\w-]{43}$/);
  assert.notEqual(await c.makeToken(), t);
  for (const text of [t, ` ${t}\n`, c.watchUrl(t), c.setupLink(t), `TASKDESK_CLAIM=${t}`, c.userData(t), c.userData(t, 'bash')]) assert.equal(c.parseToken(text).token, t);
  assert.throws(() => c.parseToken(t.slice(0, -1)), /not a setup token/);
  assert.throws(() => c.parseToken('https://taskdesk.dev/setup/'), /not a setup token/);
  assert.equal(c.looksLikeSetup(c.setupLink(t)), true);
  assert.equal(c.looksLikeSetup('taskdesk://join?x'), false);
});

test('user data: cloud-config writes the env file, bash pipes the installer, both name the watch page', async () => {
  const t = await c.makeToken();
  const cloud = c.userData(t);
  assert.match(cloud, /^#cloud-config\n/);
  assert.match(cloud, new RegExp(`      TASKDESK_CLAIM=${t}\n`));
  assert.match(cloud, /https:\/\/taskdesk\.dev\/install\.sh \| bash/);
  const bash = c.userData(t, 'bash');
  assert.match(bash, /^#!\/bin\/bash\n/);
  assert.match(bash, new RegExp(`TASKDESK_CLAIM=${t} bash`));
  assert.ok(cloud.includes(c.watchUrl(t)) && bash.includes(c.watchUrl(t)));
  assert.throws(() => c.userData('nope'));
});

test("user data: the server installs the desktop app's update channel (#1104)", async () => {
  const t = await c.makeToken();
  const cloud = c.userData(t, 'cloud', 'beta');
  assert.match(cloud, new RegExp(`      TASKDESK_CLAIM=${t}\n      TASKDESK_UPDATE_CHANNEL=beta\nruncmd:`));
  assert.match(c.userData(t, 'bash', 'edge'), new RegExp(`TASKDESK_NETWORK=mesh TASKDESK_UPDATE_CHANNEL=edge TASKDESK_CLAIM=${t} bash`));
  assert.match(c.oneLine(t, 'stable'), new RegExp(`sudo TASKDESK_NETWORK=mesh TASKDESK_UPDATE_CHANNEL=stable TASKDESK_CLAIM=${t} bash$`));
  assert.match(c.userData(t, 'cloud', 'trunk'), /TASKDESK_UPDATE_CHANNEL=edge\n/);
  for (const id of ['hetzner', 'hostinger']) assert.match(c.pasteFor(t, id, 'beta'), /TASKDESK_UPDATE_CHANNEL=beta/);
  // No channel or an unknown word (the website's /setup page passes none): nothing, the installer's default.
  for (const ch of [undefined, '', 'nightly; rm -rf /']) {
    assert.ok(!c.userData(t, 'cloud', ch).includes('TASKDESK_UPDATE_CHANNEL'));
    assert.ok(!c.userData(t, 'bash', ch).includes('TASKDESK_UPDATE_CHANNEL'));
    assert.ok(!c.oneLine(t, ch).includes('TASKDESK_UPDATE_CHANNEL'));
  }
});

test('the view: waiting, running, failed with the fix of the provider, ready, joined, expired', () => {
  const now = 1_800_000_000_000;
  assert.equal(c.viewOf(null).phase, 'waiting');
  const base = { v: 1, id: 'x', steps: [{ id: 'start', status: 'done' }, { id: 'network', status: 'running', since: now - 120_000, text: 'certificate' }], server: { meshHost: 'h.example.com', provider: 'gcp' }, current: 'certificate' };
  let v = c.viewOf(base, { now });
  assert.equal(v.phase, 'running');
  assert.equal(v.checks.due, true);
  assert.equal(v.fix, null);
  assert.equal(v.steps.length, c.STEPS.length);
  v = c.viewOf(base, { now, checks: { tcp: 'ok', udp: 'fail' } });
  assert.equal(v.fix.name, 'Google Cloud');
  assert.match(v.fix.text, /udp:3478/);
  assert.equal(c.viewOf({ ...base, steps: [{ id: 'network', status: 'running', since: now - 5000 }] }, { now }).checks.due, false);
  v = c.viewOf({ ...base, steps: [{ id: 'install', status: 'failed', text: 'apt broke' }], log: ['a'] }, { now });
  assert.equal(v.phase, 'failed');
  assert.equal(v.body, 'apt broke');
  assert.deepEqual(v.log, ['a']);
  const join = { code: 'taskdesk://join?control=https%3A%2F%2Fh.example.com&target=taskdesk.mesh.internal%3A80&key=k', until: now + 60_000 };
  v = c.viewOf({ ...base, join }, { now });
  assert.equal(v.phase, 'ready');
  assert.equal(v.join.code, join.code);
  v = c.viewOf({ ...base, join: { ...join, until: now - 1 } }, { now });
  assert.equal(v.phase, 'running');
  assert.equal(v.join, null);
  assert.equal(c.viewOf({ ...base, join: { code: 'javascript:alert(1)', until: now + 1 } }, { now }).join, null);
  assert.equal(c.viewOf({ ...base, joined: true }, { now }).phase, 'joined');
  assert.equal(c.viewOf({ ...base, joined: true }, { now }).checks.due, false);
  assert.equal(c.viewOf({ ...base, expired: true }, { now }).phase, 'expired');
  assert.equal(c.viewOf({ ...base, server: { provider: 'unknown-cloud' } }, { now, checks: { tcp: 'fail' } }).fix.name, 'your provider');
});

test('every provider has a name and a fix that names all four ports', () => {
  for (const [id, p] of Object.entries(c.PROVIDERS)) {
    assert.ok(p.name, id);
    assert.match(p.fix, /443/, id);
    assert.match(p.fix, /3478/, id);
    assert.match(p.fix, /41642/, id);
    assert.match(p.fix, /8444/, id);
  }
});

const STUN_FP = 'b32c370f';
test('STUN: a binding request, and the mapped address of the answer', () => {
  const tx = Uint8Array.from({ length: 12 }, (_, i) => i + 1);
  const req = c.stunRequest(tx);
  // Tailscale's form (Headscale's STUN answers nothing else): SOFTWARE "tailnode" + FINGERPRINT. The bytes are what
  // tailscale.com/net/stun.Request makes for this transaction id.
  assert.equal(Buffer.from(req).toString('hex'), '000100142112a442' + Buffer.from(tx).toString('hex') + '80220008' + Buffer.from('tailnode').toString('hex') + '80280004' + STUN_FP);
  // A success answer with XOR-MAPPED-ADDRESS 192.0.2.7:51000.
  const ans = new Uint8Array(32);
  const dv = new DataView(ans.buffer);
  dv.setUint16(0, 0x0101);
  dv.setUint16(2, 12);
  dv.setUint32(4, 0x2112a442);
  ans.set(tx, 8);
  dv.setUint16(20, 0x0020);
  dv.setUint16(22, 8);
  ans[25] = 1;
  dv.setUint16(26, 51000 ^ 0x2112);
  [192, 0, 2, 7].forEach((b, i) => (ans[28 + i] = b ^ [0x21, 0x12, 0xa4, 0x42][i]));
  assert.deepEqual(c.stunParse(ans, tx), { ip: '192.0.2.7', port: 51000 });
  const other = Uint8Array.from(tx);
  other[0] = 9;
  assert.equal(c.stunParse(ans, other), null);
  assert.equal(c.stunParse(ans.slice(0, 10), tx), null);
});

test('the id comes from the key: a token with another id is refused', async () => {
  const t = c.parseToken(await c.makeToken());
  const keys = await c.deriveKeys(t.key, t.id);
  assert.equal(await c.idOf(keys.write), t.id);
  await assert.rejects(c.deriveKeys(t.key, 'A'.repeat(22)), /damaged/);
  // The same random bytes always give the same token.
  const fixed = () => new Uint8Array(32).fill(7);
  assert.equal(await c.makeToken(fixed), await c.makeToken(fixed));
});

test('joinHost: only the https control host of an invite link', () => {
  assert.equal(c.joinHost('taskdesk://join?control=https%3A%2F%2FH.Example.com&target=t&key=k'), 'h.example.com');
  assert.equal(c.joinHost('taskdesk://join?control=http%3A%2F%2Fh.example.com&key=k'), '');
  assert.equal(c.joinHost('taskdesk://join?key=k'), '');
  assert.equal(c.joinHost('https://h.example.com'), '');
  assert.equal(c.joinHost(null), '');
});

test('relayOk: https, or http only on this computer', () => {
  assert.equal(c.relayOk('https://relay.example.com/v1'), true);
  assert.equal(c.relayOk('http://127.0.0.1:8787/v1'), true);
  assert.equal(c.relayOk('http://localhost:8787'), true);
  assert.equal(c.relayOk('http://relay.example.com/v1'), false);
  assert.equal(c.relayOk('javascript:alert(1)'), false);
  assert.equal(c.relayOk(''), false);
});

test('tracker: seq must grow, host and address are pinned, a 404 after a report ends it', () => {
  const now = 1_800_000_000_000;
  const code = (host) => `taskdesk://join?control=https%3A%2F%2F${host}&target=t&key=k`;
  const s = (seq, extra = {}) => ({ v: 1, id: 'x', seq, steps: [], server: { meshHost: 'h.example.com', ip: '192.0.2.10' }, ...extra });
  const tr = c.createTracker();
  assert.equal(tr.gone(), false, 'a 404 before any report is "not yet"');
  assert.equal(tr.report(s(2)), true);
  assert.equal(tr.report(s(2)), false, 'the same seq again');
  assert.equal(tr.report(s(1)), false, 'an older report');
  assert.deepEqual(tr.pin, { meshHost: 'h.example.com', ip: '192.0.2.10' });
  assert.equal(tr.report(s(3, { join: { code: code('h.example.com'), until: now + 60_000 } })), true);
  const v = tr.view({ now });
  assert.equal(v.phase, 'ready');
  assert.equal(v.join.host, 'h.example.com');
  // An invite link for another control host never shows.
  assert.equal(tr.report(s(4, { join: { code: code('evil.example.com'), until: now + 60_000 } })), true);
  assert.equal(tr.view({ now }).join, null);
  // Another server host: the setup ends as tampered, later reports are refused.
  assert.equal(tr.report(s(5, { server: { meshHost: 'evil.example.com', ip: '192.0.2.10' } })), false);
  assert.equal(tr.ended, 'tampered');
  assert.equal(tr.view({ now }).phase, 'tampered');
  assert.equal(tr.report(s(6)), false);

  const t2 = c.createTracker();
  t2.report(s(1));
  assert.equal(t2.gone(), true);
  assert.equal(t2.ended, 'gone');
  assert.equal(t2.view({ now }).phase, 'gone');
  assert.equal(t2.report(s(2, { join: { code: code('h.example.com'), until: now + 60_000 } })), false, 'never a code after a 404');

  const t3 = c.createTracker();
  t3.report(s(1, { joined: true }));
  assert.equal(t3.ended, 'joined');
  assert.equal(t3.view({ now }).phase, 'joined');
  const t4 = c.createTracker();
  t4.report(s(1, { noReport: 'old release' }));
  assert.equal(t4.ended, 'noreport');
  assert.equal(t4.view({ now }).phase, 'noreport');
});

test('tracker: the default host may fall back to nip.io for the pinned IP', () => {
  const ip = '203.0.113.10';
  const sslip = '203-0-113-10.sslip.io';
  const nip = '203.0.113.10.nip.io';
  const now = 1_800_000_000_000;
  const report = (seq, meshHost, address = ip) => ({ v: 1, id: 'x', seq, steps: [], server: { meshHost, ip: address } });
  const code = `taskdesk://join?control=https%3A%2F%2F${nip}&target=t&key=k`;
  const tr = c.createTracker({ ip });
  assert.equal(tr.report(report(1, sslip)), true);
  assert.equal(tr.report(report(2, nip)), true);
  assert.deepEqual(tr.pin, { meshHost: nip, ip });
  assert.equal(tr.report({ ...report(3, nip), join: { code, until: now + 60_000 } }), true);
  assert.equal(tr.view({ now }).join.code, code);
  assert.equal(tr.ended, '');

  for (const [first, second, address] of [
    [sslip, '198.51.100.5.nip.io', ip],
    [sslip, nip, '198.51.100.5'],
    ['custom.example.com', nip, ip],
    [nip, sslip, ip],
  ]) {
    const other = c.createTracker({ ip });
    assert.equal(other.report(report(1, first)), true);
    assert.equal(other.report(report(2, second, address)), false);
    assert.equal(other.ended, 'tampered');
  }
  assert.equal(tr.report(report(4, sslip)), false, 'the fallback cannot be reversed');
  assert.equal(tr.ended, 'tampered');
});

test('where to create the server: US-first order, DigitalOcean first, every provider with its steps', () => {
  // The first four show at once; the rest behind "More providers".
  assert.deepEqual(c.CREATE.filter((p) => !p.more).map((p) => p.id), ['digitalocean', 'vultr', 'linode', 'lightsail']);
  assert.deepEqual(c.CREATE.filter((p) => p.more).map((p) => p.id), ['ec2', 'gcp', 'hetzner', 'scaleway', 'ovh', 'ionos', 'upcloud', 'hostinger', 'contabo', 'other']);
  // Each link is the provider's public VPS page, where a new person can sign up or buy (not a console that only signs in).
  assert.equal(c.CREATE[0].url, 'https://www.digitalocean.com/products/droplets');
  for (const p of c.CREATE) assert.ok(!/my\.contabo|hpanel\.|console\.|\/manager\/|dcd\.|hub\.upcloud|my\.vultr|cloud\.linode|droplets\/new/.test(p.url), `${p.id}: a page to sign up or buy`);
  for (const p of c.CREATE) {
    const steps = c.createSteps(p.id);
    assert.ok(p.name && p.where, p.id);
    assert.ok(!/\bEU\b|cheap/i.test(p.where), `${p.id}: where in world terms`);
    assert.ok(steps.length >= 3 && steps.length <= 4, `${p.id}: 3 or 4 steps`);
    assert.ok(['cloud', 'bash', 'line'].includes(p.kind), p.id);
    assert.ok(p.id === 'other' ? p.url === '' : /^https:\/\//.test(p.url), `${p.id}: an https create page`);
    assert.ok(steps.some((s) => /Ubuntu 24\.04/.test(s)), `${p.id}: names the image`);
    assert.ok(steps.some((s) => /clipboard/.test(s)), `${p.id}: says where the user data is`);
    if (p.kind !== 'line' && p.id !== 'other') assert.ok(steps.some((s) => s.includes(p.field)), `${p.id}: names its user-data field`);
    if (p.plan) assert.ok(steps.some((s) => s.includes(p.plan)), `${p.id}: names its plan`);
    if (p.fw) assert.ok(c.PROVIDERS[p.fw], `${p.id}: its firewall fix exists`);
  }
  // The website's plans, where it names them.
  assert.deepEqual(Object.fromEntries(c.CREATE.filter((p) => p.plan).map((p) => [p.id, p.plan.split(' ')[0]])), { digitalocean: 's-4vcpu-8gb', linode: 'Linode', ec2: 't3.large', gcp: 'e2-standard-4', hetzner: 'CX33' });
  assert.equal(c.createOf('nope').id, 'other');
});

test('what to paste: cloud-config, the script for script-only fields, one line for a browser terminal', async () => {
  const token = await c.makeToken();
  assert.match(c.pasteFor(token, 'digitalocean'), /^#cloud-config/);
  assert.match(c.pasteFor(token, 'upcloud'), /^#!\/bin\/bash/);
  assert.match(c.pasteFor(token, 'lightsail'), /^#!\/bin\/bash/);
  const line = c.pasteFor(token, 'hostinger');
  assert.equal(line.split('\n').length, 1);
  assert.ok(line.includes(token) && line.startsWith('curl -fsSL https://taskdesk.dev/install.sh |'));
  assert.match(c.createSteps('contabo').join(' '), /browser terminal/);
});

test('the prompt for an agent: self-contained, the user data whole, no token asked in the chat', async () => {
  const token = await c.makeToken();
  for (const p of c.CREATE) {
    const data = c.pasteFor(token, p.id);
    const text = c.agentPrompt(p.id, data);
    assert.ok(text.includes(data.trimEnd()), `${p.id}: the user data is in it`);
    assert.match(text, /Ubuntu 24\.04/);
    assert.match(text, /connects to the server by itself/);
    assert.match(text, /Never ask me to paste an API token/);
    if (p.id !== 'other') assert.ok(text.includes(p.name), p.id);
  }
  assert.match(c.agentPrompt('lightsail', 'x'), /3478/);
});

test('the prompt for any agent: a server I have (the line) or a new one (the user data), no token asked', async () => {
  const token = await c.makeToken();
  const text = c.anyPrompt(token, 'beta');
  assert.ok(text.includes(c.pasteFor(token, 'hostinger', 'beta')), 'the one line for a server the person has');
  assert.ok(text.includes(c.pasteFor(token, 'other', 'beta').trimEnd()), 'the cloud-config for a new server');
  assert.match(text, /already have a server/);
  assert.match(text, /No server yet/);
  assert.match(text, /443\/tcp, 8444\/tcp, 3478\/udp and 41642\/udp/);
  assert.match(text, /Never ask me to paste an API token/);
  assert.match(text, /wait for my OK/);
  assert.match(text, /bootstrap\.log/);
  assert.doesNotMatch(text, /DigitalOcean at|at Hetzner/, 'not tied to one provider');
});

test('tracker: an IP known before the first report (Create my server) is pinned from the start', () => {
  const s = (seq, ip) => ({ v: 1, id: 'x', seq, steps: [], server: { meshHost: 'h.example.com', ip } });
  const good = c.createTracker({ ip: '192.0.2.10' });
  assert.deepEqual(good.pin, { meshHost: '', ip: '192.0.2.10' });
  assert.equal(good.report(s(1, '192.0.2.10')), true);
  const bad = c.createTracker({ ip: '192.0.2.10' });
  assert.equal(bad.report(s(1, '198.51.100.7')), false, 'even the first report must name it');
  assert.equal(bad.ended, 'tampered');
  // Not an IPv4 address: nothing pinned ahead.
  assert.deepEqual(c.createTracker({ ip: 'example.com' }).pin, { meshHost: '', ip: '' });
});
