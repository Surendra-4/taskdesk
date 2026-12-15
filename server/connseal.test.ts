// Sealed connectors (connseal.ts, docs/security-model.md "Connector sign-ins"): at "Asks you" a connector's sign-in is
// on the server only sealed to the person's devices (each its own copy); a task's approval on any one of them opens it
// for that approval only, in memory; a renewal is sealed again at once; "Fills at once" needs a device's approval; a
// device linked later can open it, a removed one cannot; with none left it needs a new sign-in; the move of older
// sign-ins is idempotent.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createECDH } from 'node:crypto';

// The person's gateway: what Taskdesk hands it (the approval's credential) and the calls.
type Seen = { url: string; body: Record<string, unknown> & { method?: string; cred?: { files?: { content: string }[]; keys?: Record<string, string> } } };
const seen: Seen[] = [];
let restarted = false;
const gw = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    seen.push({ url: req.url ?? '', body });
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url?.endsWith('/grant')) return res.end('{"ok":true}');
    // A gateway that restarted has lost the credential: it says so once (kit/lib/gateway.mjs CRED_MISSING).
    if (body.method === 'tools/call' && restarted) {
      restarted = false;
      return res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32050, message: 'not here' } }));
    }
    const result = body.method === 'tools/list' ? { tools: [{ name: 'search_mail', annotations: { readOnlyHint: true } }] } : { content: [{ type: 'text', text: 'ran' }] };
    res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
  });
});
await new Promise<void>((r) => gw.listen(0, '127.0.0.1', r));
const port = (gw.address() as { port: number }).port;
after(() => gw.close());

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-connseal-'));
process.env.TASKDESK_DATA = data;
process.env.TASKDESK_SECRETS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'td-connseal-store-'));
process.env.TASKDESK_KIT_SECRETS = 'file';
const person = (id: string) => ({ id, name: id, logins: [`${id}@example.com`], linuxUser: `td-${id}`, admin: false, git: { name: id, email: `${id}@example.com` }, gateway: { port }, accountOrder: [], allowAgentWake: 'no' });
fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [person('ann'), person('bea'), person('cid')] }));

const cs = await import('./connseal.ts');
const v = await import('./vault.ts');
const sl = await import('./sitelogins.ts');
const s = await import('./secrets.ts');
const pw = await import('./pwstore.ts');
const sealed = await import('./sealed.ts');
const store = await import('./store.ts');
const L = await import('./logins.ts');
const { until } = await import('./testuntil.ts');
const { handleVaultMcp, _gatewayKey } = await import('./vaultmcp.ts');
const { getPerson } = await import('./people.ts');
for (const p of ['ann', 'bea', 'cid']) _gatewayKey(p, `Bearer ${p}-gateway`);

// The person's kit, in memory: each connector's sign-in in the clear (or none), its level, its keys.
const TOKEN = ['ya29', 'sealed', 'example', 'token', '0123456789'].join('-');
const fresh = (t = TOKEN) => ({ v: 1, files: [{ env: 'WORKSPACE_MCP_CREDENTIALS_DIR', name: 'ann@example.com.json', content: JSON.stringify({ token: t, refresh_token: `${t}-refresh` }) }] });
type KitC = { bundle: ReturnType<typeof fresh> | null; level: string; keys: string[]; shared?: string[]; sealed?: boolean };
const kits: Record<string, Record<string, KitC>> = {};
const kitCalls: string[][] = [];
cs._setIo({
  prime: async () => {},
  kit: async (p, args, stdin) => {
    kitCalls.push([p.id, ...args]);
    const all = (kits[p.id] ??= {});
    const [cmd, sub, name] = args;
    if (cmd === 'level') {
      all[sub].level = name;
      if (name === 'free') all[sub].sealed = false;
      return '';
    }
    const c = all[name];
    if (sub === 'export') return JSON.stringify({ bundle: c.bundle, ...(c.bundle ? { hash: 'h' } : {}), keys: c.keys, shared: c.shared ?? [], def: `def-${name}` });
    if (sub === 'drop') {
      const dropped = !!c.bundle;
      c.bundle = null;
      c.sealed = true;
      return JSON.stringify({ dropped, sealed: true });
    }
    if (sub === 'import') {
      if (c.level === 'approval') throw new Error('imported while it still asks');
      c.bundle = JSON.parse(stdin!);
      return '{"ok":true}';
    }
    throw new Error(`kit ${args.join(' ')}`);
  },
});
const kp = (id: string) => getPerson(id)!;

