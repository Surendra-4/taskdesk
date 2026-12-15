---
paths:
  - "web/route.ts"
  - "web/TaskPages.tsx"
  - "web/Page.tsx"
---

Pages with an address (`web/route.ts`, tested; no router library): `#/settings/<section>`, `#/welcome`, `#/todos`, `#/later` and `#/scheduled` (the old `#/workflows` still works; on a wide screen Later and Scheduled are pages, `web/TaskPages.tsx`: G R / G F, ⌘4 / ⌘5 and their sidebar rows open them, a row opens its task and the sidebar's list stays on its view; the phone keeps them as segments), `#/bots`, `#/bots/new[/<template>]`, `#/bots/<task id>` (a Bot's settings). App holds the route in state (`go`, `back`, `closePage`); opening a page pushes a history step, switching Settings sections replaces it; Back and Esc go back, a reload keeps the page, old `#settings=<id>` links still work. Hire a Bot and Bot settings are `Page`s (`web/Page.tsx`: back link, title, content in one card) in the chat's place, the sidebar stays. Confirmations, small pickers (⇧P for one task, remind, model) and the palette stay dialogs.

See also (notes that name the same files; read them before you change shared rules): `scheduled-jobs`.

An agent's `ui` open_artifact with url `#/settings/<section>` (`settingsSection` in `web/route.ts`) is kept per task (`settingsAsks` in `App.tsx`, not in `previews`, so it never loads as an `ArtifactPane`): it waits in its task when another task (or none) is open and opens as Settings beside the chat when the person comes to that task (one opening, #2702); afterwards the Preview chip and V open it again. A newer page in the task's preview takes its place (issue #1127).
