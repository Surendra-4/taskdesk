---
paths:
  - "server/runner.ts"
  - "web/Chat.tsx"
---

Rewind, fork, queued messages (like Claude Code desktop): each person message stores its Claude Code `uuid` and `parentUuid` (`Inbox` in `runner.ts`). `rewind` restores files (`rewindFiles`, file checkpointing is on) and/or the conversation (later events get `hidden`, the next turn resumes with `resumeSessionAt`); `forkAt` copies the session (`forkSession`); `cancelQueued` takes back a message the agent has not read. Code rewind works for Claude tasks here, on other places and on the person's Mac (the control session in `withSession` runs where the turns run: `remoteSpawner` over SSH, which forwards `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING`, or `macSpawner`); not for Codex. A fork of a task on another place starts a new session with a handover note. UI: hover actions and `RewindDialog` in `web/Chat.tsx` (⇧R), code-block copy in `md.tsx`, scheduled runs with delete in `Panel.tsx`.

A turn's opening messages always reach Claude Code first: its own message, then the ones held after a "Send now". A message that arrives while the turn is still starting (routing, uploads, login) waits behind them as a queued message (`Inbox` in `runner.ts`).

Where a message sits (`parentOf`, the rewind point): a single-user service reads it with the SDK's `getSessionMessages`; everywhere else it reads the entry from the session file where the session runs (`parentFromSessionFile`, readers in `server/sessionfile.ts`, tests `sessionfile.test.ts`): a shared server as the person (`readSessionFile`), another place over SSH in the mirror (`$HOME/.taskdesk-mirror/claude`), the person's computer through `execOnMac` (`CLAUDE_CONFIG_DIR` or `~/.claude`). The `parentUuid` noted from the stream is only the fallback (file or computer not reachable): after a stopped turn Claude Code chains the next message to an entry of its own ("No response requested.") and never writes the last entry the stream showed, so resuming there failed with "No message found with message.uuid of: …".

Other engines (Antigravity, other ACP agents, Taskdesk's own loop; Codex without a turn checkpoint): rewind restores the conversation only. The later events get `hidden`, the session is reset with `lostSession: true`, and the next turn starts a new session with the conversation before that message (`transcript`, which skips hidden events and starts at the latest compaction summary). A manual `/compact` on a generic ACP agent works the same way: its summary becomes a `compact` row and the next session hears it. Tests: `runner.test.ts`.
