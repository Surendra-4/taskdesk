# Memory

Taskdesk keeps one memory per person that every model shares: Claude Code, OpenAI Codex, Google Antigravity, OpenRouter and local models. A note one model saves, the next one reads, also when a task switches model in the middle or a new task starts on another one.

## What it is

A folder of plain Markdown files in the person's home, by default `~/.taskdesk/memory`:

- one fact per file, `<name>.md`, with frontmatter:

  ```markdown
  ---
  name: merge-without-asking
  description: Taskdesk PRs the person asked for: merge and deploy after green CI, no card
  metadata:
    type: feedback          # user | feedback | project | reference
    updated: 2026-12-07
    source: task:abc123     # who wrote it: a task, the person, claude-code (imported)
    project: /home/alice/Source/app   # optional: the note only matters in this folder
  ---

  Merge and deploy after CI is green.

  **Why:** the person said so on 2026-12-01.
  ```

- a note that exists keeps its own name: a `name` that is the file name of a note in the store (with or without `.md`, also one Claude Code wrote, such as `feedback_testing`, or an import's `<name>--<project>`) updates that note;
- a new note's name is lower-case kebab, made from the `name` given or else the description; text with letters of another script (Bengali, Japanese, …) gets what is left of that, or `note`, then `-` and the first 8 hex of the sha1 of the text (case, Unicode form and spaces folded), so two different notes never share a name and the same text keeps its note, and its index line shows the original words as the title;
- `MEMORY.md`, the index: one line per note, `- [Title](name.md) — hook`.

This is exactly the format of Claude Code's own auto memory, so Claude Code uses the folder natively and nothing has to be converted.

| Type | For |
| --- | --- |
| user | who the person is: role, preferences, people |
| feedback | how agents should work (with the why) |
| project | ongoing work, goals, decisions, dates (with the why) |
| reference | where something is: a URL, a dashboard, a ticket |

## How each model uses it

| Engine | Reads | Writes |
| --- | --- | --- |
| Claude Code on this server or computer | natively: its sessions get `autoMemoryDirectory` = the store, so Claude Code loads `MEMORY.md` and its own memory rules as usual | natively, or with `memory_save` |
| Codex, Antigravity, Claude Code on another place (SSH, the person's computer) | the index at the start of every turn (`memoryNote` in `server/prompts.ts`, at most 4 KB: notes of the task's folder first, then feedback and user notes, then the newest) and `memory_search` / `memory_read` | `memory_save`, `memory_forget` |

The four tools are taskdesk tools (`server/tools.ts`), so every engine has them, also after a switch. `memory_save` checks what a note may hold:

- a type, a one-line description (≤ 200 characters), the fact (≤ 4 KB);
- a why for feedback and project notes;
- no secrets (private keys, API keys and tokens, a password written out);
- no near duplicate: a note that says nearly the same is refused with its name, so the agent updates that one (same name = update), unless it says `new: true`;
- at most 300 notes.

A forgotten note goes to `.trash/` (restore in Settings › Memory; the last 200 for 180 days) and leaves a tombstone in `.tombstones.json`. A restored note gets a time newer than its tombstone, so the sync keeps it and brings it back on the other side too.

## Claude Code's own memory comes in

Claude Code keeps memory of its own in `~/.claude/memory`, in `autoMemoryDirectory` and in every project's `~/.claude/projects/<project>/memory`. Taskdesk imports them into the store at start, every 6 hours, before every sync from the person's computer, and with Import from Claude Code (Settings › Memory, `POST /api/memory/import`):

- a note that is new or changed since the last import comes in (`.imported.json` keeps what came in and which file each note came from); a note from a project's folder says which project in its `source` and is scoped to that folder (`project`, when the folder still exists), so it only shows there;
- two folders with a note of the same name (two projects' `user_role.md`) keep both: the second one comes in as `<name>--<project>`;
- the newer copy wins when the store has the same name from the same place (the older one goes to the trash); a note the store forgot after it last changed stays forgotten;
- a note with a secret (a key, token or password written out) never comes in: the store goes to every model, Claude Code's own folder only to Anthropic. `lint.secrets` names such notes in the store (Claude Code can write them natively), and the nightly run takes the secret out;
- Claude Code outside Taskdesk (a terminal) is pointed at the store too: `~/.claude/settings.json` gets `autoMemoryDirectory: ~/.taskdesk/memory` (or `TASKDESK_MEMORY_DIR`), only when it was unset or one of Claude Code's own folders (never a folder the person chose; the file before is kept as `settings.json.before-taskdesk-memory`; a settings file that is a link stays a link, the change goes to the file it points at). Only the service does this, by the person's mode; the sync from the computer only imports.

## Modes

Settings › Memory (⇧J, ⌘K "Memory"; agents: `POST /api/settings` with `{memory}`), each person's own:

- **Taskdesk memory** (default): as above.
- **Each model its own**: Claude Code keeps its own memory; the other models get none from Taskdesk; no memory tools.
- **Off**: no memory, also Claude Code's own is off (`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`).

Picking "each model its own" or "off" gives Claude Code its own folder back at once (`autoMemoryDirectory` as it was before, or unset; only while it still points at the store). Picking Taskdesk memory again imports and points it at the store again.

`TASKDESK_MEMORY=off|native` sets it for everyone of a service; `TASKDESK_MEMORY_DIR` moves the store (single user only); `TASKDESK_MEMORY_IMPORT=off` stops the import timer.

Private sessions (the computer's private side) keep their own folder (`<data>/private-memory`) and never touch the store: Settings › Memory there shows that folder, and the private side neither imports nor points Claude Code anywhere. Incognito tasks have no memory.

## The nightly run keeps it right

The nightly retro (server mode, `kit/retro/NIGHTLY.md` step 5) works on the memory every night, with the same tools on any model:

1. reads `GET /api/memory` (notes, `lint`: duplicates, notes over the limits, missing types or index lines, paths that are gone, the index size) and imports Claude Code's memory;
2. captures: `GET /api/memory/day?since=` gives the person's messages of the day across their tasks, each with the agent's text before it; corrections, confirmed ways of working, preferences, decisions and lasting facts become notes (an existing note is updated, not doubled);
3. cleans up: merges duplicates, fixes contradictions (the newer fact wins), removes stale notes (a path or tool that is gone, a finished one-off), splits notes over the limits; a rule for every project goes to the morning card as a proposal for the person's rules;
4. keeps the index under 4 KB;
5. says on the morning card what changed. Every change can be undone (the trash).

## Sync between the person's computer and the server

`taskdesk memory sync` (kit, every 10 minutes from the computer's sync job; `kit/docs/server.md` "Memory") keeps the computer's store and the server's the same: the newer file wins, `MEMORY.md` is merged, and a forgotten note goes to the trash on the other side too (its tombstone).

## Where it is in the code

- `kit/lib/memstore.mjs`: the store and its rules (no dependencies; also the command `taskdesk memory list|get|search|brief|save|forget|restore|reindex|lint|import --json`). Tests `kit/test/memstore.test.mjs`.
- `server/memory.ts`: the mode, what a Claude Code session gets, the index for other engines, the import timer; on a shared server every operation runs as the person (`taskdesk memory <op> --json` through the wrapper), since only they may read their home. Tests `server/memory.test.ts`.
- `server/routes/memory.ts`: `/api/memory` (list, search, notes, day, import, reindex), the person's own or their agents'.
- `server/memoryday.ts`: the day's messages for the curator.
- `web/Memory.tsx`: Settings › Memory.
- `kit/lib/memsync.mjs`, `kit/lib/memory-io.mjs`: the sync, with tombstones.
