---
paths:
  - "server/taskapprovals.ts"
  - "server/handover.ts"
  - "server/liveaccess.ts"
  - "server/routes/approvals.ts"
  - "web/LiveAccess.tsx"
  - "web/liveaccess.ts"
---

Approval requests (website logins, cards, 1Password changes, protected connectors, SMS codes, the Mac guard) never run out by time: each stays open until the person approves or denies it, also across a restart (a request holds no secret; an approval's secrets stay memory only and end with a restart), and closes when its task is archived, deleted (`server/taskapprovals.ts`, `watchTaskApprovals`, only the move into the archive: an archived workflow may still ask) or handed over (`handover.ts`), `endedBy: task`. A late decision messages the agent (the listeners in `tools.ts`). Asking again reuses the open request (logins per task + site, a new `rev`; the Mac guard's request takes the new command as a new `rev`, its Mac dialog is replaced and an approval of the old text is refused; a new card_fill replaces the open card request, and an approved card fills only the same amount and submit), at most 10 open per task (`MAX_OPEN_PER_TASK`, the oldest closes, `endedBy: replaced`), and `closeAtStart` closes requests of gone or archived tasks and of unpaired Macs. docs/logins.md "On-request vaults".

Live accesses (what the person approved that still runs: protected and sealed connectors' accesses, website logins, cards and keys that ask you, Computer guard grants) can be ended from every app, not only the phone: `server/liveaccess.ts` (`liveAccesses`, `endLiveAccess`), `GET /api/approvals/live` and `POST /api/approvals/end {kind, id}` (`server/routes/approvals.ts`; the person's own click only: 403 for agents, a task's via, nobody and local callers on a shared server; only a live access, an open request is denied elsewhere). Web: one block per kind on its Settings page, the phone apps' blocks of the same names (Connectors › Account access now, Passwords and keys › Website logins now, Your computer › Computer access now; `web/LiveAccess.tsx`, rules `web/liveaccess.ts`), End now per row, ⌫ the row under the pointer (else the first), ⌘K "End now: …" per access. Ending records `endedBy: app` ("in the app" in the task's activity row). Approving stays on the phone, the computer's Touch ID or Windows Hello. Tests `server/liveaccess.test.ts`, `web/liveaccess.test.ts`, `server/macguardflow.test.ts`.
