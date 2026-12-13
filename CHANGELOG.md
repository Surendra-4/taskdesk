# Changelog

What changed for the person who uses Taskdesk. Versions follow [semantic versioning](https://semver.org); releases are tagged `vX.Y.Z`. How releases are made: [docs/RELEASING.md](docs/RELEASING.md).

## Unreleased

- A task whose session was lost just before a restart picks up where it was, instead of sending its first message again.
- A scheduled run or Run now no longer starts while the task's own turn waits for room on a computer.
- The phone app sets Taskdesk up on its own, like the desktop app: a fresh app asks whether you have a server, creates one at Hetzner, DigitalOcean, Vultr or Akamai with your API token, shows the install live and joins it. Any Taskdesk code pairs the phone now, also the setup code of a new server. Then the welcome tour (name, model, GitHub by device code) and the setup session with its checklist run on the phone; what only a computer can do says so and shows a join code for the desktop app.
- Tailscale goes: this is the last release that supports it. From the next release on the Taskdesk network is the only way your computers and phones reach a server. A device that still connects over Tailscale shows a banner now; join the Taskdesk network on it with a code from Settings › Places › Taskdesk network on a device that is in already (on the server: `sudo taskdesk-join`). `doctor-server.sh` warns on a server Taskdesk still reaches over Tailscale. Tailscale itself may stay on your machine for anything else (SSH, other services).
- A task no longer stays stuck in Working when the orchestrator returns a malformed decision or fails after a turn; it settles into Needs you so you can see the reply and continue.
- iPhone: Settings › Profile shows your name in its field also when the page opens before the app has heard back from the server.

## 0.4.1 (2026-12-12)

- Shared servers: folder checks (new task, terminal, webhook, folder picker) follow symlinks to where a folder really is, so a link in your home that points out of it counts as outside. The WhatsApp chat reads its threads.md only from inside your home. Reported by @PowerTonic.
- Security: a task's internal session state, including the token its agent uses to reach Taskdesk, is no longer part of any answer or live update the service sends; on a server with several people, others who could read a task could see it before. Reported by Mohamed Elwan.
- Shared servers: files a person controls (a folder's README for the Auto folder pick, media and attachments the messengers send, git metadata, uploads a message names, a bug report's screenshot) are read by the service without following a link out of place and without hanging on a special file. An upload named in a message reaches a task only when it belongs to the task's owner or to the person who wrote it.
- Shared servers: only the person approves a command for their computer, moves a task there or turns on "Use my computer for tasks"; agents can no longer do it for them. Agents can no longer add people to a Bot's team. A note another task's agent sends with a next step is labelled as its note, and that agent cannot open side chats in someone's task. Inbox conversations show only to their owner.
- Settings, providers, Claude accounts, protected connectors and the phone/browser notification lists keep a file that does not read (cut off, damaged) aside instead of saving over it and starting over.
- Passwords: a vault whose name gives another vault's id is refused instead of replacing it.
- The chat keeps the next event after an interrupted log write.
- Codex and Antigravity: files dropped into a message are copied to the owner too, and a reply while such a turn works waits for the next turn.
- A long sentence right after a file path no longer ends the turn.
- An agent's request no longer becomes invalid when a tool's output is cut in the middle of an emoji.
- Server browser: an out-of-memory kill ends one tab, not every Chrome.
- Backups: `/srv/taskdesk/secrets` is backed up by default, and BACKUP_TIME accepts '07:30' and 7:30.
- Inbox: Gmail threads a sync could not finish within its quota are kept for the next run.
- Connectors: a fixed header of a catalog connector stays as it is; only secret ones become placeholders.

## 0.4.0 (2026-12-11)

- Protected Google accounts added with writing can now use Apps Script (read, change and run a script project) and Gmail filters. Add the account again on the phone with writing (Settings › Protected) so Google asks for the new permissions; these tools always ask for an approval with writing, also when they only read. Read-only accounts stay as they are. Running a script still needs every permission the script itself uses. Self-hosted: enable the Apps Script API in your Google Cloud project.
- Scheduled tasks run at your time, not the server's: "Every day 9:00" is 9:00 where you are, also across daylight saving time, and Scheduled's "Next" shows that time. A schedule keeps the time zone it was set up in; older ones follow your app's time zone. After a Repeat's first run, Scheduled shows it as the last run.
- Your own GitHub App: Settings › GitHub (new) shows your GitHub sign-in and lets you use a GitHub App of your own instead of Taskdesk Agents, with its slug and client ID (device flow, no secret); `taskdesk github app set` does the same in a terminal. Recommended when you host Taskdesk yourself: the owner of an app sees where it is installed. Changing the app signs you out of GitHub, so sign in again. How to register one: docs/github-app.md.
- Reminders an agent offers in words, like "tomorrow 9:00", now mean 9:00 where you are: the time on the card, the toast, Later and the time the reminder really comes back all agree, also when the server runs in another time zone. The chat's "Reminder set for …" row shows the time in your zone too.
- One version name everywhere: the server, the desktop app, the iPhone and Android all show the Taskdesk version (for example 0.4.0) with a build number that counts up, "0.4.0 (build 195)". From this release on, every release raises the middle number (0.4.0, 0.5.0, …); a quick fix of a release raises the last one (0.4.1). Settings › Care › Version shows the server's and the desktop app's; the phone apps' Settings › Server shows the server's and their own.
- A new beta every night: at 04:00 (Berlin time) the beta channel gets the newest good build by itself, on servers, computers, the desktop app, TestFlight's public beta and Google Play's open testing, when something changed for you since the last one. Stable still moves twice a week and takes a beta that ran for at least three days.
- One track for server, desktop app and phone app: switching the channel in Settings › Care moves the server and the desktop app together, and a desktop app that differs takes the server's channel by itself. The phone apps (iPhone and Android) warn in Settings › Server when they are not on the server's channel and offer to switch the server and the desktop app to theirs, or point to the store, the beta (TestFlight, Google Play) or a request for the internal test.

## 0.3.2 (2026-12-09)

- Start on the beta right from the download: the beta has its own desktop downloads (Mac, Windows, Linux AppImage), and an app installed from them stays on beta by itself. A server starts on beta with `TASKDESK_UPDATE_CHANNEL=beta` on the install command, and keeps it. Switch any time in Settings › Care › Channel, Edge included.
- The desktop app (Mac, Windows, Linux) has the same update channels as the rest of Taskdesk: on stable (the default) it updates only to the build of a stable release, on beta also to the beta's, on edge to every build. It follows the channel in Settings › Care. The download links and the apt/dnf repositories now give the stable build.
- Welcome tour on a server: the GitHub step no longer hangs on a new account; it signs in without gh's interactive questions and shows the device code at once.
- Codex: no extra chat message that only repeats the card's question or the Done summary, and Codex no longer says that Claude Code's step tools were missing.
- Codex signed out: the task says to sign in with ChatGPT again instead of showing raw connection errors and offering a bug report. A retry after a failed turn names the task's own engine (not always Claude Code).
- A restart or update of the Taskdesk service while a task works no longer offers "Report this error to the Taskdesk team".
- Without a Claude account, the small helpers (such as sorting and tagging to-dos) use your default provider (e.g. Codex) instead of doing nothing.
- Setup checklist: "Open passwords" turns Passwords on and opens it, instead of a dead end.
- The working timer never shows a negative time when a turn starts.
- Server install: it no longer stops at the very end without a message when Tailscale's service is not running.

## 0.3.1 (2026-12-08)

- Onboarding text matches the app again: the welcome tour shows the Active and Archive views (and Scheduled instead of Workflows) and words its steps for everyday work or software development; the setup checklist, README, SETUP.md and the setup guides join devices with the Taskdesk network's join codes (no Tailscale account), name Taskdesk's own vaults first for passwords, link the Linux desktop app and say that Android is an APK until Google Play is live.
- Web Push: in a browser, Taskdesk now reaches you also when no Taskdesk tab is open (Android Chrome, desktop browsers, iOS 16.4+ home-screen web apps). Once notifications are allowed, the browser subscribes by itself; Settings › Notifications › "With no tab open" shows it, sends a test and turns it off. Same triggers as the phone apps (a question, Done, an error, a usage limit, a due reminder, a to-do); end to end encrypted, a click opens the task.
- Side chats: a task can hold more chats as tabs above its chat (like Conductor), each its own agent session in the same folder, so the sidebar keeps one row per task. N (or + on the tabs) opens one, ⇧← / ⇧→ move between them, × or E archives one; tell the agent to open side chats and it does (`open_side_chat`). The task's row shows how many chats it holds and needs you while one of them does. Archive and undo take the side chats along.
- To-dos: Due opens our own calendar (month view, Today, Tomorrow, Next week, Clear; arrow keys and Enter work) and the time is a list of half hours, instead of the browser's own date and time fields. Arrow keys in an open dropdown no longer move the to-do selection.
- Sidebar: a filter icon (three lines) next to Needs you, Working and Archive. By default the sidebar shows only your tasks in one list. The menu sorts them by group (offered only with two or more groups) or into your own folders (add and remove them in the menu; right-click a task or drag it onto a folder), and switches between your tasks and everyone's.
- To-dos: the first lane is called Todo (was Inbox). Every dropdown shows each choice's icon, avatar or group colour, and "+ tag" lists the tags with their colours instead of the browser's own list.
- Release channels edge, beta and stable for the service, the iPhone and the Android app: every merge goes to edge, and a build moves on to the beta (public TestFlight, Play open testing, `vX.Y.Z-beta.N` tags) and then to stable only when the maintainers promote it.
- Your computer or server picks its update channel in Settings › Care › Channel: Stable (releases, the default), Beta (tested builds a few days before a release, and every release too) or Edge (every change as it is merged; the old "trunk", which still works). Now also on a Mac; no channel ever goes back to an older version.
- Sidebar: a task without an issue or without a group no longer shows under your first group; it stands in its own "No group" section at the end.
- Phone apps on the Taskdesk network: switching from Wi-Fi to mobile data (or to another Wi-Fi) no longer leaves the app unable to reach the server until you restart it. The app starts its network node again as soon as the phone's network changes, and when a request gets no answer (then a read is tried once more).
- Care: Taskdesk keeps itself healthy. A scheduled job that fails gets repaired by an agent at once; the nightly retro became the nightly care run, which also updates Taskdesk when it is behind, sweeps the day's failures and reports problems in Taskdesk itself as a GitHub issue (masked; on by default, Settings › Care switches it to issue and fix, or off).
- Scripts that still call `claude-kit` or read `~/.config/claude-kit` work again: the old command runs `taskdesk` and the old folder is a link to `~/.config/taskdesk`, until 2027-06-30.
- A task or Bot whose Antigravity or Codex sign-in expired moves on to the next ready provider (Claude first) by itself, like at a quota limit, instead of stopping with an error.

## 0.3.0 (2026-12-07)

- Server first, then your computer: a busy server (CPU, memory) sends new turns to your paired computer while it has room (under 80 % CPU and memory); "I'm closing my computer" pushes every checkout a task worked in and moves its tasks to the server.
- Heavy-job slots: at most N heavy commands (type checks, tests, builds) run at once on a shared server, so one task cannot stall the others.
- iPhone app: a public TestFlight beta, "Try the demo", push through an end-to-end encrypted relay, and a Usage page on the phones. iPad: readable chat width, keyboard shortcuts, pointer hover. Pairing says "phone app" for iPhone and Android.
- Android: live view of the server browser, Protected (connectors, logins, SMS codes) and a demo with sample tasks.
- Linux desktop app: AppImage, .deb and .rpm, signed, updating through apt, dnf or by itself. Windows: signed app, "Run on your computer" works on Windows and Linux too.
- Usage: "actually paid" counts Claude, Codex and Antigravity subscriptions with plans and prices; Refresh checks the accounts again.
- Updates: servers update themselves and admins update from the app without a root shell; Update Now shows its steps and progress on every computer; a server that runs a clearly older version tells you.
- Bots: teams and subteams, admins manage every Bot, Hire a Bot in words, to-dos an agent can do.
- Images: tiles, a preview strip and `[image #n]` labels in your message. Cards: a side question keeps the open choice card. The code copy button stays pinned.
- Safer: sealed tokens bound to their purpose, a live unix socket is never taken over, sudo commands in the server terminal are refused instead of ending in a card that can only fail.
- The repository is `taskdeskdev/taskdesk`; contributions need no sign-off (MIT under GitHub's terms).

## 0.2.0 (2026-12-06)

- Desktop app for Windows (installer, updates itself), an Android app (preview) next to the iPhone app, and a website with a guide for your own server.
- First run on a server: an admin signs in to Claude right in the welcome tour, a GitHub step signs the agents in with a device code, and Settings › Passwords adds a password vault without a Mac. The checklist starts with what a fresh server needs.
- Website logins: Bitwarden (also Vaultwarden) and KeePassXC next to 1Password. Sites with "Sign in with Google / Microsoft / Apple" work: the agent uses that account's login on the provider's sign-in page.
- Engines as equals: Claude Code, Codex and Google Antigravity share one table of what each can do; Codex runs as the owner on a shared server.
- Bots (a job, a budget, a team and wake-ups), to-dos and Later and Workflows as pages, several Macs per server, voice messages, previews kept per task.
- Your own server in one step: the one-liner from [docs/deploy.md](docs/deploy.md) on a fresh Ubuntu 24.04 machine, or [deploy/cloud-init.yaml](deploy/cloud-init.yaml) with a Tailscale auth key pasted when you create it (DigitalOcean, Hetzner, Vultr, Linode, AWS). It joins your tailnet, installs, hardens, puts the web UI on `https://taskdesk.<tailnet>.ts.net/` and makes you the first person; the welcome tour does the rest. `scripts/server/tailnet.sh` does the tailnet part alone. A DigitalOcean Marketplace image is ready to build in `deploy/marketplace/digitalocean`.
- Several Macs (server): pair more than one Mac with the server, for example a MacBook Air and a MacBook Pro. A new Mac no longer replaces the paired one: ⇧D lists every Mac with its state, "Make default" and "Forget this Mac". `run_on_mac` takes `mac` (a name or id) to pick one; without it the default Mac runs it. Cards, the queue for an offline Mac and the Mac guard work per Mac. Macs that an earlier version kept quiet after a replacement may ask once more.
- Setup (Mac): a Claude account counts as connected only when Claude Code says its login works (`claude auth status`), not when an expired login still shows a name. So the first-start tour cannot be skipped with an expired login. The setup agent never offers "Later" or "No" for the model account. The "Allow Taskdesk on this Mac" screen is also in the welcome tour you can open again from ⌘K (Mac app).
- Setup: connecting a model account is the only mandatory step. On first start the welcome tour cannot be skipped until a model is connected, and the model account has no "Later" or "No" in the checklist. Every other checklist item is optional.
- Setup checklist (Mac): two new items, "Chrome for agents" (Chrome and the `chrome-devtools` connector; the person switches on remote debugging once) and "Dictation" (optional; ticks itself when the speech models are installed).
- Computer use comes with the install: `install.sh` installs Cua Driver (and its connector) on every Mac. The welcome tour has a new screen, "Allow Taskdesk on this Mac": Accessibility, Input Monitoring, Microphone, Notifications and Cua Driver's Accessibility and Screen Recording, each with its state and one button. The setup checklist's "Computer use" item is no longer optional and ticks only when both Cua Driver permissions are on.
- Mac app: the preview next to the chat also shows pages on your Mac (`http://localhost:<port>`) and on your tailnet (`*.ts.net`), not only claude.ai artifacts. Any other page shows an "Open in Chrome" note instead of a spinner that never stops.
- Update channels: `stable` (the newest release, the default for new installs) and `trunk` (every merge). Set with `~/.taskdesk/update-channel` (server: `/etc/taskdesk/update-channel`) or `TASKDESK_UPDATE_CHANNEL`.
- `pnpm licenses:check`: fails on dependencies with a copyleft or unknown license that are not a reviewed exception.
- Docs: [docs/README.md](docs/README.md) (index and concepts) and [docs/security-model.md](docs/security-model.md) (who can reach Taskdesk, what agents see, what leaves the machine).

## 0.1.0

The first version: tasks as background Claude Code sessions, question and done cards, the orchestrator, workflows, places, connectors, the server mode with the server browser, and the iPhone app.