const phone = createECDH('prime256v1');
phone.generateKeys();
const phonePub = phone.getPublicKey().toString('base64');
const mac = createECDH('prime256v1');
mac.generateKeys();
const macPub = mac.getPublicKey().toString('base64');

/** What a device does after Face ID / Touch ID: opens its release copy of the vault and hands over the token. */
function release(who: string, slug: string, device: 'phone' | 'computer', key = device === 'phone' ? phone : mac) {
  const cfg = sl.vaultsOf(who).find((x) => x.slug === slug)!;
  const box = device === 'phone' ? cfg.sealed! : cfg.sealedComputers![0];
  return sealed.open(key.getPrivateKey(), key.getPublicKey().toString('base64'), box, sealed.aadFor('release', who, slug));
}
const onDisk = (dir: string) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => fs.readFileSync(path.join(e.parentPath, e.name), 'utf8'))
    .join('\n');

test('without a device "Asks you" is not offered, with the reason; sealing does nothing', async () => {
  assert.deepEqual(L.levelOf({ name: 'gmail' }, true, false), { level: 'free', levels: ['free', 'never'], levelWhy: cs.NO_DEVICE });
  // One already at "Asks you" can still be changed.
  assert.deepEqual(L.levelOf({ name: 'gmail', level: 'approval' }, true, false).levels, ['free', 'approval', 'never']);
  kits.cid = { gmail: { bundle: fresh(), level: 'approval', keys: [] } };
  assert.equal(await cs.sealConnector(kp('cid'), 'gmail'), 'no-device');
  assert.ok(kits.cid.gmail.bundle, 'its sign-in stays as it is');
});

test('sealing at rest: the sign-in is in the vault that asks, sealed to every device; no clear copy anywhere', async () => {
  sl.setPhoneKey('ann', phonePub, undefined);
  sl.registerComputerKey('ann', { publicKey: macPub, host: 'Mac' });
  s.putSecret('ann', { name: 'GMAIL_EXTRA_KEY', value: 'gmail-extra-key-value' });
  kits.ann = { gmail: { bundle: fresh(), level: 'approval', keys: ['GMAIL_EXTRA_KEY'] } };
  v.setKitAsk('ann', 'gmail', true);
  assert.equal(await cs.sealConnector(kp('ann'), 'gmail'), 'sealed');
  assert.equal(kits.ann.gmail.bundle, null, 'the kit dropped its clear copy');
  const it = cs.credItem('ann', 'gmail')!;
  assert.equal(it.vault.level, 'approval');
  // Each device its own release copy.
  assert.deepEqual(cs.opensOn('ann', it.vault.slug), ['phone', 'computer']);
  assert.equal(cs.sealOf('ann', 'gmail'), 'sealed');
  // Its own key followed it to "Asks you".
  assert.equal(s.findSecret('ann', 'GMAIL_EXTRA_KEY')!.vault.level, 'approval');
  // Nothing on disk holds the token or the key in the clear (vaults, records, grants).
  const disk = onDisk(data);
  assert.ok(!disk.includes(TOKEN), 'no clear token on disk');
  assert.ok(!disk.includes('gmail-extra-key-value'), 'no clear key on disk');
  // No program or agent reads, lists or writes it as a key.
  assert.equal((await s.readSecretFor('ann', 'gmail', s.CRED_SERVICE, { by: 'kit' })).ok, false);
  assert.ok(!s.allSecrets('ann').some((f) => f.item.secret?.service === s.CRED_SERVICE));
  assert.throws(() => s.putSecret('ann', { name: 'gmail', service: s.CRED_SERVICE, value: 'x' }), /Taskdesk keeps them/);
});

