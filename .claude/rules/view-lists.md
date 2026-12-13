---
paths:
  - "web/view.ts"
  - "ios/Taskdesk/API.swift"
  - "web/view.cases.json"
  - "web/view.test.ts"
  - "ios/TaskdeskTests/ViewTests.swift"
  - "server/suggestcards.test.ts"
---

`web/view.ts`: the list a task shows in (Needs input, Working, Workflows, Reminders, Archived) and `needsYou`; one rule for the web, the Mac app and the server's push (`push.ts`). The iPhone has it again in Swift (`TaskItem.view` in `ios/Taskdesk/API.swift`). Both run the cases of `web/view.cases.json` (`web/view.test.ts`, `ios/TaskdeskTests/ViewTests.swift` in the iOS CI): change them together. A schedule never hides an agent at work: Workflows only while the task is idle between runs. `Task.asking` (an open card: Needs input even while the agent works) is kept by the server (`waitsOnCard` in `server/store.ts`): a question or Mac command card counts at once, a suggestion card of Taskdesk (bug report offer, merge, split, move, budget, …) only while the agent does not work, so a working task stays in Working; a merge card waits while its task or one of its open side chats works (`sideChatWorks`, read only for an open merge card), and a side chat that starts, stops, is archived or deleted updates its main task (`syncAsking(main, false)`: no card opened, so a reminder stays) (tests `server/suggestcards.test.ts`, `server/asking.test.ts`, `server/streams.test.ts`).

See also (notes that name the same files; read them before you change shared rules): `android-app`, `bots`.
