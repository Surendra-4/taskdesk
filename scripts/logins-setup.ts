#!/usr/bin/env node
// Website logins from 1Password (docs/logins.md): the setup, run on the person's Mac (Node 22.18+, the 1Password
// app with "Integrate with 1Password CLI" on, `op` ≥ 2.18). For each vault it makes a read-only service account with
// the 1Password CLI and hands its token straight to the Taskdesk server, never printing it:
//   --free    "<account>:<vault>"   the token goes to the server's service-only store (fills at once)
//   --request "<account>:<vault>"   the token is sealed to the person's iPhone key first (sealed.ts); only the
//                                   ciphertext goes to the server (each fill then needs Face ID on the phone)
//   --item    "<account>:<vault>"   one item per approval (itemlogins.ts): a read+write token in this Mac's Keychain,
//                                   the same token sealed to the iPhone's key; the Mac syncs only the vault's list,
//                                   and the device that approves reads (or changes) exactly the approved items.
//   A free vault also gets a read+write token in this Mac's Keychain, for approved changes.
//   --phone: with --item, only hand the token this Mac has for the vault to the iPhone (sealed to its key), no new
//            service account (for vaults set up before the iPhone read 1Password itself).
// <account> is the 1Password sign-in address (e.g. my.1password.eu) or the account's ID/shorthand from `op account list`.
//
// Other password managers (server/pwmanagers.ts): put --manager before the vaults it reads (free and on request only):
//   --manager bitwarden   Bitwarden or Vaultwarden. "<account>:<vault>" is "<server>:<folder, collection or
//                         organization>", e.g. "vault.bitwarden.com:Agents" ("*" = the whole account). The script asks
//                         for the account's API key (client_id, client_secret) and master password in hidden prompts.
//                         On-request vaults need `bw` on this Mac to list the vault (brew install bitwarden-cli).
//   --manager keepassxc   A KeePass database on the server. "<account>:<vault>" is "<path of the .kdbx on the
//                         server>:<group>", e.g. "/srv/keepass/agents.kdbx:Agents". The password is asked hidden
//                         (--key-file <path on the server> for a key file). On-request vaults are listed from a copy
//                         on this Mac: --local-kdbx <path> (keepassxc-cli installed: brew install --cask keepassxc).
//   --manager onepassword switches back for the vaults after it.
//
//   node ~/.taskdesk/app/scripts/logins-setup.ts \
//     --free "company.1password.eu:Agents" \
//     --request "company.1password.eu:Agents (on request)" \
//     --request "my.1password.eu:Private (on request)"
//
// Options: --expires-in 89d (service-account lifetime, 1Password allows less than 90 days; default: no expiry), --server https://… (default: the
// Taskdesk app's saved server), --name-prefix "Taskdesk" (service-account names), --dry-run (checks only),
// --reindex (only read the vaults' lists again and send them: new logins and credit cards show up for agents; no new
// service account, no token; use the same --free/--request names as at the setup), --trust-code (a key the Mac-guard
// iPhone did not sign: compare the code by hand instead), --no-mac (seal only to
// the iPhone, even when the Mac is paired).
//
// This Mac (docs/logins.md, "On the Mac"): once the iPhone is paired with it (phone app › Settings › Your computer › Paired computers:
// one code, which also covers this Mac's logins key), each on-request token is sealed to the Mac's Secure Enclave key
// too, so a request can also be approved here with Touch ID. The script uses that key only when it is this Mac's own
// key (~/.taskdesk/bin/taskdesk-logins pubkey) and the iPhone this Mac trusts for the Mac guard signed it. Pairing
// later needs no new run: right after the pairing the iPhone seals the existing tokens to the Mac key itself.
//
// The iPhone key: the script checks it with the phone key this Mac trusts for the Mac guard (~/.taskdesk/mac-guard.json:
// the phone signed its logins key with it). Without a paired Mac guard it shows the key's code: compare it with the
// iPhone (Settings › Passwords and keys › Your devices › Website logins) and type it to go on.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { aadFor, isMacKeyText, keyCode, seal } from '../server/sealed.ts';
import { checkSigned } from '../server/macguardsig.ts';
import { parseCard, parseCardList, parseList, sameVaultName, slugOf, type CardMeta, type ItemMeta } from '../server/onepass.ts';
import { type ManagerId, decodeToken, encodeToken, isManagerId, labelOf, managerFor } from '../server/pwmanagers.ts';