test('migration: a clear sign-in at "Asks you" is sealed on the next read; a second read changes nothing', async () => {
  kits.ann.drive = { bundle: fresh(`${TOKEN}-drive`), level: 'approval', keys: [] };
  const rows = [{ name: 'gmail', level: 'approval', sealed: true }, { name: 'drive', level: 'approval', clear: true }, { name: 'free-one', level: undefined, clear: true }];
  assert.equal(await cs.sealWaiting(kp('ann'), rows), true);
  assert.equal(kits.ann.drive.bundle, null);
  assert.equal(cs.sealOf('ann', 'drive'), 'sealed');
  const n = kitCalls.length;
  assert.equal(await cs.sealWaiting(kp('ann'), rows.map((r) => ({ ...r, clear: false, sealed: r.name !== 'free-one' }))), false);
  assert.equal(kitCalls.length, n, 'nothing to do: no kit call');
  // Told "clear" again with nothing there (a race): no change either.
  assert.equal(await cs.sealConnector(kp('ann'), 'drive'), 'nothing');
});

test('release → use → drop: the phone opens it for one task; the gateway gets it for that approval only; its end drops it', async () => {
  const t = store.createTask({ prompt: 'p', cwd: '/tmp', model: 'm', owner: 'ann', title: 'Mail triage' } as Parameters<typeof store.createTask>[0]);
  const call = handleVaultMcp(t.id, 'gmail', { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'search_mail', arguments: { q: 'invoice' } } }) as Promise<{ result?: { content: { text: string }[] } }>;
  const g = await until('the request', () => v.grantsOf('ann').find((x) => x.taskId === t.id && x.state === 'pending'), 5000);
  assert.ok(g.linked, 'linked to a key request');
  // Approving the task request alone does nothing: the device must open the sign-in.
  assert.throws(() => v.approve('ann', g.id, undefined, undefined), /sealed to your devices/);
  const lg = sl.getLoginGrant(g.linked!)!;
  assert.equal(lg.kind, 'secret');
  assert.deepEqual(lg.sites, ['gmail (read only)']);
  assert.equal(lg.items.length, 2, 'the sign-in and its key');
  const it = cs.credItem('ann', 'gmail')!;
  const done = await sl.approveLogin('ann', lg.id, { [it.vault.slug]: release('ann', it.vault.slug, 'phone') }, lg.rev);
  assert.equal(done.state, 'ended');
  assert.equal(done.endedBy, 'used', 'the values left the key request at once');
  const r = await call;
  assert.equal(r.result?.content[0].text, 'ran');
  const now = v.getGrant(g.id)!;
  assert.equal(now.state, 'active');
  // Handed to the gateway once, by POST, with the sign-in and the key; then the call with the approval's headers.
  const hand = seen.filter((x) => x.url === '/u/ann/grant');
  assert.equal(hand.length, 1);
  assert.match(hand[0].body.cred!.files![0].content, new RegExp(TOKEN));
  assert.deepEqual(hand[0].body.cred!.keys, { GMAIL_EXTRA_KEY: 'gmail-extra-key-value' });
  // No `taskdesk secret get` of the task reads them.
  assert.equal(sl.activeSecretValue(t.id, it.vault.slug, it.item.id), null);
  // The gateway restarted: Taskdesk hands it over again and the call goes through.
  restarted = true;
  const again = (await handleVaultMcp(t.id, 'gmail', { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'search_mail', arguments: {} } })) as { result?: { content: { text: string }[] } };
  assert.equal(again.result?.content[0].text, 'ran');
  assert.equal(seen.filter((x) => x.url === '/u/ann/grant').length, 2);
  // Its end: gone from memory, and the gateway is told to drop it.
  v.end('ann', g.id);
  assert.equal(v.accessOf(g.id), null);
  await until('the gateway told to drop it', () => seen.some((x) => x.url === '/u/ann/grant' && x.body.drop === true && x.body.id === g.id), 5000);
  assert.ok(!onDisk(data).includes(TOKEN), 'never on disk');
});

