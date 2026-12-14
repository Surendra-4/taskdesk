---
paths:
  - "server/relogin.ts"
  - "server/relogin.test.ts"
---

`server/relogin.ts` (multiplayer): automatic re-login. When Claude rejects an account's login (`onAccountRejected` in `accounts.ts`: "Not logged in", expired or revoked token), the tasks already go on with the next account, and a "Claude account re-login" task gets a run (the task of the person whose task hit it or who asked, else of the owner, else of the first admin; `reloginRunPrompt` in `prompts.ts`): the "Sign in again" flow, the claude.ai sign-in in a plain Chrome on the person's Mac (`~/.taskdesk/relogin-chrome`, via `run_on_mac` + cua_mac; claude.ai shows a captcha in the server browser), the sign-in mail from the Gmail connectors, the code back to Taskdesk. Without cua_mac (+30 min) or with the Mac offline (+1 h) the run tries again through its own reminder, numbered in its reply, at most three times in a row per account. At most one run per account per 6 h (`relogin.json`); `POST /api/accounts/:id/relogin` starts one now; `TASKDESK_RELOGIN=off` turns it off. Tests `server/relogin.test.ts`.