type Want = { tier: 'free' | 'request' | 'item'; account: string; vault: string; manager: ManagerId };
const argv = process.argv.slice(2);
const wants: Want[] = [];
let expires = '';
let server = '';
let prefix = 'Taskdesk';
let dry = false;
let trustCode = false;
let noMac = false;
let reindex = false;
let phoneOnly = false;
let manager: ManagerId = 'onepassword';
let keyFile = '';
let localKdbx = '';
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const val = () => {
    const v = argv[++i];
    if (v === undefined) fail(`${a} needs a value.`);
    return v;
  };
  if (a === '--free' || a === '--request' || a === '--item') {
    const v = val();
    // The vault is after the last colon (a Bitwarden server or a file path has none of its own at the end).
    const at = manager === 'onepassword' ? v.indexOf(':') : v.lastIndexOf(':');
    if (at < 1 || at === v.length - 1) fail(`${a} "${v}": write it as "<account>:<vault>".`);
    if (a === '--item' && manager !== 'onepassword') fail(`--item is 1Password only (${labelOf(manager)} vaults are free or on request).`);
    wants.push({ tier: a === '--free' ? 'free' : a === '--item' ? 'item' : 'request', account: v.slice(0, at).trim(), vault: v.slice(at + 1).trim(), manager });
  } else if (a === '--manager') {
    const m = val();
    if (!isManagerId(m)) fail(`--manager ${m}: onepassword, bitwarden or keepassxc.`);
    manager = m;
  } else if (a === '--key-file') keyFile = val();
  else if (a === '--local-kdbx') localKdbx = val();
  else if (a === '--expires-in') expires = val();
  else if (a === '--server') server = val();
  else if (a === '--name-prefix') prefix = val();
  else if (a === '--dry-run') dry = true;
  else if (a === '--trust-code') trustCode = true;
  else if (a === '--no-mac') noMac = true;
  else if (a === '--reindex') reindex = true;
  else if (a === '--phone') phoneOnly = true;
  else if (a === '-h' || a === '--help') {
    const lines = fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1);
    console.log(lines.slice(0, lines.findIndex((l) => !l.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    process.exit(0);
  } else fail(`Unknown option ${a} (--help).`);
}
if (!wants.length) fail('Name at least one vault: --free "<account>:<vault>" or --request "<account>:<vault>" (--help).');

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

/** Reads a line without echoing it (a key or a password never shows on the screen or in the shell history). */
async function hidden(question: string): Promise<string> {
  if (!process.stdin.isTTY) fail('Run this in a terminal: it asks for keys in hidden prompts.');
  process.stdout.write(question);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  let s = '';
  return new Promise((resolve) => {
    const on = (b: Buffer) => {
      for (const ch of b.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off('data', on);
          process.stdout.write('\n');
          return resolve(s);
        }
        if (ch === '\u0003') (process.stdin.setRawMode(false), process.exit(130));
        if (ch === '\u007f') s = s.slice(0, -1);
        else s += ch;
      }
    };
    process.stdin.on('data', on);
  });
}

