# Hosted Taskdesk (pilot)

The Taskdesk team runs a private Taskdesk server for a customer, so they need not set up their own. This page is the
operator's guide for the pilot: one script creates the customer's server, installs Taskdesk and gives back the invite
link. Sign-up and billing come later (a small control plane); in the pilot the operator runs the script by hand.

## What a hosted server is

- **One private server per customer** at a cloud provider (Contabo in the EU first, Hetzner as the second source),
  in the operator's provider account. Customers share nothing.
- **The unchanged open-source install**: `scripts/bootstrap.sh` with the Taskdesk network (`TASKDESK_NETWORK=mesh`,
  no Tailscale account), several-people mode and hardening, the update timer on the **stable** channel, and memory
  limits (`WITH_LIMITS=1`). No fork, no hosted-only code.
- **The customer owns their data.** The operator keeps no key, password, backup or copy of anything on the server.
  The script never SSHes in and puts no SSH key on the server: the invite link comes back sealed through the setup
  relay (docs/deploy.md, "Without SSH"), and after the customer's first device is connected, the server deletes its report
  and makes no more codes for that token. The customer is the server's only admin.
- **The customer brings their own model account** (Claude, Codex, OpenRouter, …) and connects it in the welcome tour.
- **Backups are the customer's own**: the server has no backups until the customer points it at a bucket of their own
  (`scripts/server/backup.sh`, SETUP.md "Backups and restore"). See "Known gaps".

## Sizes

| Plan | Contabo | Hetzner |
|---|---|---|
| `cloud` (1 person) | Cloud VPS 4: 4 vCPU, 8 GB, 100 GB | CX33: 4 vCPU, 8 GB, 80 GB |
| `team` (3+ people) | Cloud VPS 8: 8 vCPU, 24 GB, 300 GB | CX53: 16 vCPU, 32 GB |

Contabo bills at least one month and takes 25 minutes to 3 hours to deliver a new server, but reinstalls one it
already has in a few minutes (same IP): keep one or two in a **pool** (`destroy --pool`, `create --reuse <id>`).
Hetzner bills by the hour and has a server ready in about a minute.

## One-time setup (the operator)

Everything private stays outside the repository:

1. Provider keys in the kit's key store: `CONTABO_CLIENT_ID`, `CONTABO_CLIENT_SECRET`, `CONTABO_API_USER`,
   `CONTABO_API_PASSWORD` (Contabo Customer Control Panel › API), and/or `HCLOUD_TOKEN` (Hetzner project › Security ›
   API tokens, Read & Write). Store each with `taskdesk secret set <NAME>`.
2. Optional: `~/.config/taskdesk-hosting/config.json` (mode 600) with `{ "capEur": 30 }`. This caps what new
   servers start to cost: the script adds each new server's first month and setup fee to a ledger
   (`~/.config/taskdesk-hosting/spend.json`) and refuses one that would pass the cap (default €30, a positive number).
   It is not the monthly bill: renewals are not counted. Raise it on purpose for real customers. A reinstall from the
   pool costs nothing new.

The script needs Node 22.

## A customer's server

```bash
node hosted/provision.mjs create acme --plan cloud            # new server; prints the invite link at the end
node hosted/provision.mjs create acme --reuse <instance id>    # Contabo: reinstall a pooled server instead
node hosted/provision.mjs watch acme                           # the install's steps, then the invite link
```

`create` makes a setup token (`tdc1_…`, kept as `HOSTED_ACME_CLAIM` in the key store), creates the server with the
token, `WITH_LIMITS=1` and the stable channel in its user data, and watches the setup relay until the server reports
its invite link (about 15 to 25 minutes after the server starts; Contabo's own first boot upgrades its packages first).
The provider's metadata service, where the user data stays, answers only root on the server
(`taskdesk-metadata-guard`).

Send the customer the invite link (`taskdesk://join?…`) through a private channel. It works once, for one device, and
runs out after 30 minutes. `watch` stops at the first one; `watch acme --no-once` keeps going and shows each newer
code until the first device is connected. The customer pastes it on the
desktop app's start page (or File › Server › Add Server…), and is the server's admin. The code is for a computer: the phone
app gets its own code on that computer afterwards (Settings › Environments › Taskdesk network › Add a phone).
More people (the Team plan) need no root and no step by the operator: the customer, as admin, adds each one in
Settings › Team › Add person and sends them its invite link (docs/deploy.md).

`node hosted/provision.mjs list` shows every customer, its state (installing, ready, joined, destroyed), the server
and the spend against the cap.

`--reuse` takes only a server named `taskdesk-pool` that no live customer record uses and that is not cancelled
(`--allow-cancelled` for a test server only: a cancelled server ends with the customer's data at the end of its term).
`create` writes the customer record before it calls the provider; when the call fails, it looks for a server of that
name at the provider and records it, so no server is left that nobody knows about.

## Ending a customer's server

```bash
node hosted/provision.mjs destroy acme --yes          # wipe now, then cancel (Hetzner: delete)
node hosted/provision.mjs destroy acme --yes --pool   # wipe now, keep the server for the next customer
```

`destroy` refuses a server whose name at the provider is not `taskdesk-<customer>`, and runs only with `--yes`.

Before this, the customer takes their data with them (their own backup, or a copy of the folders SETUP.md "Backups
and restore" names). `destroy` first reinstalls the server blank, so the data is gone at once even though Contabo
keeps a cancelled server until the end of its paid month, waits until that reinstall is done, then cancels it.

## Security notes

- The provider key can reinstall every customer's server: keep it in the key store of the operator's own machine,
  with 2FA on the provider account, never in CI or the app.
- The user data holds the setup token, the update channel and the owner's name (no other secret). Only root on the
  server can read it. The token ends when the first device connects (or after 48 hours).
- `--ssh-key` puts an SSH key on the server for debugging a test server only (`destroy` removes it at the provider
  too). Never use it for a customer.

## Known gaps

- **Backups to the customer's own bucket need root today** (`backup.sh --bucket`), and a hosted customer has no root
  login. Until the app can set a bucket, a hosted server has no backups.
- No heartbeat yet: the operator sees only what the provider shows (up or down).

## Tested

`node --test hosted/provision.test.mjs` covers the user data (also that the bootstrap env reads back in bash, and that
root's password and password SSH are off before the install), the cap and both provider adapters against a fake API.

A real run on Contabo (December 2026, a pooled Cloud VPS 4, `create --reuse`; the #916 fix was applied by hand on the
server, since no release had it yet): Contabo's first boot with its own
package upgrade took about 11 minutes, the Taskdesk install about 13, the network, first person and invite link about 2
more. The invite link came back through the setup relay; a device connected with it over the Taskdesk network and was the
server's admin on the stable channel; 10 minutes later the server deleted its report and marked the token used.
`destroy` wiped the server (no Taskdesk data, no way in) and kept it cancelled. Creating a brand-new Contabo server
(the `POST` path) is covered by the fake-API test only.
