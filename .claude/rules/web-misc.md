---
paths:
  - "web/api.ts"
  - "web/optimistic.ts"
  - "web/tasksync.ts"
  - "web/Connectors.tsx"
  - "web/Places.tsx"
  - "web/Terminal.tsx"
  - "web/TerminalLazy.tsx"
  - "web/termkeys.ts"
  - "web/LinkPicker.tsx"
  - "web/Artifact.tsx"
  - "web/Attach.tsx"
  - "web/Team.tsx"
  - "web/team.ts"
  - "server/routes/notify.ts"
  - "web/notify.ts"
  - "server/mode.ts"
  - "web/mode.ts"
  - "web/icons.tsx"
  - "web/Logo.tsx"
---

More in `web/`: `api.ts` (calls to the service), `optimistic.ts` (instant UI), `tasksync.ts` (the task list's full loads: after a reconnect until one works, every minute, when the window shows again), `Connectors.tsx` (⇧M), `Places.tsx` (⇧P), `Terminal.tsx` (paste outside the Mac: Ctrl+V, Ctrl+Shift+V and Shift+Insert go to the browser's paste instead of xterm.js's ^V, `termkeys.ts`; right click copies the selection, else pastes; #1827; xterm.js is about 320 kB, so it loads in a chunk of its own the first time a terminal opens: import `TerminalPane` from `TerminalLazy.tsx`, never from `Terminal.tsx`, and take `TermSpec` with `import type`), `LinkPicker.tsx` (L), `Artifact.tsx` (V), `Attach.tsx`, `Team.tsx` + `team.ts` (multiplayer), `notify.ts` (browser notifications), `mode.ts` (texts for Mac or server), `icons.tsx`, `Logo.tsx`.

See also (notes that name the same files; read them before you change shared rules): `http-server-routes`, `web-push`, `server-mode-install`, `media-images`, `first-start-tour`, `setup-checklist`, `task-list-sync`, `bots`.