test('a denial on the device denies the task request; closing the task request closes the key request', async () => {
  const t = store.createTask({ prompt: 'p', cwd: '/tmp', model: 'm', owner: 'ann' } as Parameters<typeof store.createTask>[0]);
  const g = v.request({ person: 'ann', taskId: t.id, taskTitle: 'x', account: v.kitAccountsOf('ann').find((a) => a.connector === 'gmail')!, reason: 'read mail' });
  sl.denyLogin('ann', g.linked!);
  assert.equal(v.getGrant(g.id)!.state, 'denied');
  const g2 = v.request({ person: 'ann', taskId: t.id, taskTitle: 'x', account: v.kitAccountsOf('ann').find((a) => a.connector === 'gmail')!, mode: 'write', reason: 'send mail' });
  v.endTaskGrants(t.id);
  assert.equal(sl.getLoginGrant(g2.linked!)!.state, 'denied');
});

test('the computer approves the same way (Touch ID, its own copy); a renewal is sealed again at once', async () => {
  const t = store.createTask({ prompt: 'p', cwd: '/tmp', model: 'm', owner: 'ann' } as Parameters<typeof store.createTask>[0]);
  const g = v.request({ person: 'ann', taskId: t.id, taskTitle: 'x', account: v.kitAccountsOf('ann').find((a) => a.connector === 'gmail')!, reason: 'read mail' });
  const lg = sl.getLoginGrant(g.linked!)!;
  const it = cs.credItem('ann', 'gmail')!;
  await sl.approveLogin('ann', lg.id, { [it.vault.slug]: release('ann', it.vault.slug, 'computer') }, lg.rev, undefined, 'mac');
  const a = v.accessOf(g.id)!;
  assert.equal(v.getGrant(g.id)!.state, 'active');
  assert.ok(a.cred?.files);
  // The renewal: only with the approval's own token.
  const renewed = { ...fresh(`${TOKEN}-renewed`), keys: { GMAIL_EXTRA_KEY: 'gmail-extra-key-value' } };
  assert.throws(() => cs.resealFromKit('ann', { name: 'gmail', grant: g.id, token: 'not-the-token', cred: renewed }), /No such approval/);
  assert.throws(() => cs.resealFromKit('bea', { name: 'gmail', grant: g.id, token: a.token, cred: renewed }), /No such approval/);
  cs.resealFromKit('ann', { name: 'gmail', grant: g.id, token: a.token, cred: renewed });
  assert.match(JSON.stringify(v.accessOf(g.id)!.cred), /renewed/, 'the approval goes on with it');
  // Sealed again: only a device's token opens it, and it holds the new sign-in without the keys.
  const disk = onDisk(data);
  assert.ok(!disk.includes(`${TOKEN}-renewed`));
  const vals = pw.secretValuesWithToken(release('ann', it.vault.slug, 'phone'), [it.item.id]);
  const bundle = JSON.parse(vals.get(it.item.id)!.value);
  assert.match(bundle.files[0].content, /renewed/);
  assert.equal(bundle.keys, undefined);
  v.end('ann', g.id);
});

test('back to "Fills at once" needs a device: the sign-in and its key go back in the clear only after the approval', async () => {
  const lg = cs.unsealConnector(kp('ann'), 'gmail');
  assert.ok(cs.unsealing('ann', 'gmail'));
  assert.equal(kits.ann.gmail.bundle, null, 'nothing before the approval');
  const it = cs.credItem('ann', 'gmail')!;
  await sl.approveLogin('ann', lg.id, { [it.vault.slug]: release('ann', it.vault.slug, 'phone') }, lg.rev);
  await until('the kit has it back', () => kits.ann.gmail.level === 'free', 5000);
  assert.match(kits.ann.gmail.bundle!.files[0].content, /renewed/);
  assert.equal(cs.credItem('ann', 'gmail'), null, 'the sealed item is gone');
  assert.equal(cs.sealOf('ann', 'gmail'), 'none');
  assert.equal(s.findSecret('ann', 'GMAIL_EXTRA_KEY')!.vault.level, 'free');
  assert.equal(s.serverSecret('ann', 'GMAIL_EXTRA_KEY'), 'gmail-extra-key-value');
  assert.ok(!v.kitAccountsOf('ann').some((a) => a.connector === 'gmail'));
  // And to "Asks you" again: sealed again.
  kits.ann.gmail.level = 'approval';
  v.setKitAsk('ann', 'gmail', true);
  assert.equal(await cs.sealConnector(kp('ann'), 'gmail'), 'sealed');
  assert.equal(s.findSecret('ann', 'GMAIL_EXTRA_KEY')!.vault.level, 'approval');
});