/** A Bitwarden or KeePassXC token (pwmanagers.ts), from hidden prompts. */
async function otherToken(w: Want): Promise<string> {
  if (w.manager === 'bitwarden') {
    const host = w.account.replace(/^https:\/\//, '').replace(/\/+$/, '');
    console.log('  Bitwarden › Settings › Security › Keys › View API key. Give agents an account (or an organization member) of their own when the scope matters: an API key reads the whole account, the vault is a filter Taskdesk applies.');
    const clientId = (await hidden('  client_id: ')).trim();
    const clientSecret = (await hidden('  client_secret: ')).trim();
    const password = await hidden('  master password: ');
    return encodeToken('bitwarden', { server: `https://${host}`, clientId, clientSecret, password });
  }
  const password = await hidden(`  password of ${w.account}${keyFile ? ' (empty: key file only)' : ''}: `);
  return encodeToken('keepassxc', { file: w.account, password, ...(keyFile ? { keyFile } : {}) });
}

if (!server) {
  try {
    server = JSON.parse(fs.readFileSync(path.join(os.homedir(), 'Library/Application Support/Taskdesk/server.json'), 'utf8')).url as string;
  } catch {
    fail('No Taskdesk server saved in the app: pass --server https://<your server>.');
  }
}
server = server.replace(/\/+$/, '');
if (!/^https:\/\//.test(server)) fail(`The server must be https (${server}).`);

async function api(method: 'GET' | 'POST', p: string, body?: unknown): Promise<Record<string, any>> {
  const r = await fetch(`${server}${p}`, { method, headers: { 'x-taskdesk': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const t = await r.text();
  let j: Record<string, any> = {};
  try {
    j = JSON.parse(t);
  } catch {
    // below
  }
  if (!r.ok) throw new Error(`${p}: ${r.status} ${j.error ?? t.slice(0, 200)}`);
  return j;
}

/** op with the desktop app's sign-in; stdout into memory only, stderr (prompts, errors) to the terminal. */
function op(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn('op', args, { stdio: ['inherit', 'pipe', 'inherit'] });
    let out = '';
    p.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
    p.on('error', (e) => reject(new Error(`op: ${e.message} (install the 1Password CLI: brew install 1password-cli)`)));
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`op ${args.slice(0, 2).join(' ')} failed (exit ${code})`))));
  });
}

const status = await api('GET', '/api/site-logins');
if (!status.available) fail('This Taskdesk has no website logins (server mode only).');
const person: string = status.person ?? '';
let phoneKey: string | null = null;
// On-request vaults need the iPhone key; item vaults work on this Mac alone (no iPhone at all). A paired iPhone gets
// its copy of an item vault's token right away here, or later from this Mac by itself (companion mode, items-share).
const k0 = status.key as { publicKey: string } | null;
if ((wants.some((w) => w.tier === 'request') || (k0 && wants.some((w) => w.tier === 'item'))) && !reindex) {
  const k = status.key as { publicKey: string; text: string | null; signature: string | null; code: string } | null;
  if (!k) fail('No iPhone key on the server yet: on the iPhone, Settings › Passwords and keys › Your devices › Website logins › Set up. Then run this again.');
  let trusted: string | undefined;
  try {
    trusted = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.taskdesk', 'mac-guard.json'), 'utf8')).key;
  } catch {
    // no Mac guard
  }
  let checked = false;
  if (trusted && k.text && k.signature && checkSigned(trusted, k.text, k.signature)) {
    const p = JSON.parse(k.text) as { v?: number; kind?: string; key?: string };
    checked = p.v === 1 && p.kind === 'logins-key' && p.key === k.publicKey;
  }
  if (checked) console.log(`iPhone key ${keyCode(k.publicKey)}: signed by the iPhone this Mac trusts (Mac guard).`);
  else {
    // This Mac trusts a paired iPhone: a key it did not sign is refused unless the person insists (a new iPhone).
    if (trusted && !trustCode) fail('The iPhone key on the server is not signed by the iPhone this Mac trusts (Mac guard). Nothing was sealed. If you set up a new iPhone, pair it with the Mac first, or run again with --trust-code and compare the code by hand.');
    console.log(`iPhone key code: ${keyCode(k.publicKey)}. Compare it with the iPhone (Settings › Passwords and keys › Your devices › Website logins).`);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const typed = (await rl.question('Type the code the iPhone shows (XXXX-XXXX-XXXX-XXXX): ')).trim().toUpperCase();
    rl.close();
    if (typed !== keyCode(k.publicKey)) fail('The codes differ: nothing was sealed. Do not go on; the server may not hand out the real iPhone key.');
  }
  phoneKey = k.publicKey;
}

