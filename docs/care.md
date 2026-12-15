# Care: Taskdesk keeps itself healthy

Every install, for every person, looks after itself in the background through one process, managed in one place:
**Settings › Maintenance** (⌘K "Care"). It finds what fails, repairs it at once, runs a nightly care pass and reports
problems in Taskdesk itself to the Taskdesk project. Code: `server/care.ts` (the failure log, pure rules),
`server/routes/care.ts` (the API), `startRepairs`/`careSweep` in `server/runner.ts`, `server/retro.ts` (the nightly
job), `careRepairPrompt`/`careNightlyNote` in `server/prompts.ts`, `web/care.ts` + the section in `web/App.tsx`.
Tests `server/care.test.ts`, `server/schedgate.test.ts`, `server/retro.test.ts`, `web/care.test.ts`.

## 1. Detect

Each person has one failure log, `<data>/care/<person>.json` (`_` on a single-person install; 0600, 30 days, at most
500 rows). A row is one failure; the same failure again within 6 hours counts up (`count`) instead of a new row.

| Kind | When |
| --- | --- |
| `run-failed` | a scheduled run ends with one line `Failed: …` (`isFailedEnd`, `countFailure` in runner.ts) |
| `gate-error`, `gate-timeout` | a job's gate exits with anything but 0, 1 or `TASKDESK_SKIP`, or does not finish in 60 s (`gateFailure` in schedgate.ts) |
| `paused` | Taskdesk paused a job after 3 failed runs in a row |
| `stuck` | a Bot is stuck (an error or a usage limit; `statsOf` in bots.ts), checked every hour, once a day per Bot |
| `turn-error` | a turn ended in an error (not limits, sign-ins or the person's stop; `notABug` in bugreport.ts) |

A later run of the same job that ends well marks its open failures fixed. Incognito tasks are never logged.

## 2. Repair at once

At the **first** failure of a scheduled job (any kind but `stuck`, and a turn error only in a scheduled run), Taskdesk
starts a repair turn in that task, without a card (`startRepairs`, every 30 s from the timer): the failure, the job's
cron, gate and prompt, and the instruction to find the cause, fix it within the task's (or Bot's) level on this machine
(its folder, scripts, gate and schedule, the person's own installed Taskdesk; never other people's things, production,
money or messages to others; never a looser limit), run it again, resume a paused job, tell Taskdesk what it found
(`POST /api/care/failures/<id>`) and ask the person only when only they can fix it. It ends like a scheduled run: a
`Quiet: repaired …` end keeps the task in Workflows.

- At most one repair per job per day, and at most 3 per person per day (`REPAIRS_PER_DAY`; `repairs` in the log).
  More failures than that wait for the nightly run, which handles them all in one turn.
- It waits while the task works, waits for a gate, is limited, put away with a reminder or waits for room; after 2 hours
  without a free moment it is dropped and the nightly run picks it up.