test('a device linked later opens it; a removed one does not; with none left it needs a new sign-in', async () => {
  // Bea starts with the computer only.
  sl.registerComputerKey('bea', { publicKey: macPub, host: 'Mac' });
  kits.bea = { notion: { bundle: fresh(`${TOKEN}-bea`), level: 'approval', keys: [] } };
  v.setKitAsk('bea', 'notion', true);
  assert.equal(await cs.sealConnector(kp('bea'), 'notion'), 'sealed');
  const it = cs.credItem('bea', 'notion')!;
  assert.deepEqual(cs.opensOn('bea', it.vault.slug), ['computer']);
  // The phone is linked: the computer seals its copies to the phone key (pwstore.ts macShareNeeds / setKeepPhone).
  sl.setPhoneKey('bea', phonePub, undefined);
  const need = pw.macShareNeeds('bea').find((x) => x.slug === it.vault.slug)!;
  const token = sealed.open(mac.getPrivateKey(), macPub, need.keepMac, sealed.aadFor('keep', 'bea', it.vault.slug));
  pw.setKeepPhone('bea', { [it.vault.slug]: { keep: sealed.seal(phonePub, token, sealed.aadFor('keep', 'bea', it.vault.slug)), release: sealed.seal(phonePub, token, sealed.aadFor('release', 'bea', it.vault.slug)) } });
  assert.deepEqual(cs.opensOn('bea', it.vault.slug), ['phone', 'computer']);
  // The phone approves a task.
  const t = store.createTask({ prompt: 'p', cwd: '/tmp', model: 'm', owner: 'bea' } as Parameters<typeof store.createTask>[0]);
  const g = v.request({ person: 'bea', taskId: t.id, taskTitle: 'x', account: v.kitAccountsOf('bea')[0], reason: 'read pages' });
  const lg = sl.getLoginGrant(g.linked!)!;
  await sl.approveLogin('bea', lg.id, { [it.vault.slug]: release('bea', it.vault.slug, 'phone') }, lg.rev);
  assert.equal(v.getGrant(g.id)!.state, 'active');
  v.end('bea', g.id);
  // The computer is removed: its copies go, the phone still opens it.
  sl.removeMacKey('bea');
  assert.deepEqual(cs.opensOn('bea', it.vault.slug), ['phone']);
  // The phone is replaced by another one (the old one is gone): nothing opens it any more.
  const other = createECDH('prime256v1');
  other.generateKeys();
  sl.setPhoneKey('bea', other.getPublicKey().toString('base64'), undefined, true);
  assert.equal(cs.sealOf('bea', 'notion'), 'locked');
  // The page: "Sign in again"; a task's request says so too.
  const status = { connectors: [{ name: 'notion', kind: 'login', state: 'ok' as const, signedIn: true, level: 'approval' as const, sealed: true }] } as unknown as Parameters<typeof L.withSeal>[0];
  const row = L.summarize(L.withSeal(status, 'bea'), []).connectors[0];
  assert.equal(row.state, 'needs-login');
  assert.equal(row.error, cs.LOCKED);
  assert.equal(row.canLogin, true);
  assert.throws(() => v.request({ person: 'bea', taskId: t.id, taskTitle: 'x', account: v.kitAccountsOf('bea')[0], reason: 'read pages' }), /no longer linked/);
  // A new sign-in in the clear is sealed again to the device there is now (the old seal is replaced).
  kits.bea.notion.bundle = fresh(`${TOKEN}-bea-2`);
  assert.equal(await cs.sealWaiting(kp('bea'), [{ name: 'notion', level: 'approval', clear: true }]), true);
  assert.equal(cs.sealOf('bea', 'notion'), 'sealed');
});

