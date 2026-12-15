---
paths:
  - "kit/lib/cloudclients.mjs"
  - "kit/lib/googleclient.mjs"
  - "kit/lib/msclient.mjs"
  - "kit/test/cloudclients.test.mjs"
  - "kit/test/googleclient.test.mjs"
  - "kit/test/msclient.test.mjs"
---

Taskdesk Cloud's own OAuth clients (docs/cloud-clients.md is the spec): never in this repository (Google's API terms allow none in open source projects); a Taskdesk Cloud server reads them from the operator's `/etc/taskdesk/oauth/<provider>.json`, installed from the private repository `taskdeskdev/cloud`, through `kit/lib/cloudclients.mjs` (`cloudClient`, `cloudProviders`; `TASKDESK_CLOUD_CLIENTS=off`, `TASKDESK_<PROVIDER>_CLIENT=off`). Self-hosted servers and servers others host have no such files and use their own clients; a person's own client always wins. Google: `kit/lib/googleclient.mjs` (`phone` for the phone apps, `desktop` for workspace-mcp; `desktop.scopes` is the verified scope list the connector asks for exactly, through `kit/lib/google-scopes.py`, default Calendar only). Microsoft: `kit/lib/msclient.mjs` (`phone` for the phone apps, `desktop` for the open ms365 connector, pinned as its `MS365_MCP_CLIENT_ID` at the first sign-in, `ms365Pin`). Tests `kit/test/cloudclients.test.mjs`, `kit/test/googleclient.test.mjs`, `kit/test/msclient.test.mjs`.
