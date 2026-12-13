---
paths:
  - "web/InboxPage.tsx"
  - "web/mailcompose.ts"
  - "web/mailview.ts"
  - "web/public/channels/**"
  - "server/inboxsync.ts"
  - "kit/lib/inboxsync.mjs"
  - "server/inbox.ts"
  - "server/inboxsend.ts"
  - "server/inboxsend.test.ts"
  - "server/routes/inbox.ts"
  - "web/inbox-rules.ts"
  - "server/inbox.test.ts"
  - "web/inbox-rules.test.ts"
  - "kit/test/inboxsync.test.mjs"
---

Cancelling a scheduled reply preserves a newer draft and restores a still-future snooze if the conversation is still in Done and has no new snooze. See `server/inboxsend.test.ts`.

The Inbox (docs/inbox.md): every message other people send the person, in one list like Superhuman (`#/inbox`, G M; `web/InboxPage.tsx`, channel logos in `web/public/channels/`): a conversation opens with its whole thread (mail thread, Slack sub-threads nested, plain chats as far back as known) and the chat of its own agent beside it. Taskdesk reads Gmail and Slack itself in code every 2 minutes with the person's own connector sign-ins, no agent or model call (`server/inboxsync.ts`, `kit/lib/inboxsync.mjs` run as the person, a cursor per channel in `source.sync`, `POST /api/inbox/sync`, `GET /api/inbox/connectors` for one-click channels; `TASKDESK_INBOX_SYNC=off`); other channels can be filled through `POST /api/inbox/threads` (`server/inbox.ts`, `server/routes/inbox.ts`, rules in `web/inbox-rules.ts`). Send on Gmail and Slack sends the approved text in code too (`sendInCode`, Gmail reply-all in the same thread, Slack always as a thread reply); other channels through the conversation's agent. Each conversation's agent sorts it (Needs you, Draft ready, Handled, FYI, Done) by the person's sorting rules (`rules`, `POST /api/inbox/rules`, person only) and its memory; The Inbox mirrors the mailbox both ways: Done, snooze, read and unread go to Gmail in code (Slack: read), and the Gmail inbox (archived, back, read) comes back with every sync (`mirrorActions`, `mirrorInCode`, `applyMirror`). The list is one thin line per conversation, a thread is a Superhuman-style stack (`foldThread`). A row whose session the person wrote to (`listed`) shows that session's own row mark (`RowMark`, `markOf` from App's `inboxMark`): the wave while it works, "?" when it is their turn, the same as in the task lists; untouched sessions show none. Each conversation has its own session (`thread.task`, `channel: 'inbox'`, hidden from the lists, no push or orchestrator): a new incoming message starts it at once on a cheaper model (`draftModel`, Sonnet on Claude; `auto` in inbox.json, Channels and style › Drafts on their own), it researches and writes the draft or says what it needs (`waits`), and its reasoning is its chat; Send goes to it and it sends only the exact text (`sendNote`, then `/sent`). Each channel has its own writing-style profile, studied in a session of its own when the channel is added (`styleStudyPrompt`, fixed `STYLE_SECTIONS`) and given to each conversation's agent (`inboxThreadNote` in `prompts.ts`, `inboxAppend` in `runner.ts`). Tests `server/inbox.test.ts`, `web/inbox-rules.test.ts`, `kit/test/inboxsync.test.mjs`.

New mail uses the same recipient separators for address parsing, contact suggestions and validation (`splitAddressList` in `web/mailview.ts`). A comma inside a quoted display name stays part of that recipient, including while the name is still being typed.

Gmail gives each mail part's own bytes: a text part reads in the charset its Content-Type names (`partText` in `kit/lib/inboxsync.mjs`), UTF-8 when it names none or one the runtime does not know.

Slack follow-ups: `slackHits` accepts replies from either side in a thread already in this source's `known` keys. The other person's reply can reopen an answered thread without another mention. Match the whole thread key, never the channel alone (`server/inbox.test.ts`).

See also (notes that name the same files; read them before you change shared rules): `cards-web`.

Send timing (`server/inboxsend.ts`): the clock reads the cached outbox. Creating or restoring a waiting send publishes it to that cache only after the atomic write succeeds. A rejected request must never send later. Tests in `server/inboxsend.test.ts`.
Instant actions: Send (reply, forward, new mail, send later), Archive, Later, Trash, Star and Read/Unread act on the first frame and do the work in the background. A star or label that changes back later (Z, a failed call) changes only the conversation it was set on: after J/K the conversation on screen keeps its own (`toggleLabel` in `web/InboxPage.tsx`). Send clears the compose, hides the thread and opens the next one; the toast (`SendingToast`, `web/SendTiming.tsx`) shows the undo window at once, and Undo (Z) brings back the thread with its draft and cancels the held send (also while the first `POST /api/inbox/outbox` is still in flight). A reply with an undo window moves the thread to `done` locally at once and mirrors the archive to the mailbox only when the send goes out (`server/inboxsend.ts`), so Undo never touches the mailbox. With undo off, `POST /api/inbox/outbox` starts the send in the background and returns `sending`. Tests `server/inboxsend.test.ts`, `web/sendlater.test.ts`.
