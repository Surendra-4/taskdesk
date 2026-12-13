---
paths:
  - "web/settings.cases.json"
  - "web/settingstree.ts"
  - "web/App.tsx"
  - "web/Settings.tsx"
  - "ios/Taskdesk/SettingsTree.swift"
  - "ios/Taskdesk/NewTaskView.swift"
  - "android/app/src/main/java/dev/taskdesk/mobile/SettingsTree.kt"
  - "android/app/src/main/java/dev/taskdesk/mobile/ui/SettingsScreen.kt"
---

One Settings for every app: the web and desktop app, the iPhone and Android show the same groups (Preferences, AI, Access, Devices, Taskdesk), the same sections in the same order with the same labels, and on every page in the spec's `pages` the same blocks and rows in the same order. The desktop/web Settings is the basis.

- **The source is `web/settings.cases.json`.** `sections` lists every section with its group, `pages` each page's blocks (`title`, `""` for the block without one) and rows. `on` names the apps that show an entry; an entry not on all three says why in `why`. Labels are the English source texts (the tr keys; the German comes from each app's table).
- **Every settings change (add, rename, move, remove) changes the spec and the web, the iPhone and Android in the same PR.** A rename in one app only fails that app's test; a rename in the spec only fails every app until all follow.
- **`why: "later"`** marks parity debt: the entry belongs on that app and is still to be built. Any other `why` says why an app cannot have it (keys on a keyboard, windows on the computer, the phone's own push).
- **Runtime hiding is allowed, moving or renaming is not.** An app may leave an entry out where it does not apply (a shared server, admins only, a feature switch, the demo, the desktop app), never put it in another place or give it another name. The web's list is built by `webSettingsSections` (`web/settingstree.ts`): App passes only what it adds (a state, a key, its own id: Connectors is `logins` with several people, the phone app a tab of Environments, Keys a tab of Passwords and keys where the server has password vaults) or `false` to hide one; a label or a group cannot be passed. Pages inside a section (a messenger, GitHub, Per folder, Load, Import) are children and not in the spec's list.
- **The three tests:** `web/settingstree.test.ts` (the web's list against the spec, every page's rows and blocks in `SETTINGS_INDEX` of `web/settingssearch.ts` in the spec's order and block, each label shown in `web/`, every partial entry with a `why`), `ios/TaskdeskTests/SettingsTreeTests.swift` and `android/app/src/test/java/dev/taskdesk/mobile/SettingsTreeTest.kt`, each against the same file. A phone checks the pages of the sections it shows: a section still `later` there has no page in its tree yet, and once it is on that phone every row of its page counts. Keep `SETTINGS_INDEX` in page order: its order is what the web test reads.