- Usage limits and a Bot's budget apply as for every turn.
- Setting **Repair failures at once** (`careRepair`, each person's own, on by default); `TASKDESK_CARE_REPAIR=off`
  turns it off for everyone.

## 3. Nightly care

The nightly retro became the nightly care run: one "Nightly care" task per person with one job at 03:30
(`server/retro.ts`; on servers and on computers alike, except a computer's private side while it is linked to a server).
Its runs follow `kit/retro/NIGHTLY.md` as before, and Taskdesk adds the care steps to the prompt when the run starts
(`careNightlyNote`):

Cost: it runs on Sonnet on Claude (`NIGHTLY_MODEL`; a task Taskdesk had put on Opus moves once, `sonnetFix`; a model
the person picks stays). A quiet night costs no model call: before the run Taskdesk checks in code (`nightSignals`,
`nightWork` in `server/retro.ts`, `quietNight` in `runner.ts`) whether there is anything since the last run:
interruptions, the person's messages (for the memory step), open failures, a failed or clearly late update. With none,
the run is skipped and counted like a gate's no; it still runs once a week (`NIGHTLY_MAX_GAP`).
`TASKDESK_NIGHTLY_ALWAYS=1` runs it every night.

- **A. Updates.** Server: `GET /api/server-update` (behind on its channel, the last update failed) → `POST
  /api/server-update {now: true}`; the root timer does the update, the agent never uses sudo. This reuses the server
  update path (`server/serverupdate.ts`, `scripts/update-server.sh`). Automatic updates that are off are never switched
  on by the agent; the morning card offers it. Computer: `GET /api/version` and `~/.taskdesk/update.log` →
  `scripts/update-mac.sh --now` (a checkout developed live with `TASKDESK_INSTALL_HERE` is left alone). The kit updates
  with Taskdesk (`kit/lib/update.mjs`).
- **B. Failures.** Every open failure of the log is checked again, repaired when still broken, paused jobs are resumed and
  run once, and each row gets its `cause` (`taskdesk`, `own`, `outside`, `unknown`).
- **C. Upstream reports** (below).
- **D.** `POST /api/care/nightly {summary}`: Settings › Maintenance shows what the last run did.

Everything that needs the person goes on the same one morning card as the retro. Existing tasks move over without a
duplicate: a task Taskdesk named "Nightly retro" is renamed "Nightly care", and any job whose prompt runs
`kit/retro/NIGHTLY.md` (also one scheduled by hand) gets the care steps, unless it runs the retro for another person
(`person id "…"` of someone else: care is always the job owner's own, `careForJob`).

Setting **Nightly care**: off pauses the person's own nightly job(s) (the task and its other jobs stay), on resumes them,
or makes the task again. Ending the workflow still turns it off for good (`retro.json` `off`), and `TASKDESK_RETRO=off`
for everyone.

## 4. Report upstream

When the cause of a failure is in Taskdesk itself (its code, prompts, kit or an update; not the person's own job or
script, not a service outside), the nightly run reports it to the Taskdesk project, **on by default**, without a click.
This is the one exception to "nothing leaves without a click" ([bug-reports.md](bug-reports.md)); the manual flows stay as they are.

**In short** (the summaries in [bug-reports.md](bug-reports.md) and [security-model.md](security-model.md) point here):

- **Default:** on (`issue`) for every person, on servers and computers alike.
- **What goes without a click:** only the nightly care run's reports of failures whose cause is in Taskdesk itself. The
  immediate repair turns report nothing (they only mark the cause for the nightly run). Report a bug (⇧Q), the offer
  cards and an agent's draft card still wait for the person's click.
- **Public or private:** with the person's own GitHub login, a **public** issue in `taskdeskdev/taskdesk` (or a comment
  on the same one) under that login. Without a GitHub login,
  **privately** to the Taskdesk team's report endpoint (`TASKDESK_REPORT_URL`); with `TASKDESK_REPORT_URL=off` nothing
  goes that way and the failure stays unreported.
- **Who changes it:** the person, or their own sessions (their agents, through `POST /api/care/settings`, like
  `/api/settings` and `/api/memory`); never another person of a shared server (403).
- **Switch it off:** Settings › Maintenance › Send problems to the Taskdesk team › Off (web, desktop app, phone app). Then nothing
  leaves by itself, neither the issue nor the private report (`POST /api/care/failures/<id>/send` answers 403).
  Settings › Maintenance › Nightly check-up off pauses the whole nightly run, its reports too. For a whole install:
  `TASKDESK_RETRO=off` (no nightly care for anyone, so no reports); `TASKDESK_REPORT_URL=off` stops only the private
  way (manual reports too), not issues posted with a person's own GitHub login.

Setting **Report problems in Taskdesk** (`careReports`, each person's own):

| Value | What happens |
| --- | --- |
| `issue` (default) | With a GitHub login: searches open and closed issues and PRs of `taskdeskdev/taskdesk` (`TASKDESK_REPORT_REPO`) for the same problem; comments there with what is new, else opens one issue by the bug template: what happened, steps, versions, the masked error and trail, the suspected cause with file:line, a suggested fix. Without a GitHub login: the private report endpoint (`TASKDESK_REPORT_URL`, `POST /api/care/failures/<id>/send`). At most 3 new issues a night, one per cause. |
| `off` | Nothing leaves by itself. Report a bug (⇧Q) and the offer cards still work. |

Existing `issue+pr` settings are treated as `issue`.

**What is sent:** the masked bug report of the failure (`GET /api/care/failures/<id>/report`, schema
`taskdesk.bug-report/1`): versions (Taskdesk, Claude Code, Node, OS), the error and the summary of the failure, the
task's technical steps (tool names, failed steps, errors; never what the person or the agent wrote), no screenshot. The
agent writes the issue from it and leaves out what does not help. **Masked** before anything leaves: keys and tokens,
`key=value` secrets, email addresses, phone numbers, IP addresses, home folders, the people's names, logins and Linux
users, this machine's host and tailnet names (`mask` in `server/bugreport.ts`). **Switch it off:** Settings › Maintenance ›
Report problems in Taskdesk › Off.

## On the phone

The iPhone and Android apps have the same page, Settings › Maintenance (`ios/Taskdesk/CareView.swift`, Android
`ui/CarePage.kt`): the update line (a tap opens the Server page with Update now), Repair failures at once, Nightly care,
Report problems in Taskdesk, the last nightly run (a tap opens its task), Bug reports and the failures of the last 7 days
(a tap opens the task, a long press the upstream report). Their words come from the same rules as the web's
(`web/care.ts`), checked by the shared cases in `web/care.cases.json`.

Like the web, Update settings also has:

- **Versions:** the Taskdesk version and update channel of each of the person's devices heard from in 30 days
  (`GET /api/devices`, the rows of `deviceRows` in `web/devices.ts`; cases `devices`).
- **Your computers** (on a server): the update channel of Taskdesk on each paired computer, picked here and switched by
  the computer itself (`POST /api/mac/update-channel {channel, mac?}`, below). Offline or too old a computer says so.
- **Update progress:** Update now shows the update's steps, a progress bar, what happens now and the time, read every
  2 s from `GET /api/server-update` (`updateView` and `serverFeed` of `web/updateprogress.ts`; cases `progress` and
  `feed`). A failure stays with Try again; an end goes after 2 s.
- **Bug reports › Sending reports:** "Off on your Taskdesk" when `TASKDESK_REPORT_URL=off` (also on the web).

## A computer's own update channel

A paired computer (a Mac's service, the desktop app on Windows and Linux) says its channel and the cap `update-channel`
in its hello and stats. `POST /api/mac/update-channel {channel: stable|beta|edge, mac?}` (the person's own click only,
403 for agents) sends `update-channel` over the computer channel; the computer writes `~/.taskdesk/update-channel`
itself (`channelHere` in `server/macagent.ts`, `channelAnswer` in `electron/computeragent.cjs`) and follows it from its
next update. It is no job, so the computer guard asks nothing. 409 when the computer is offline or too old; a computer
that runs a checkout by hand (no channel file) refuses. The phone listener allows it and `GET /api/devices`.

## API (`server/routes/care.ts`; the phone listener allows the status and the settings)

| Call | Body / answer |
| --- | --- |
| `GET /api/care[?days=7]` | `{settings: {repair, reports}, nightly: {available, on, taskId, cron, nextRunAt, lastRunAt, last, summary, summaryAt}, update: {mode: 'server'\|'computer', …server-update fields, version}, summary: {total, open, fixed, repairs, reported, taskdesk}, failures: [...], repo, github, sending}` |
| `POST /api/care/settings` | `{repair?: boolean, reports?: 'issue'\|'off', nightly?: boolean}` → the status (the person or their own sessions) |
| `POST /api/care/failures/<id>` | `{cause?, note?, fixed?, report?: {url}}` → the row (repair turns and the nightly run) |
| `GET /api/care/failures/<id>/report` | the masked report |
| `POST /api/care/failures/<id>/send` | sends it privately; 403 while reports are `off`, 409 when `TASKDESK_REPORT_URL=off` |
| `POST /api/care/nightly` | `{summary}` |
