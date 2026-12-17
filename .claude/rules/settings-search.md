---
paths:
  - "web/settingssearch.ts"
  - "web/settingssearch.test.ts"
---

Search in Settings (`web/settingssearch.ts`, tested): the box on top of the sections (/ or ⌘F; ⌘ alone on the Mac, never ⌃⌘F, the system's full screen: `onlyModKey`) finds every row of every section, not only the section names: a hand-written index (`SETTINGS_INDEX`, each row with the words people type for it and where it shows: server, Mac, several people, desktop app) plus the connector catalog; typos and word starts count, a hit opens its section and the row glows (`findRow`). ⌘K lists the same hits below its commands. `settingssearch.test.ts` fails when a `SetRow`/`SetSwitch`/`SetGroup`/`SetTitle` label in `web/` is missing from the index: a new setting goes into the index too.