// The Mac's key: only this Mac's own Secure Enclave key, signed by the iPhone this Mac trusts.
let macKey: string | null = null;
const mac = status.mac as { publicKey: string; text: string | null; signature: string | null; code: string } | null;
if (wants.some((w) => w.tier === 'request') && mac && !noMac && !reindex) {
  let local: string | null = null;
  try {
    const helper = path.join(os.homedir(), '.taskdesk', 'bin', 'taskdesk-logins');
    const out = await new Promise<string>((resolve) => {
      const p = spawn(helper, ['pubkey', '--file', path.join(os.homedir(), '.taskdesk', 'logins-key.json')], { stdio: ['ignore', 'pipe', 'ignore'] });
      let o = '';
      p.stdout.on('data', (d: Buffer) => (o += d.toString()));
      p.on('error', () => resolve(''));
      p.on('close', () => resolve(o));
    });
    local = (JSON.parse(out.trim() || '{}') as { publicKey?: string | null }).publicKey ?? null;
  } catch {
    local = null;
  }
  let trusted: string | undefined;
  try {
    trusted = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.taskdesk', 'mac-guard.json'), 'utf8')).key;
  } catch {
    // no Mac guard
  }
  const signed = !!(trusted && mac.text && mac.signature && checkSigned(trusted, mac.text, mac.signature) && isMacKeyText(mac.text, mac.publicKey));
  if (local !== mac.publicKey) console.log(`Mac key ${mac.code} on the server is not this Mac's own key: sealing to the iPhone only (run this on the paired Mac, or pair the iPhone with this Mac again: phone app › Settings › Your computer).`);
  else if (!signed && !trustCode) console.log(`Mac key ${mac.code}: not signed by the iPhone this Mac trusts (Mac guard): sealing to the iPhone only (--trust-code to use it anyway).`);
  else {
    macKey = mac.publicKey;
    console.log(`Mac key ${mac.code}: this Mac's Secure Enclave key${signed ? ', signed by the iPhone' : ''}. On-request logins can be approved here with Touch ID too.`);
  }
}

