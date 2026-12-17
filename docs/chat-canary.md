# Chat canary

Chats are what Taskdesk is for: a message with images and files, an answer on every model, every kind of card, every
click on a card, a model switch in the middle of a chat. The unit tests check each part against fakes and recorded
streams. They stay green when a provider changes its CLI, its events, its tool schemas or its limits, so a broken chat
was first seen by the people who use it. The chat canary closes that gap: it runs the same chat scenarios against the
real models through a real Taskdesk, every night.

## What it does

`node scripts/chat-canary.mjs` starts a test instance of the checkout it runs from: its own data folder and home, never
the service's sockets. It signs that instance in with what the environment gives (below), then runs every scenario of
[`scripts/chat-canary.scenarios.json`](../scripts/chat-canary.scenarios.json) on every engine of the run. It uses the
same calls the apps make: `POST /api/tasks`, `/reply` with `askId` and `note`, `/explain`, `/next`, `/model`,
`/api/upload`, `/media`. Then it stops the instance and deletes it.

The scenarios run one after the other **in one chat per engine**. That keeps a run to about 20 short turns per engine
and keeps the prompt cache warm. The catalog today:

| Scenario | What a chat must do |
| --- | --- |
| `text` | Plain text with Markdown and a code block, then a done card |
| `image-in` | Read an attached image (`[image #1]` and the composer's file list) |
| `file-in` | Read an attached text file |
| `ask-single` | Question card: one option picked with a note, both reach the agent |
| `ask-multi` | Question card with `multi`: several picks reach the agent |
| `ask-input` | Question card with a text field: the written answer reaches the agent |
| `ask-explain` | A question on an option (`?`): the agent answers on the card (`card_answer`), the card stays open, then a pick |
| `done-next` | Done card with a next step: the click sends its reply to the agent |
| `media-out` | The agent shows an image on its card and `/media` serves it |
| `handover` | The chat moves to the next engine of the run, which still knows what was said before |

Besides the scenarios, every row of every chat must fit the ChatItem contract
(`shared/contracts/chatitem.schema.json`, `shared/contracts/validate.ts`). That is the same check the replay suite
(`server/engines/replay.test.ts`) runs on recorded streams, here on what the models produce today.

During every canary run the instance also records each engine's native raw event stream (`TASKDESK_RECORD_RAW_STREAMS`,
`server/engines/rawrecord.ts`: Claude SDK messages, Codex app-server/SDK events, ACP `session/update` notifications,
and Taskdesk's own loop events) under `<out>/raw-streams/<engine>.ndjson`. At the end of the run `streamDiff`
(`scripts/chat-canary-lib.mjs`) compares the observed event signatures against `server/engines/fixtures/<engine>/`
(plus `server/fixtures/codex-appserver/` for Codex), writes `stream-diff.json`, and lists any unknown provider event
types under `## Stream drift vs fixtures` in `report.md`. New event types also wake the nightly check so they are
reviewed and added to the fixtures before an adapter drops something silently.

Each step is checked on its structure, never on wording: a card of the right kind is open, the done card has the
expected next steps or media, a code word from the image, the file, the note or the earlier engine comes back. Rules:
`scripts/chat-canary-lib.mjs`, tested in `scripts/chat-canary-lib.test.mjs`.

## Web UI end-to-end on every PR (`scripts/chat-e2e.mjs`)

To catch UI, card interaction, upload, media and handover regressions on every pull request without paying for live
models, `node scripts/chat-e2e.mjs` runs the same scenario catalog (`scripts/chat-canary.scenarios.json`) against
two deterministic fake OpenAI/Ollama servers (`scripts/chat-e2e-fakes.mjs`) through a real Taskdesk test instance
and the real built web UI in headless Chrome (`scripts/headless.mjs`):

- Real `<input type="file">` uploads (`image-in`, `file-in`)
- Real clicks on ask-card options, multi-select checkboxes, free-text input, `?` explain questions (`card_answer`
  rendered inside the open card), and done-card next steps
- Verification that card media `<img>` elements load cleanly (`complete && naturalWidth > 0`)
- Mid-chat provider handover between two providers preserving the handover code word
- ChatItem contract check, loop raw-stream diff vs fixtures, zero uncaught browser errors, and PNG screenshots of
  every card type saved to `<out>/shots/` (uploaded as the `chat-e2e-shots` CI artifact in `.github/workflows/ci.yml`)

## Red, green, skipped

- **Passed** ✅: every step of the scenario held.
- **Failed** ❌: a step did not hold, a turn ended with an error, or a row broke the contract. This is a bug in Taskdesk
  or a change of the provider that Taskdesk must follow.
- **Skipped** ⏭️: the provider is not set up on this machine, every account of it is at its usage limit, or the
  scenario needs a second engine. Taskdesk moving the chat to another provider because of a limit also counts as
  skipped. A skip is never red, so a used-up plan never blocks a release.

A limit never moves a canary chat to another provider: the run sets every provider's switch mode to `ask`. Switching
between accounts of the same provider stays on, as in real chats.

Exit code 0: nothing failed. 1: a scenario failed. 2: the canary itself could not run. The report goes to `--out`
(`report.md` with the matrix, `result.json`, the service log and each engine's chat events).

## Running it

```sh
node scripts/chat-canary.mjs --check                          # only checks the catalog
node scripts/chat-canary.mjs --engines claude:sonnet --scenarios text,ask-single
node scripts/chat-canary.mjs --engines claude:sonnet,codex,antigravity --out /tmp/canary
```

Sign-ins come from the environment, never from the command line:

| Variable | What |
| --- | --- |
| `CANARY_CLAUDE_TOKENS` | Claude tokens (`claude setup-token`), whitespace-separated. Each becomes an account of the instance; Taskdesk goes on with the next at a limit. |
| `CANARY_CODEX_HOMES` | Codex sign-in folders (`CODEX_HOME`), colon-separated. The first is the instance's `codex`, the others its `codex-2`, `codex-3`, … |
| `CANARY_AGY_HOMES` | Homes with an Antigravity sign-in (`.gemini`), colon-separated. The first with capacity left is used. |
| `CANARY_OPENROUTER_KEY` | An OpenRouter key, for an engine like `openrouter:moonshotai/kimi-k2`. |
| `CANARY_ENGINES` | The default for `--engines` (`claude:sonnet,codex,antigravity`). |

The instance's accounts are its own, so the usage caps of the main instance do not apply to it. Set the caps of the
main instance's accounts below 100 % (for example 90 %), and the canary uses the rest when normal chats have used up
their share.

## Every night

`scripts/chat-canary-nightly.sh` is what a nightly job runs (e.g. a systemd user timer). It makes a fresh worktree of
`origin/master` (or the ref given), installs its dependencies from the lockfile, reads the sign-ins from the key store
and an env file outside the repository (`~/.config/taskdesk/chat-canary.env`: `CANARY_CODEX_HOMES`, `CANARY_AGY_HOMES`,
`CANARY_ENGINES`, `CANARY_PUBLISH_STATUS=1`; key names in `CANARY_SECRET_*` or `CANARY_CLAUDE_TOKENS_CMD`), runs the
canary and keeps the report under `~/.taskdesk/chat-canary/<run>` with `latest` pointing at the newest. When
`CANARY_PUBLISH_STATUS=1` is set, it also publishes a GitHub commit status (`context: "chat-canary"`, `success` or
`failure`) on the tested commit so `promote.yml` on GitHub Actions can enforce the 24 h release gate.

`scripts/chat-canary-gate.mjs` is the cheap gate for a Taskdesk scheduled check right after it: on a fresh green report
with no stream drift and no open `chat-canary` GitHub issue it prints `TASKDESK_SKIP` and exits 1 (zero AI cost). On a
red report, unknown raw-stream event types, a missing or stale report (> 26 h), or a green report while a `chat-canary`
issue is still open, it exits 0 with the matrix so the agent wakes up, verifies that the failure is real, opens or
updates one GitHub issue, and closes it once the canary is green again.

## Release gate

`scripts/release-status.mjs` reports the current chat-canary gate state (`canaryGate` in `scripts/release-lib.mjs`),
and `scripts/promote.mjs plan` (used by `.github/workflows/promote.yml`) blocks both **beta** and **stable** promotions
unless:

1. a green chat canary with at least one passing scenario ran within the last **24 hours** (read from the newer of
   `~/.taskdesk/chat-canary/latest/result.json` or GitHub's `chat-canary` commit status on the branch), and
2. no GitHub issue labelled `chat-canary` is open.

If a release must ship despite a red or stale canary (e.g. a single third-party provider outage with maintainer
approval), pass `-f skip_canary=true` in `promote.yml` (or `--skip-canary` to `scripts/promote.mjs plan`), which
records a warning in the plan.

## Adding a scenario

Every bug in a chat that a scenario could have caught gets one, before or with its fix. Add it to
`chat-canary.scenarios.json`: a `send` first, then the actions and an `expect` after each of them. Ask for code words
the agent must repeat, so a check never depends on wording. `node scripts/chat-canary.mjs --check`,
`node --test scripts/chat-canary-lib.test.mjs`, and `node scripts/chat-e2e.mjs` check the catalog and web UI path.
Then run the new scenario once on every live engine (`--scenarios <id>`).

## Next

- Render the same scenario catalog in the iPhone (`ios/TaskdeskUITests`) and Android instrumented UI tests.
