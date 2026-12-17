# Taskdesk site reports

A Cloudflare Worker run by the Taskdesk team at `https://site-reports.taskdesk.dev`. A Taskdesk server reports a site
that refused its browser when a person ticked **Report to Taskdesk** on the blocked-site card and picked an option there
(`server/siteblock.ts`, `server/sitereport.ts`). The maintainers read the counts and decide by pull request which sites
go on Taskdesk's list of hard sites (`server/hardsites.json`). The whole process is in
[docs/hard-sites.md](../docs/hard-sites.md). The Worker only counts; it approves nothing.

## What a report holds

`POST /v1/report`, JSON, at most 2 KB, schema `taskdesk.site-report/1`:

| Field | What |
| --- | --- |
| `site` | the registrable domain (`example.com`), never an address with a path |
| `how` | whose check it showed: `cloudflare`, `akamai`, `human`, `imperva`, `datadome`, `kasada`, `denied` (a plain block page), `agent` (the agent saw it) |
| `exit` | the address it came through: `server` (the server's own), `proxy` (a VPN or proxy exit), `home` (the residential IP) |
| `listed` | whether the site was on Taskdesk's list already |
| `version` | the Taskdesk version |
| `server` | 32 hex characters: an HMAC of the site with the install's own random key, so the Worker counts different servers per site but cannot link one server's reports of different sites |

Other fields are dropped. No page, account, name, person or IP address of the server is stored.

## What it keeps

- per site, server, how and exit: a count, the first and last time, the newest version and `listed`. Deleted 180 days
  after the last report (daily cron).
- per network address and hour: a counter for the limit (60 reports an hour), keyed by an HMAC of the address with the
  Worker secret `IP_SALT`, deleted within two hours.
- no request logs: observability is off, the code logs no payloads. `PAUSED = "1"` stops it (503).

## The tally

`GET /v1/tally` with `Authorization: Bearer <TALLY_TOKEN>` (a Worker secret only the maintainers hold) answers
`{sites: [{site, servers, homeServers, hows, listed, first, last}]}`, most servers first.
`scripts/hard-sites-review.mjs` reads it (`SITE_REPORTS_TOKEN`) and prints what to propose.

## Deploy

Once, in `site-reports/` with a Cloudflare login for the taskdesk.dev zone:

```bash
npx wrangler d1 create taskdesk-site-reports        # its id goes into wrangler.toml
npx wrangler d1 migrations apply taskdesk-site-reports --remote
openssl rand -base64 32 | npx wrangler secret put IP_SALT
openssl rand -base64 32 | npx wrangler secret put TALLY_TOKEN   # keep it for the review: SITE_REPORTS_TOKEN
npx wrangler deploy
```

An update of the code: `npx wrangler deploy` in `site-reports/`. Tests: `site-reports/reports.test.mjs` (part of
`pnpm test`).
