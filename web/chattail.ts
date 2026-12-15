// The end of a chat for loading it ahead (App.tsx prefetch): a task not open yet needs only its last events and its
// cards, not a long history (the server builds it: store.ts eventsPage). The open task loads a page, older pages on
// scroll-up. Pure; shared
// with the server (routes/tasks.ts); tested in chattail.test.ts.

/** How many of the last events a chat loaded ahead keeps. */
export const CHAT_TAIL = 60;

/** How many events the open chat loads at a time (its newest page, then older pages as the person scrolls up): about
 *  350 rows of a Bot's chat, more than the chat draws at first (chatwindow.ts WINDOW). */
export const CHAT_PAGE = 3000;

/** How many events all loaded chats may hold together before the ones looked at longest ago are cut back to their
 *  end (App.tsx trimRef, chatload.ts chatsToTrim): a day with a few Bots open kept 200 MB of chats otherwise. */
export const CHAT_CAP = 20000;

/** A page's `limit` (or the older `tail`) parameter: a whole number from 1 to 5000, else none (the whole chat). */
export function tailParam(v: string | null): number | undefined {
  const n = v ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 && n <= 5000 ? n : undefined;
}
