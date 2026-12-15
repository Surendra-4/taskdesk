// Caches for what the app derives from a chat's events. A long chat (20k+ events) is walked by several parts on every
// live event (the chat, the details panel, the dock); the work per event (regexes over its text) and the whole walk per
// list are the same as last time unless the event or the list changed. Events and lists are never changed in place (a
// change is a new object, web/eventstore.ts), so a WeakMap keyed on them is safe and lets go of what is no longer shown.

/** `fn` once per event object (or any object): the same object gives the same result. */
export function perEvent<E extends object, T>(fn: (e: E) => T): (e: E) => T {
  const cache = new WeakMap<E, T>();
  return (e) => {
    if (cache.has(e)) return cache.get(e) as T;
    const v = fn(e);
    cache.set(e, v);
    return v;
  };
}

/** `fn` once per list object and key (the other arguments, as one string): every part that shows the same list shares
 *  one walk. */
export function perList<L extends object, A extends unknown[], T>(fn: (list: L, ...args: A) => T, key: (...args: A) => string = () => ""): (list: L, ...args: A) => T {
  const cache = new WeakMap<L, Map<string, T>>();
  return (list, ...args) => {
    let m = cache.get(list);
    if (!m) cache.set(list, (m = new Map()));
    const k = key(...args);
    if (m.has(k)) return m.get(k) as T;
    const v = fn(list, ...args);
    m.set(k, v);
    return v;
  };
}