const { putToken, tokenForSetup } = await import('../server/macitemlogins.ts');
for (const w of wants.filter((x) => x.tier === 'item')) {
  console.log(`\n${w.vault} (${w.account}): one item per approval (this Mac and the iPhone read and write it themselves)`);
  if (dry) continue;
  let token: string;
  if (phoneOnly) {
    // Only hand this Mac's existing token to the iPhone (no new service account).
    const t = await tokenForSetup(w.vault, w.account);
    if (!t) fail(`  this Mac has no token for ${w.vault}: run the setup without --phone for it.`);
    token = t;
  } else {
    // A vault of the same name in another tier goes first (its token on the server, or its sealed token).
    const had = (status.vaults as { slug: string; name: string; tier: string }[] | undefined)?.find((v) => v.slug === slugOf(w.vault) && v.tier !== 'item');
    // Another vault whose name only gives the same id (every name in Cyrillic, Japanese, … gives "vault"): never removed.
    if (had && !sameVaultName(had.name, w.vault)) fail(`  "${had.name}" is set up already with the same id as "${w.vault}" (${had.slug}). Rename one of them in 1Password, or remove "${had.name}" first, then run this again.`);
    if (had) (await api('POST', '/api/site-logins/remove', { slug: had.slug, keepOnComputer: true }), console.log(`  removed the ${had.tier} vault of the same name on the server`));
    const name = `${prefix} ${person || os.userInfo().username} ${w.vault}`.slice(0, 60);
    token = (await op(['service-account', 'create', name, '--vault', `${w.vault}:read_items,write_items`, '--raw', '--account', w.account, ...(expires ? ['--expires-in', expires] : [])])).trim();
    if (!token.startsWith('ops_')) fail('  op did not return a service-account token: nothing was kept.');
    await putToken({ name: w.vault, account: w.account, token, role: 'item' });
    console.log(`  service account "${name}" made (read + write, this vault only${expires ? `, expires in ${expires}` : ''}); its token is in this Mac's Keychain. The Mac lists the vault for agents within 3 minutes.`);
  }
  // The same token for the iPhone, sealed to its Secure Enclave key: the phone reads and writes on its own then.
  if (!phoneKey) {
    if (phoneOnly) fail('  no iPhone key on the server: nothing to hand over.');
    console.log('  no iPhone yet: this Mac reads and writes it alone (a paired iPhone gets its copy from this Mac by itself)');
    continue;
  }
  await api('POST', '/api/site-logins/phone-token', { name: w.vault, account: w.account, sealed: seal(phoneKey, token, aadFor('keep', person, slugOf(w.vault))) });
  console.log('  the iPhone can read and change it now too (sealed to its key; only the iPhone opens it, after Face ID)');
}
for (const w of wants.filter((x) => x.tier !== 'item' && x.manager !== 'onepassword')) {
  console.log(`\n${w.vault} (${labelOf(w.manager)}, ${w.account}): ${w.tier === 'free' ? 'free' : 'on request'}`);
  if (reindex && w.tier === 'free') {
    console.log('  the server reads a free vault again by itself (every few minutes when agents use it)');
    continue;
  }
  if (dry && !reindex) continue;
  const token = await otherToken(w);
  if (w.tier === 'free') {
    // The server checks the token by reading the vault; its list (no secrets) is the index.
    const r = await api('POST', '/api/site-logins/vault', { name: w.vault, account: w.account, tier: 'free', manager: w.manager, token });
    console.log(`  on the server: ${r.vault?.name} (free, ${labelOf(w.manager)}, ${r.vault?.items ?? '?'} logins)`);
    continue;
  }
  // On request: the server never reads it, so the list comes from here: Bitwarden with bw on this Mac, KeePassXC from
  // a local copy of the database. Only titles and websites leave this Mac (no usernames, no secrets).
  const local = w.manager === 'keepassxc' ? (localKdbx ? encodeToken('keepassxc', { file: localKdbx, password: decodeToken(token, 'keepassxc')?.password ?? '', ...(keyFile ? { keyFile } : {}) }) : '') : token;
  if (!local) fail('  an on-request KeePassXC vault needs a copy of the database on this Mac to list it: --local-kdbx <path>.');
  const m = await managerFor(w.manager);
  const index: ItemMeta[] = (await m.listItems(local, w.vault)).map(({ id, title, hosts }) => ({ id, title, hosts }));
  const cards: CardMeta[] = await m.listCards(local, w.vault);
  console.log(`  ${index.length} login items with a website, ${cards.length} credit card${cards.length === 1 ? '' : 's'}`);
  if (dry) continue;
  if (reindex) {
    const r = await api('POST', '/api/site-logins/index', { name: w.vault, index, cards });
    console.log(`  on the server: ${r.vault?.name} (${r.vault?.items ?? '?'} logins, ${r.vault?.cards ?? 0} cards)`);
    continue;
  }
  const aad = aadFor('release', person, slugOf(w.vault));
  const body = { name: w.vault, account: w.account, tier: 'request', manager: w.manager, sealed: seal(phoneKey!, token, aad), ...(macKey ? { sealedMac: seal(macKey, token, aad) } : {}), tokenHash: createHash('sha256').update(token, 'utf8').digest('hex'), index, cards };
  const r = await api('POST', '/api/site-logins/vault', body);
  console.log(`  on the server: ${r.vault?.name} (on request, ${labelOf(w.manager)}, sealed to the iPhone${macKey ? ' and this Mac' : ''}, ${r.vault?.items ?? '?'} logins)`);
}
for (const w of wants.filter((x) => x.tier !== 'item' && x.manager === 'onepassword')) {
  console.log(`\n${w.vault} (${w.account}): ${w.tier === 'free' ? 'free' : 'on request'}`);
  // The items without secrets (titles, URLs; usernames only for free vaults): what agents can ask for by name.
  const index: ItemMeta[] = parseList(await op(['item', 'list', '--vault', w.vault, '--categories', 'Login', '--format', 'json', '--account', w.account])).map((m) => (w.tier === 'free' ? m : { id: m.id, title: m.title, hosts: m.hosts }));
  console.log(`  ${index.length} login items with a website`);
  // Credit cards: title, the last 4 digits and the expiry only. Read here with the person's own 1Password (the number
  // stays in this process for the moment it takes to cut it to 4 digits); never the number or the code to the server.
  const cards: CardMeta[] = [];
  for (const c of parseCardList(await op(['item', 'list', '--vault', w.vault, '--categories', 'Credit Card', '--format', 'json', '--account', w.account]))) {
    const { meta } = parseCard(await op(['item', 'get', c.id, '--vault', w.vault, '--format', 'json', '--reveal', '--account', w.account]));
    if (meta) cards.push(meta);
  }
  console.log(`  ${cards.length} credit card${cards.length === 1 ? '' : 's'}${cards.length ? `: ${cards.map((c) => `${c.title} •••• ${c.last4}`).join(', ')}` : ''}${cards.length && w.tier === 'free' ? ' (cards fill only from on-request vaults)' : ''}`);
  if (dry) continue;
  if (reindex) {
    const r = await api('POST', '/api/site-logins/index', { name: w.vault, index, cards });
    console.log(`  on the server: ${r.vault?.name} (${r.vault?.items ?? '?'} logins, ${r.vault?.cards ?? 0} cards)`);
    continue;
  }
  const name = `${prefix} ${person || os.userInfo().username} ${w.vault}`.slice(0, 60);
  const token = (await op(['service-account', 'create', name, '--vault', `${w.vault}:read_items`, '--raw', '--account', w.account, ...(expires ? ['--expires-in', expires] : [])])).trim();
  if (!token.startsWith('ops_')) fail('  op did not return a service-account token: nothing was sent.');
  console.log(`  service account "${name}" made (read only, this vault only${expires ? `, expires in ${expires}` : ''})`);
  const body = w.tier === 'free' ? { name: w.vault, account: w.account, tier: 'free', token, index, cards } : { name: w.vault, account: w.account, tier: 'request', sealed: seal(phoneKey!, token, aadFor('release', person, slugOf(w.vault))), ...(macKey ? { sealedMac: seal(macKey, token, aadFor('release', person, slugOf(w.vault))) } : {}), tokenHash: createHash('sha256').update(token, 'utf8').digest('hex'), index, cards };
  const r = await api('POST', '/api/site-logins/vault', body);
  if (w.tier === 'free') {
    // Changes the person approves (login_change) run on this Mac with a token of its own.
    const rw = (await op(['service-account', 'create', `${name} Mac`.slice(0, 60), '--vault', `${w.vault}:read_items,write_items`, '--raw', '--account', w.account, ...(expires ? ['--expires-in', expires] : [])])).trim();
    if (rw.startsWith('ops_')) (await putToken({ name: w.vault, account: w.account, token: rw, role: 'free' }), console.log('  a read + write token for approved changes is in this Mac\'s Keychain'));
  }
  console.log(`  on the server: ${r.vault?.name} (${r.vault?.tier === 'free' ? 'free' : `on request, sealed to the iPhone${macKey ? ' and this Mac' : ''}`}, ${r.vault?.items ?? '?'} logins)`);
}
console.log(dry ? '\nDry run: nothing was made.' : '\nDone. Agents can now use login_fill in the server browser (and propose changes with login_change).');
