# Taskdesk Cloud's own OAuth clients

Connectors that sign in with OAuth (Google, Microsoft, and later Slack, Notion and others) need an OAuth client: an
app registered with the provider, with its client ID (and for some kinds a secret). This page is the rule for whose
client a sign-in uses, and how Taskdesk Cloud gets its own.

## Why they are not in this repository

An OAuth client identifies the developer who registered it, and the providers' terms bind its use to that developer.
Google's API terms ([developers.google.com/terms](https://developers.google.com/terms), 4(b)(1)): "Developer
credentials (such as passwords, keys, and client IDs) are intended to be used by you and identify your API Client.
You will keep your credentials confidential and make reasonable efforts to prevent and discourage other API Clients
from using your credentials. Developer credentials may not be embedded in open source projects." Google's app
verification and security assessment (CASA) also cover the servers that use the client.

So Taskdesk's own clients are used only by servers Taskdesk itself runs: Taskdesk Cloud.

## Three ways a server runs

| Server | Whose OAuth clients |
| --- | --- |
| Self-hosted (a person or team runs it) | Their own. Each provider's guide says how to make one (Google: kit/docs/connectors.md › Google). |
| Hosted by someone else for their customers | That host's own, registered and verified by them. Never Taskdesk's. |
| Taskdesk Cloud | Taskdesk's, from the operator's files below. A person may still use their own. |

A person's own client always wins over the Cloud's.

## How a Taskdesk Cloud server gets them

- The clients live in the private repository `taskdeskdev/cloud`: `oauth/<provider>.json` holds the client IDs and
  names each secret by its key in the operator's key store, never the value.
- Its `scripts/install-oauth.sh` writes one file per provider to `/etc/taskdesk/oauth/<provider>.json` on a Cloud
  server (root-owned, mode 0644: every person's connector gateway reads it), with the secrets filled in.
- The code reads them only through `kit/lib/cloudclients.mjs`: `cloudClient(provider)` gives the file as an object
  or null, `cloudProviders()` lists them. `TASKDESK_OAUTH_DIR` moves the folder (tests),
  `TASKDESK_CLOUD_CLIENTS=off` turns all off, `TASKDESK_<PROVIDER>_CLIENT=off` one.
- No file: no built-in client. A self-hosted server never has these files, so nothing changes there.

A provider file's shape is the provider's own, with one key per kind of client:

- `phone`: the client the phone apps mint with for Google or Microsoft accounts added on a phone earlier (`server/vault.ts`, until 2027-06-30; nothing adds new ones).
- `desktop`: an installed-app client of an open connector the kit runs (for example workspace-mcp).
- `web`: a server-side sign-in with a redirect to the Cloud's own address.

Google (`kit/lib/googleclient.mjs`): `{ "desktop": { "id": "…", "secret": "…", "scopes": ["calendar"] } }`
(`phone` only while a Cloud server still has phone-held Google accounts; none has, so Taskdesk Cloud's file leaves it
out). `desktop.scopes` is the list of data scopes the Google app is verified for, short names or full URLs; the
connector asks Google for exactly these plus `openid` and the email address and offers only the tools they run
(`cloudScopes`, `kit/lib/google-scopes.py`). Without it: Calendar only. Google checks that the code asks for the same
list as the app's Data Access page, so change both together (taskdeskdev/cloud `oauth/google-verification.md`).

Microsoft (`kit/lib/msclient.mjs`): `{ "phone": "<application id>", "desktop": "<application id>" }`, both public
clients without a secret (they may name the same Entra app). `phone` serves the protected Microsoft connectors,
`desktop` the open `ms365` connector (`MS365_MCP_CLIENT_ID`, pinned into the connector at its first sign-in, so one
already signed in keeps the app its token cache belongs to). Without the file the open connector keeps the
package's own app, as before.

## The phone and desktop apps

The apps are the same for every server; the server decides. A server offers the Cloud's client only when it has the
file (`GET /api/vault` lists Google with that client), so the phone app signs in with Taskdesk's client on Taskdesk
Cloud and with the server's own client (or not at all) elsewhere. An app build may need a client ID at build time
(Android's redirect scheme): the release builds take the Cloud's from a CI variable, never from this repository, and
a build whose client differs from the server's says so instead of signing in.

## Adding a provider

1. Register the provider's app in Taskdesk's own account (the company's, not a person's) and put its IDs into
   `taskdeskdev/cloud` (`oauth/<provider>.json`), secrets into the operator's key store.
2. In this repository read it with `cloudClient('<provider>')` where the provider's sign-in is set up, behind the
   person's or server's own client, and keep the own-client path working for self-hosted servers.
3. Say it in the provider's guide and in its tests (a temp `TASKDESK_OAUTH_DIR`).
