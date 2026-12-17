// Setting up a new Taskdesk server without SSH (docs/deploy.md, "Without SSH"): the pure parts shared by the desktop
// app (electron/main.cjs, setupwatch.cjs, the tour's wizard) and the website's /setup page (taskdeskdev/website copies this
// file to /setup/setupclaim.js; in a browser it is window.TaskdeskSetup). No Electron, no Node-only modules: crypto is
// WebCrypto (globalThis.crypto), which Node 22, Electron and every browser have.
//
// The claim token `tdc1_<id>_<key>` is made on the person's side (this module's makeToken: the website's /setup page or
// the desktop app) and goes into the server's user data as TASKDESK_CLAIM. key = 32 random bytes; id = the first 16
// bytes of SHA-256(write) (below), so the relay can check on the very first PUT that the writer knows the key and nobody
// can take an id before the server. Both base64url (fixed lengths 22 and 43, so the `_` base64url may hold never makes
// the split ambiguous).
// The server (scripts/server/setup-report.mjs) seals its setup state and PUTs it to the setup relay (setup-relay/) under
// the id; the person's side GETs and opens it. The relay never sees the key:
//   aesKey = HKDF-SHA256(ikm = key, salt = "taskdesk-setup/v1", info = "seal"), 32 bytes
//   write  = base64url(HKDF-SHA256(ikm = key, salt = "taskdesk-setup/v1", info = "write"), 32 bytes): the bearer secret
//            for PUT and DELETE (the relay keeps only its SHA-256, set by the first PUT)
//   sealed = base64url(nonce 12 + AES-256-GCM(aesKey, nonce, JSON, AAD "taskdesk-setup/v1") + tag 16)
// The JSON carries the id again (open() checks it, so a blob cannot be moved to another id) and a growing seq.
// Tests: setupclaim.test.cjs, with the vectors of setupclaim.cases.json that the server's reporter seals.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TaskdeskSetup = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const PREFIX = 'tdc1';
  const AAD = 'taskdesk-setup/v1';
  /** The Taskdesk team's setup relay (setup-relay/README.md). A server can use another with TASKDESK_SETUP_RELAY. */
  const RELAY = 'https://setup-relay.taskdesk.dev/api/taskdesk-setup/v1';
  const WATCH_PAGE = 'https://taskdesk.dev/setup/';
  const INSTALL_URL = 'https://taskdesk.dev/install.sh';
  /** How long a claim lives (the relay deletes it then too). */
  const CLAIM_HOURS = 48;
  const TOKEN_RE = /tdc1_([A-Za-z0-9_-]{22})_([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/;

  const subtle = () => {
    const c = globalThis.crypto;
    if (!c || !c.subtle) throw new Error('This browser has no WebCrypto (open the page over https).');
    return c.subtle;
  };
  const utf8 = (s) => new TextEncoder().encode(s);

  function b64url(bytes) {
    let s = '';
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function unb64url(text) {
    const s = String(text).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /** The token's id from its write secret: base64url of the first 16 bytes of SHA-256(write). The relay checks it too. */
  async function idOf(write) {
    return b64url(new Uint8Array(await subtle().digest('SHA-256', utf8(write))).slice(0, 16));
  }

  /** A fresh claim token (async: the id comes from the key). `random(n)` gives n random bytes (tests pass their own). */
  async function makeToken(random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))) {
    const key = random(32);
    const { write } = await deriveKeys(key);
    return `${PREFIX}_${await idOf(write)}_${b64url(key)}`;
  }

  /**
   * The token in a text the person pasted: the bare token, the website's watch link (#tdc1_…), a taskdesk://setup?c=…
   * link or a line of user data (TASKDESK_CLAIM=tdc1_…). Throws with a sentence for the person when there is none.
   */
  function parseToken(text) {
    const m = TOKEN_RE.exec(String(text || ''));
    if (!m) throw new Error('This is not a setup token. It starts with tdc1_ and is 71 characters long.');
    const key = unb64url(m[2]);
    const id = unb64url(m[1]);
    if (key.length !== 32 || id.length !== 16) throw new Error('The setup token is damaged. Copy it again.');
    return { token: m[0], id: m[1], key };
  }

  /**
   * The AES key and the write secret from the token's key (see the top of this file). With `id` it also checks that the
   * id belongs to the key (a token whose id was changed by hand is refused).
   */
  async function deriveKeys(key, id) {
    const s = subtle();
    const ikm = await s.importKey('raw', key, 'HKDF', false, ['deriveBits']);
    const bits = (info) => s.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: utf8(AAD), info: utf8(info) }, ikm, 256);
    const aesRaw = new Uint8Array(await bits('seal'));
    const write = b64url(new Uint8Array(await bits('write')));
    const aes = await s.importKey('raw', aesRaw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    if (id !== undefined && (await idOf(write)) !== id) throw new Error('The setup token is damaged. Copy it again.');
    return { aes, write };
  }

  /** Seal a state (the server does this in setup-report.mjs with node:crypto; here for tests and the vectors). */
  async function seal(state, keys, nonce = globalThis.crypto.getRandomValues(new Uint8Array(12))) {
    const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: nonce, additionalData: utf8(AAD), tagLength: 128 }, keys.aes, utf8(JSON.stringify(state))));
    const out = new Uint8Array(12 + ct.length);
    out.set(nonce, 0);
    out.set(ct, 12);
    return b64url(out);
  }

  /** Open a sealed state. Throws when it was not sealed with this token's key or belongs to another id. */
  async function open(sealed, keys, id) {
    let raw;
    try {
      raw = unb64url(sealed);
    } catch {
      throw new Error('The setup relay sent something unreadable.');
    }
    if (raw.length < 12 + 16 + 2) throw new Error('The setup relay sent something unreadable.');
    let plain;
    try {
      plain = await subtle().decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: utf8(AAD), tagLength: 128 }, keys.aes, raw.slice(12));
    } catch {
      throw new Error('The server’s report does not open with this setup token.');
    }
    const state = JSON.parse(new TextDecoder().decode(plain));
    if (!state || state.v !== 1 || (id && state.id !== id)) throw new Error('The server’s report belongs to another setup token.');
    return state;
  }

  /** The host of an invite link's control server (taskdesk://join?control=https://<host>&…), '' when it has none. */
  function joinHost(code) {
    const m = /^taskdesk:\/\/join\?(.*)$/i.exec(String(code || '').trim());
    if (!m) return '';
    try {
      const u = new URL(new URLSearchParams(m[1]).get('control') || '');
      return u.protocol === 'https:' ? u.host.toLowerCase() : '';
    } catch {
      return '';
    }
  }

  /**
   * Follows one setup's reports, for the desktop app's watcher and the website's page alike. Anyone with the token can
   * write a report (the server, but also whoever read the user data), so it trusts as little as it can:
   * - seq must grow: an older report sent again is ignored;
   * - the server's network host and IP are pinned from the report that first names them; only the installer's default
   *   sslip.io to nip.io fallback for the same IP may change the host; another change ends the watch ('tampered');
   * - an invite link counts only when its control host is the pinned network host (viewOf);
   * - a 404 after any report means the setup is over (the server deleted it after the join, or it expired): 'gone',
   *   and nothing that comes after it is shown or joined;
   * - joined and expired end it too.
   * `ended` is then set and every later report is ignored; the caller stops polling and forgets the token.
   * `expect.ip`: the server's IPv4 known before any report (the desktop app's Create my server has it from the provider's
   * API), pinned from the start, so even the first report must name it.
   */
  function createTracker(expect = {}) {
    let state = null;
    let seq = -Infinity;
    let seen = false;
    let ended = '';
    const pin = { meshHost: '', ip: /^\d{1,3}(\.\d{1,3}){3}$/.test(String(expect.ip || '')) ? String(expect.ip) : '' };
    return {
      get state() {
        return state;
      },
      get pin() {
        return { ...pin };
      },
      get ended() {
        return ended;
      },
      /** A report the relay gave, already opened. False when it is refused (not newer, or another server). */
      report(next) {
        if (ended || !next || typeof next !== 'object') return false;
        const n = Number(next.seq);
        if (!Number.isFinite(n) || n <= seq) return false;
        const srv = next.server || {};
        for (const k of ['meshHost', 'ip']) {
          const v = String(srv[k] || '').toLowerCase();
          if (!v) continue;
          if (!pin[k]) pin[k] = v;
          else if (pin[k] !== v) {
            if (k === 'meshHost' && pin.ip && pin.meshHost === `${pin.ip.replace(/\./g, '-')}.sslip.io` && v === `${pin.ip}.nip.io` && String(srv.ip || '').toLowerCase() === pin.ip) {
              pin.meshHost = v;
              continue;
            }
            ended = 'tampered';
            return false;
          }
        }
        seq = n;
        seen = true;
        state = next;
        if (next.joined) ended = 'joined';
        else if (next.expired) ended = 'expired';
        else if (next.noReport) ended = 'noreport';
        return true;
      },
      /** The relay has no report (404): before the first report that means "not yet", after one the setup is over. */
      gone() {
        if (seen && !ended) ended = 'gone';
        return Boolean(ended);
      },
      view(opts = {}) {
        return viewOf(state, { ...opts, pin, ended });
      },
    };
  }

  /** The steps the server reports, in order (scripts/server/setup-report.mjs has the same ids). */
  const STEPS = [
    { id: 'start', label: 'The server started' },
    { id: 'code', label: 'Taskdesk’s code' },
    { id: 'install', label: 'Install (10 to 15 minutes)' },
    { id: 'network', label: 'The Taskdesk network and its certificate' },
    { id: 'person', label: 'You, the first person' },
    { id: 'harden', label: 'Firewall and automatic updates' },
    { id: 'join', label: 'Your invite link' },
  ];

  /**
   * What to open in the cloud provider's firewall, per provider (the server guesses its provider, setup-report.mjs
   * guessProvider). The Taskdesk network needs 443/tcp (Headscale, Let's Encrypt), 8444/tcp (connector sign-ins coming back,
   * server/signinreturn.ts), 3478/udp (STUN) and 41642/udp (direct connections); ufw on the server is opened by mesh.sh itself.
   */
  const PORTS = '443/tcp, 8444/tcp, 3478/udp and 41642/udp';
  const PROVIDERS = {
    hostinger: { name: 'Hostinger', fix: 'In hPanel open VPS › your server › Security › Firewall. Add four Accept rules from any source: TCP 443, TCP 8444, UDP 3478 and UDP 41642, then sync the firewall to this server (or turn the firewall off for it).' },
    aws: { name: 'AWS', fix: 'In the EC2 console open Instances › this instance › Security › its security group › Edit inbound rules. Add HTTPS (TCP 443), Custom TCP 8444, Custom UDP 3478 and Custom UDP 41642, each from 0.0.0.0/0 and ::/0. On Lightsail: the instance › Networking › IPv4 (and IPv6) firewall, add TCP 443, TCP 8444, UDP 3478 and UDP 41642.' },
    gcp: { name: 'Google Cloud', fix: 'In VPC network › Firewall create a rule: direction Ingress, targets "All instances in the network" (or this VM’s network tag), source 0.0.0.0/0, protocols tcp:443, tcp:8444, udp:3478 and udp:41642. Or: gcloud compute firewall-rules create taskdesk --allow=tcp:443,tcp:8444,udp:3478,udp:41642 --source-ranges=0.0.0.0/0' },
    azure: { name: 'Microsoft Azure', fix: 'Open the virtual machine › Networking › Network settings › Create port rule › Inbound port rule. Add TCP 443, TCP 8444, UDP 3478 and UDP 41642 from Any.' },
    hetzner: { name: 'Hetzner', fix: 'In the Hetzner Cloud Console open Firewalls › the firewall on this server › Rules › Inbound. Add TCP 443, TCP 8444, UDP 3478 and UDP 41642 from Any IPv4 and Any IPv6 (or remove the firewall from this server).' },
    contabo: { name: 'Contabo', fix: 'Contabo puts no firewall in front of a server unless you added one: in the Customer Control Panel open Firewall, and allow TCP 443, TCP 8444, UDP 3478 and UDP 41642 inbound in the rule set of this server (or unassign it).' },
    ovh: { name: 'OVHcloud', fix: 'In the OVHcloud Control Panel open Network › Public IP addresses › this server’s IP › … › Configure the Edge Network Firewall, and allow TCP 443, TCP 8444, UDP 3478 and UDP 41642 (or turn it off). On Public Cloud: the instance’s security group needs the same inbound rules.' },
    scaleway: { name: 'Scaleway', fix: 'In the Scaleway console open Instances › Security groups › the group of this instance. Add inbound Accept rules for TCP 443, TCP 8444, UDP 3478 and UDP 41642 (or set its default inbound policy to Accept).' },
    ionos: { name: 'IONOS', fix: 'IONOS Cloud: in the Data Center Designer select the server’s network card › Firewall, turn it on with inbound rules for TCP 443, TCP 8444, UDP 3478 and UDP 41642 (or turn it off). IONOS VPS: Network › Firewall Policies › the policy of this server, add the same four rules.' },
    upcloud: { name: 'UpCloud', fix: 'In the UpCloud Hub open the server › Firewall. Add inbound Accept rules for TCP 443, TCP 8444, UDP 3478 and UDP 41642 (or turn the firewall off for this server).' },
    vultr: { name: 'Vultr', fix: 'In the Vultr portal open Network › Firewall › the group linked to this instance. Add IPv4 and IPv6 rules: TCP 443, TCP 8444, UDP 3478 and UDP 41642 from anywhere.' },
    digitalocean: { name: 'DigitalOcean', fix: 'In the DigitalOcean control panel open Networking › Firewalls › the firewall on this Droplet › Inbound Rules. Add HTTPS (TCP 443), Custom TCP 8444, Custom UDP 3478 and Custom UDP 41642 from All IPv4 and All IPv6.' },
    linode: { name: 'Akamai (Linode)', fix: 'In Cloud Manager open Firewalls › the firewall on this Linode › Inbound Rules. Add Accept rules for TCP 443, TCP 8444, UDP 3478 and UDP 41642 from all IPv4 and IPv6.' },
    other: { name: 'your provider', fix: `Your provider’s firewall in front of the machine (often called a security group or cloud firewall) must let in ${PORTS} from anywhere. The firewall on the server itself is already open.` },
  };
  const providerOf = (id) => PROVIDERS[id] || PROVIDERS.other;

  /**
   * Where to create the server, for the desktop app's tour (web/ServerWizard.tsx), from the website's get-started page
   * (taskdeskdev/website get-started.html: create links, sizes and where the user data goes), so the two can share this
   * list later. In this order; the first is preselected; `more`: behind "More providers". Each: where it runs (in world
   * terms), its public VPS page where a new person signs up or buys (not a console that only signs in), `field` where the user data goes, `plan` (only where the website names one), `kind` what to
   * paste: cloud-config, the script (fields that take only a script) or the script's one line in the server's browser
   * terminal (no user-data field), and `fw` the key of its firewall fix in PROVIDERS when a provider firewall is in front.
   */
  const SIZE = '4 vCPU and 8 GB memory';
  const CREATE = [
    { id: 'digitalocean', name: 'DigitalOcean', where: 'North America, Europe, Asia and Australia', url: 'https://www.digitalocean.com/products/droplets', kind: 'cloud', field: 'Additional Options › Startup scripts', plan: 's-4vcpu-8gb' },
    { id: 'vultr', name: 'Vultr', where: 'Data centers worldwide', url: 'https://www.vultr.com/products/cloud-compute/', kind: 'cloud', field: 'Cloud-init user data', plan: '' },
    { id: 'linode', name: 'Akamai (Linode)', where: 'Data centers worldwide', url: 'https://www.akamai.com/products/cpu', kind: 'cloud', field: 'Add user data', plan: 'Linode 8 GB' },
    { id: 'lightsail', name: 'AWS Lightsail', where: 'AWS regions worldwide', url: 'https://aws.amazon.com/lightsail/', kind: 'bash', field: 'Add launch script', plan: '', fw: 'aws' },
    { id: 'ec2', name: 'AWS EC2', where: 'AWS regions worldwide', url: 'https://aws.amazon.com/ec2/', kind: 'cloud', field: 'Advanced details › User data', plan: 't3.large', fw: 'aws', more: true },
    { id: 'gcp', name: 'Google Cloud', where: 'Google Cloud regions worldwide', url: 'https://cloud.google.com/products/compute', kind: 'cloud', field: 'Advanced › Management › Metadata, key user-data', plan: 'e2-standard-4', fw: 'gcp', more: true },
    { id: 'hetzner', name: 'Hetzner', where: 'US, Europe and Singapore', url: 'https://www.hetzner.com/cloud/', kind: 'cloud', field: 'Add server › Cloud config', plan: 'CX33', more: true },
    { id: 'scaleway', name: 'Scaleway', where: 'Paris, Amsterdam and Warsaw', url: 'https://www.scaleway.com/en/virtual-instances/', kind: 'cloud', field: 'Create instance › Cloud-init', plan: '', more: true },
    { id: 'ovh', name: 'OVHcloud', where: 'North America, Europe and Asia-Pacific', url: 'https://www.ovhcloud.com/en/public-cloud/', kind: 'cloud', field: 'Public Cloud › Create an instance › Post-installation script', plan: '', more: true },
    { id: 'ionos', name: 'IONOS Cloud', where: 'US and Europe', url: 'https://www.ionos.com/cloud/cloud-servers', kind: 'cloud', field: 'the server’s volume › Cloud-Init user data', plan: '', more: true },
    { id: 'upcloud', name: 'UpCloud', where: 'US, Europe, Asia and Australia', url: 'https://upcloud.com/products/cloud-servers/', kind: 'bash', field: 'Initialization script', plan: '', more: true },
    { id: 'hostinger', name: 'Hostinger', where: 'US, Europe, Asia and South America', url: 'https://www.hostinger.com/vps-hosting', kind: 'line', field: '', plan: '', more: true },
    { id: 'contabo', name: 'Contabo', where: 'US, Europe, Asia and Australia', url: 'https://contabo.com/en/vps/', kind: 'line', field: '', plan: '', more: true },
    { id: 'other', name: 'Other provider', where: 'Any Ubuntu 24.04 machine', url: '', kind: 'cloud', field: 'its “user data”, “cloud-init” or “startup script” field', plan: '', more: true },
  ];
  const createOf = (id) => CREATE.find((x) => x.id === id) || CREATE[CREATE.length - 1];
  /** English with its {marks} filled: createSteps' words when no translator is passed (the website). */
  const english = (key, vars) => String(key).replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m));

  /**
   * The provider's 3 or 4 short steps, from its facts above. `L`: the desktop app's translator (electron/i18n.cjs t),
   * so the tour shows them in the person's language; the provider's own field names and plans stay as its console
   * shows them.
   */
  function createSteps(id, L = english) {
    const p = createOf(id);
    const steps = [
      p.prefilled
        ? L('The page has Ubuntu 24.04 and {plan} picked already. Choose a region near you.', { plan: p.plan })
        : L('Pick Ubuntu 24.04, {size}, and a region near you.', { size: p.plan ? `${p.plan} (${L(SIZE)})` : L(SIZE) }),
    ];
    if (p.kind === 'line') {
      steps.push(L('Create the server with a password, or your SSH key if you have one.'));
      steps.push(L('Once it runs, open the server’s browser terminal (console) and paste the one line there (it is on your clipboard).'));
    } else {
      if (p.id === 'other') steps.push(L('Paste the user data into its “user data”, “cloud-init” or “startup script” field (it is on your clipboard).'));
      else if (p.kind === 'bash') steps.push(L('{field}: paste the script (it is on your clipboard).', { field: p.field }));
      else steps.push(L('{field}: paste the user data (it is on your clipboard).', { field: p.field }));
      steps.push(L('Pick a password, or your SSH key if you have one, then create the server. You never need to sign in to it.'));
    }
    if (p.fw) steps.push(L('Its firewall must let in {ports}: {name}’s fix shows here if the check finds them closed.', { ports: L(PORTS), name: PROVIDERS[p.fw].name }));
    else if (p.id === 'other') steps.push(L('A firewall in front of it must let in {ports} from anywhere.', { ports: L(PORTS) }));
    return steps;
  }

  /** What to paste for a provider: the cloud-config, the script, or the script's one line (a browser terminal). */
  function pasteFor(token, id, channel = '') {
    const p = createOf(id);
    if (p.kind === 'cloud') return userData(token, 'cloud', channel);
    const script = userData(token, 'bash', channel);
    return p.kind === 'bash' ? script : oneLine(token, channel);
  }
  /** The script's one line, for a server's browser terminal (Hostinger VPS, Contabo: no user-data field). */
  const oneLine = (token, channel = '') => `curl -fsSL ${INSTALL_URL} | sudo TASKDESK_NETWORK=mesh ${channelEnv(channel)}TASKDESK_CLAIM=${parseToken(token).token} bash`;
  /**
   * The update channel the new server installs and follows (scripts/update-channel.sh): the desktop app's own, so a beta
   * app makes a beta server (#1104). Only stable, beta or edge (`trunk` is edge); anything else or none: nothing, the
   * installer's default (stable). The website's /setup page passes none.
   */
  function channelWord(channel) {
    const c = String(channel || '').trim().toLowerCase();
    if (c === 'trunk') return 'edge';
    return ['stable', 'beta', 'edge'].includes(c) ? c : '';
  }
  const channelEnv = (channel) => (channelWord(channel) ? `TASKDESK_UPDATE_CHANNEL=${channelWord(channel)} ` : '');

  /**
   * One self-contained prompt for a coding agent (Claude Code, Codex) that creates the server at this provider with
   * its CLI or API. The user data goes in whole (with the setup token: the prompt is the person's to paste, like the
   * user data itself).
   */
  function agentPrompt(id, data) {
    const p = createOf(id);
    const what = p.kind === 'cloud' ? 'cloud-config' : 'script';
    return [
      `Create a new server for Taskdesk ${p.id === 'other' ? 'at the cloud provider I use' : `at ${p.name}`}, with its CLI or API.`,
      '',
      'Requirements:',
      `- Ubuntu 24.04, ${p.plan ? `${p.plan} (${SIZE})` : SIZE}, or the nearest plan above it; a public IPv4 address; a region near me.`,
      p.kind === 'line'
        ? `- This provider has no user-data field: once the server runs, run the line below on it as root (its console, or SSH if I gave you access). Do not change it.`
        : `- Pass the ${what} below exactly as it is as the server's user data${p.field && p.id !== 'other' ? ` (in the console: ${p.field})` : ''}. Do not change it.`,
      ...(p.fw ? [`- Open ${PORTS} in the provider's firewall in front of the machine.`] : []),
      '- Use my existing login for the CLI. If it is not installed or not signed in, tell me what to run. Never ask me to paste an API token into the chat, and never print one.',
      '- Before you create anything that costs money, tell me the plan and its monthly price and wait for my OK.',
      '',
      'You are done once the server is created and running with this user data: tell me its IP address. The Taskdesk desktop app on my computer watches the install (10 to 15 minutes) and connects to the server by itself once the server reports that it is ready.',
      '',
      `${p.kind === 'line' ? 'The line' : `User data (${what})`}:`,
      '```',
      String(data || '').trimEnd(),
      '```',
      '',
    ].join('\n');
  }

  /**
   * The one prompt for any coding agent that works with or without a server: run the one line on an Ubuntu server the
   * person already has (SSH), or create a new one at whatever provider they use with the cloud-config as its user data.
   * The tour shows it first, above the providers.
   * Both carry the setup token, like the user data the person pastes themselves.
   */
  function anyPrompt(token, channel = '') {
    const line = oneLine(token, channel);
    const data = userData(token, 'cloud', channel);
    return [
      'Set up Taskdesk (https://taskdesk.dev) on a Linux server for me. Take the way that fits:',
      '',
      `A) I already have a server and you can reach it over SSH (ask me for its address if you do not know it): Ubuntu 24.04, ${SIZE} or more, a public IPv4 address, fresh or only for Taskdesk (the install adds Docker, a firewall and automatic updates). Run "The line" below on it as root, unchanged. It takes 10 to 15 minutes: start it in the background (for example nohup bash -c '<the line>' >/dev/null 2>&1 &) and follow /var/log/taskdesk-bootstrap.log instead of waiting on the SSH session.`,
      '',
      `B) No server yet: create one at the cloud provider I use, with its CLI or API: Ubuntu 24.04, ${SIZE} or the nearest plan above it, a public IPv4 address, a region near me, and "The user data" below as its user data (cloud-init), unchanged. If I have no provider yet, suggest DigitalOcean, Hetzner or Vultr and ask me which one.`,
      '',
      'Either way:',
      `- Open ${PORTS} from anywhere in any firewall the provider puts in front of the server.`,
      '- Use my existing login for the CLI. If it is not installed or not signed in, tell me what to run. Never ask me to paste an API token into the chat, and never print one.',
      '- Before you create anything that costs money, tell me the plan and its monthly price and wait for my OK.',
      '- The line and the user data carry a one-time setup token: do not change them and never post them anywhere public.',
      '',
      'You are done once the install runs on the server: tell me its IP address. The Taskdesk desktop app on my computer watches the install and connects to the server by itself once the server reports that it is ready.',
      '',
      'The line (for a server I already have, run as root):',
      '```',
      line,
      '```',
      '',
      'The user data (for a new server, cloud-config):',
      '```',
      data.trimEnd(),
      '```',
      '',
    ].join('\n');
  }

  /** Whether the firewall check should run now: the server named its network's host and reached that step. */
  function firewallDue(state, now = Date.now()) {
    if (!state || !state.server || !state.server.meshHost || state.joined || state.expired || state.noReport) return false;
    const net = (state.steps || []).find((s) => s.id === 'network');
    if (!net) return false;
    if (net.status === 'done' || net.status === 'failed') return true;
    // Running: Headscale asks Let's Encrypt in its first minute; before that a failed check means nothing.
    return net.status === 'running' && typeof net.since === 'number' && now - net.since > 60_000;
  }

  /**
   * Everything the setup page shows, from the opened state (null while the relay has nothing yet) and the firewall
   * checks ({tcp, udp}: 'ok' | 'fail' | 'checking' | undefined).
   */
  function viewOf(state, { checks = {}, now = Date.now(), error = '', pin = null, ended = '' } = {}) {
    if (ended === 'tampered' || (ended === 'gone' && state && !state.joined && !state.expired)) {
      const title = ended === 'tampered' ? 'This setup report changed its server' : 'The server deleted its setup report';
      const body =
        ended === 'tampered'
          ? 'A newer report names another server than the first one did, so Taskdesk stopped watching it. Someone else may have your setup token (it is in the user data). Connect only with an invite link you make on your server: sudo taskdesk-join'
          : 'It does that once the first device connected, or when the token ran out. Make an invite link on the server with: sudo taskdesk-join';
      return { phase: ended, title, body, steps: [], server: { ip: (pin && pin.ip) || '', meshHost: (pin && pin.meshHost) || '', provider: 'other', providerName: PROVIDERS.other.name }, log: [], join: null, checks: { due: false }, fix: null, at: 0, error: '' };
    }
    if (!state) {
      return { phase: 'waiting', title: 'Waiting for your server', body: 'Your server reports here once it has started and downloaded the installer, usually a minute or two after you created it. (Once your first device is connected, the server deletes its report, and this stays empty.)', steps: STEPS.map((s) => ({ ...s, status: 'pending', text: '' })), server: { ip: '', meshHost: '', provider: 'other', providerName: PROVIDERS.other.name }, log: [], join: null, checks: { due: false }, fix: null, at: 0, error };
    }
    const byId = new Map((state.steps || []).map((s) => [s.id, s]));
    const steps = STEPS.map((s) => {
      const r = byId.get(s.id) || {};
      return { id: s.id, label: s.label, status: ['pending', 'running', 'done', 'failed'].includes(r.status) ? r.status : 'pending', text: typeof r.text === 'string' ? r.text : '' };
    });
    const failed = steps.find((s) => s.status === 'failed');
    const server = { ...(state.server || {}) };
    if (pin && pin.meshHost) server.meshHost = pin.meshHost;
    if (pin && pin.ip) server.ip = pin.ip;
    const provider = providerOf(server.provider);
    // An invite link only for the server this setup named: its control host must be the (pinned) network host.
    const host = String(server.meshHost || '').toLowerCase();
    const join = state.join && typeof state.join.code === 'string' && host && joinHost(state.join.code) === host ? { code: state.join.code, until: Number(state.join.until) || 0, host } : null;
    const fwBad = checks.tcp === 'fail' || checks.udp === 'fail';
    const fix = fwBad ? { provider: server.provider || 'other', name: provider.name, text: provider.fix, ports: PORTS } : null;
    let phase = 'running';
    let title = 'Setting up your server';
    let body = state.current || '';
    if (state.noReport) (phase = 'noreport'), (title = 'This release cannot report its setup'), (body = String(state.noReport));
    else if (state.expired) (phase = 'expired'), (title = 'This setup token has expired'), (body = 'It lives 48 hours. Make an invite link on the server with: sudo taskdesk-join');
    else if (state.joined) (phase = 'joined'), (title = 'Your device is connected to the server'), (body = 'The setup is finished. This token no longer works.');
    else if (failed) (phase = 'failed'), (title = `The setup stopped: ${failed.label}`), (body = failed.text || state.current || '');
    else if (join && join.until > now) (phase = 'ready'), (title = 'Your server is ready'), (body = 'Connect to it with the invite link below. It works once, for one device.');
    else if (join) (phase = 'running'), (title = 'Your server is ready'), (body = 'The last invite link ran out. A fresh one comes within a few minutes.');
    return {
      phase,
      title,
      body,
      steps,
      server: { ip: server.ip || '', meshHost: server.meshHost || '', provider: server.provider || 'other', providerName: provider.name },
      log: Array.isArray(state.log) ? state.log.map(String).slice(-40) : [],
      join: phase === 'ready' ? join : null,
      checks: { tcp: checks.tcp, udp: checks.udp, due: firewallDue(state, now) },
      fix,
      at: Number(state.at) || 0,
      error,
    };
  }

  /** The user data with the token inside: cloud-config (most providers) or a plain bash script; `channel` see channelWord. */
  function userData(token, kind = 'cloud', channel = '') {
    parseToken(token);
    if (kind === 'bash') {
      return `#!/bin/bash\n# Taskdesk on a new Ubuntu 24.04 server. Watch it: ${watchUrl(token)}\ncurl -fsSL ${INSTALL_URL} | TASKDESK_NETWORK=mesh ${channelEnv(channel)}TASKDESK_CLAIM=${token} bash\n`;
    }
    const ch = channelWord(channel);
    return [
      '#cloud-config',
      `# Taskdesk on a new Ubuntu 24.04 server. Watch it: ${watchUrl(token)}`,
      'write_files:',
      '  - path: /root/.taskdesk-bootstrap.env',
      "    permissions: '0600'",
      '    content: |',
      '      TASKDESK_NETWORK=mesh',
      `      TASKDESK_CLAIM=${token}`,
      ...(ch ? [`      TASKDESK_UPDATE_CHANNEL=${ch}`] : []),
      'runcmd:',
      `  - [bash, -c, 'set -a; . /root/.taskdesk-bootstrap.env; set +a; curl -fsSL ${INSTALL_URL} | bash; rm -f /root/.taskdesk-bootstrap.env']`,
      '',
    ].join('\n');
  }

  /** The website's watch page for a token: the token only in the fragment, which no server ever sees. */
  const watchUrl = (token) => `${WATCH_PAGE}#${token}`;
  /** The desktop app's link for a token. */
  const setupLink = (token) => `taskdesk://setup?c=${token}`;
  const looksLikeSetup = (text) => /^\s*taskdesk:\/\/setup\?/i.test(String(text || ''));

  /** A relay address this side may ask: https, or plain http only on this computer (tests and a local relay). */
  const relayOk = (url) => /^https:\/\/[^/\s]+(\/\S*)?$/i.test(String(url || '')) || /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/\S*)?$/i.test(String(url || ''));

  /** The relay's address for a token's state. */
  const stateUrl = (relay, id) => `${String(relay || RELAY).replace(/\/+$/, '')}/s/${id}`;

  // ---------- STUN (RFC 5389) for the desktop app's UDP check; the website uses RTCPeerConnection instead ----------

  const MAGIC = 0x2112a442;
  // The server's STUN is Headscale's embedded DERP, which answers only Tailscale's own requests (tailscale.com/net/stun
  // ParseBindingRequest): a SOFTWARE attribute "tailnode" and a FINGERPRINT as the last attribute. A plain 20-byte
  // request gets no answer, so the check showed 3478/udp as closed on servers where it was open.
  const SOFTWARE = [0x74, 0x61, 0x69, 0x6c, 0x6e, 0x6f, 0x64, 0x65]; // "tailnode"
  let crcTable = null;
  /** CRC-32 (IEEE), as RFC 5389's FINGERPRINT uses it. */
  function crc32(b) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c >>> 0;
      }
    }
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  /** A binding request with this 12-byte transaction id, in the form Tailscale's STUN server accepts. */
  function stunRequest(txid) {
    const b = new Uint8Array(20 + 4 + SOFTWARE.length + 8);
    const v = new DataView(b.buffer);
    v.setUint16(0, 0x0001);
    v.setUint16(2, b.length - 20);
    v.setUint32(4, MAGIC);
    b.set(txid, 8);
    v.setUint16(20, 0x8022); // SOFTWARE
    v.setUint16(22, SOFTWARE.length);
    b.set(SOFTWARE, 24);
    const o = 24 + SOFTWARE.length;
    v.setUint16(o, 0x8028); // FINGERPRINT: CRC-32 of everything before it, XOR "STUN"
    v.setUint16(o + 2, 4);
    v.setUint32(o + 4, (crc32(b.subarray(0, o)) ^ 0x5354554e) >>> 0);
    return b;
  }
  /** The mapped address of a binding success answer to `txid`, or null when the packet is not that. */
  function stunParse(packet, txid) {
    const b = packet instanceof Uint8Array ? packet : new Uint8Array(packet);
    if (b.length < 20) return null;
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (v.getUint16(0) !== 0x0101 || v.getUint32(4) !== MAGIC) return null;
    for (let i = 0; i < 12; i++) if (b[8 + i] !== txid[i]) return null;
    const len = v.getUint16(2);
    let o = 20;
    while (o + 4 <= Math.min(b.length, 20 + len)) {
      const type = v.getUint16(o);
      const l = v.getUint16(o + 2);
      if ((type === 0x0020 || type === 0x0001) && l >= 8 && b[o + 5] === 0x01) {
        const xor = type === 0x0020;
        const port = v.getUint16(o + 6) ^ (xor ? MAGIC >>> 16 : 0);
        const ip = [0, 1, 2, 3].map((k) => b[o + 8 + k] ^ (xor ? (MAGIC >>> (24 - 8 * k)) & 0xff : 0)).join('.');
        return { ip, port };
      }
      o += 4 + l + ((4 - (l % 4)) % 4);
    }
    return { ip: '', port: 0 };
  }

  return {
    PREFIX,
    AAD,
    RELAY,
    WATCH_PAGE,
    CLAIM_HOURS,
    STEPS,
    PROVIDERS,
    PORTS,
    b64url,
    unb64url,
    makeToken,
    idOf,
    parseToken,
    deriveKeys,
    seal,
    open,
    providerOf,
    CREATE,
    createSteps,
    pasteFor,
    oneLine,
    createOf,
    agentPrompt,
    anyPrompt,
    firewallDue,
    viewOf,
    joinHost,
    createTracker,
    userData,
    watchUrl,
    setupLink,
    looksLikeSetup,
    stateUrl,
    relayOk,
    stunRequest,
    stunParse,
  };
});