test('a connector with keys only: its own keys are sealed with it (a shared one stays), and an approval brings them', async () => {
  s.putSecret('ann', { name: 'LINEAR_ONLY_KEY', value: 'lin-only-value' });
  s.putSecret('ann', { name: 'SHARED_KEY', value: 'shared-value' });
  kits.ann.linear = { bundle: null, level: 'approval', keys: ['LINEAR_ONLY_KEY', 'SHARED_KEY'], shared: ['SHARED_KEY'] };
  v.setKitAsk('ann', 'linear', true);
  assert.equal(await cs.sealWaiting(kp('ann'), [{ name: 'gmail', level: 'approval', sealed: true }, { name: 'drive', level: 'approval', sealed: true }, { name: 'linear', level: 'approval', clear: true }]), true);
  assert.equal(cs.sealOf('ann', 'linear'), 'sealed');
  assert.equal(kits.ann.linear.sealed, true, 'marked sealed in the kit');
  assert.equal(s.findSecret('ann', 'LINEAR_ONLY_KEY')!.vault.level, 'approval');
  assert.equal(s.findSecret('ann', 'SHARED_KEY')!.vault.level, 'free', 'a connector that does not ask uses it too');
  const t = store.createTask({ prompt: 'p', cwd: '/tmp', model: 'm', owner: 'ann' } as Parameters<typeof store.createTask>[0]);
  const g = v.request({ person: 'ann', taskId: t.id, taskTitle: 'x', account: v.kitAccountsOf('ann').find((a) => a.connector === 'linear')!, reason: 'list issues' });
  const lg = sl.getLoginGrant(g.linked!)!;
  assert.deepEqual(lg.items.map((i) => i.title), ['LINEAR_ONLY_KEY']);
  const slug = s.findSecret('ann', 'LINEAR_ONLY_KEY')!.vault.slug;
  await sl.approveLogin('ann', lg.id, { [slug]: release('ann', slug, 'phone') }, lg.rev);
  const cred = v.accessOf(g.id)!.cred!;
  assert.deepEqual(cred.keys, { LINEAR_ONLY_KEY: 'lin-only-value' });
  assert.equal(cred.def, 'def-linear', 'bound to the connector it was sealed for');
  v.end('ann', g.id);
});

test('a renewal right after the approval ended is still sealed; an unseal that cannot write keeps it sealed', async () => {
  const t = store.createTask({ prompt: 'p', cwd: '/tmp', model: 'm', owner: 'ann' } as Parameters<typeof store.createTask>[0]);
  const g = v.request({ person: 'ann', taskId: t.id, taskTitle: 'x', account: v.kitAccountsOf('ann').find((a) => a.connector === 'gmail')!, reason: 'read mail' });
  const lg = sl.getLoginGrant(g.linked!)!;
  const it = cs.credItem('ann', 'gmail')!;
  await sl.approveLogin('ann', lg.id, { [it.vault.slug]: release('ann', it.vault.slug, 'phone') }, lg.rev);
  const token = v.accessOf(g.id)!.token;
  v.end('ann', g.id);
  // Its server stops with the approval and hands back what it renewed last.
  cs.resealFromKit('ann', { name: 'gmail', grant: g.id, token, cred: fresh(`${TOKEN}-late`) });
  const vals = pw.secretValuesWithToken(release('ann', it.vault.slug, 'phone'), [it.item.id]);
  assert.match(vals.get(it.item.id)!.value, /late/);
  // The kit cannot write it back (say the connector changed): nothing is lost, it stays sealed at "Asks you".
  const real = kits.ann.gmail;
  const failing = { ...real };
  kits.ann.gmail = failing;
  cs._setIo({
    kit: async (p, args, stdin) => {
      if (args[0] === 'cred' && args[1] === 'import') throw new Error('changed since its sign-in was sealed');
      if (args[0] === 'level') return ((kits[p.id][args[1]].level = args[2]), '');
      throw new Error(`kit ${args.join(' ')} ${stdin ?? ''}`);
    },
  });
  const un = cs.unsealConnector(kp('ann'), 'gmail');
  await sl.approveLogin('ann', un.id, { [it.vault.slug]: release('ann', it.vault.slug, 'phone') }, un.rev);
  await until('the unseal gave up', () => !cs.unsealing('ann', 'gmail') && failing.level === 'approval', 5000);
  assert.equal(cs.sealOf('ann', 'gmail'), 'sealed');
  assert.ok(cs.credItem('ann', 'gmail'));
  assert.equal(s.findSecret('ann', 'GMAIL_EXTRA_KEY')!.vault.level, 'approval');
});

test('a seal the kit no longer has (removed, level set in a terminal) is forgotten on the next read', async () => {
  assert.equal(cs.sealOf('ann', 'drive'), 'sealed');
  assert.equal(await cs.sealWaiting(kp('ann'), [{ name: 'gmail', level: 'approval', sealed: true }, { name: 'linear', level: 'approval', sealed: true }]), true);
  assert.equal(cs.sealOf('ann', 'drive'), 'none');
  assert.equal(cs.credItem('ann', 'drive'), null);
  assert.equal(cs.sealOf('ann', 'gmail'), 'sealed', 'the others stay');
});

test('a connector renamed while sealed stays sealed and signed in under its new name: the same vault item, renamed', async () => {
  const item = cs.credItem('ann', 'gmail')!.item.id;
  assert.equal(await cs.sealWaiting(kp('ann'), [{ name: 'gmail-work', level: 'approval', sealed: true, was: ['gmail'] }, { name: 'linear', level: 'approval', sealed: true }]), true);
  assert.equal(cs.sealOf('ann', 'gmail-work'), 'sealed');
  assert.equal(cs.credItem('ann', 'gmail-work')!.item.id, item, 'kept, not sealed again or deleted');
  assert.equal(cs.credItem('ann', 'gmail'), null);
  assert.equal(cs.sealOf('ann', 'gmail'), 'none');
  assert.equal(s.findSecret('ann', 'GMAIL_EXTRA_KEY')!.vault.level, 'approval', 'its keys stay at "Asks you"');
});

test('unsealable "Asks you" connector (e.g. github) approves on the computer (Touch ID) as well as the phone', async () => {
  v.syncKitAsks('ann', ['gmail', 'linear', 'github']);
  assert.equal(cs.sealOf('ann', 'github'), 'none');
  const acc = v.accountOfConnector('ann', 'github')!;
  const g = v.request({ person: 'ann', taskId: 't-gh-1', taskTitle: 'Open PR', account: acc, mode: 'read', reason: 'list PRs', minutes: 10 });
  assert.ok(g.linked, 'linked to a device-approvable secret grant instead of phone-only');
  const lg = sl.getLoginGrant(g.linked!)!;
  assert.equal(lg.kind, 'secret');
  const ask = sl.macAskOf(lg)!;
  assert.ok(ask, 'computer can open the vault release copy');
  assert.equal(ask.items[0].title, 'github (read only)');

  // Wrong token is rejected even though no secret item value is read.
  await sl.approveLogin('ann', lg.id, { [lg.vaults[0]]: 'not-the-real-vault-token-at-all' }, lg.rev);
  assert.equal(v.getGrant(g.id)!.state, 'ended');
  assert.equal(v.getGrant(g.id)!.endedBy, 'error');

  // Real Mac Touch ID release token approves the grant and mints a gateway token without a sealed cred.
  const g2 = v.request({ person: 'ann', taskId: 't-gh-2', taskTitle: 'Open PR', account: acc, mode: 'write', reason: 'merge PR', minutes: 10 });
  const lg2 = sl.getLoginGrant(g2.linked!)!;
  assert.equal(sl.macAskOf(lg2)!.items[0].title, 'github (read and write)');
  await sl.approveLogin('ann', lg2.id, { [lg2.vaults[0]]: release('ann', lg2.vaults[0], 'computer') }, lg2.rev);
  assert.equal(v.getGrant(g2.id)!.state, 'active');
  const access = v.accessOf(g2.id)!;
  assert.ok(access.token);
  assert.equal(access.cred, undefined);
  assert.equal(sl.getLoginGrant(lg2.id)!.endedBy, 'used');

  // Denial on the device denies the task grant.
  const g3 = v.request({ person: 'ann', taskId: 't-gh-3', taskTitle: 'Open PR', account: acc, mode: 'read', reason: 'list PRs', minutes: 10 });
  sl.denyLogin('ann', g3.linked!, 'mac');
  assert.equal(v.getGrant(g3.id)!.state, 'denied');
});
