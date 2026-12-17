// Which device a text is about. Two different things:
// - the viewer's own device (`clientOs`): where this page runs, so a setup step can say what works here;
// - the person's paired computer (`computerName`): Mac, Windows PC or Linux computer, from what it said when it
//   connected (macchannel.ts keeps `platform` per paired computer; missing = Mac, all older ones are Macs).
// Pure apart from `clientOs()`, which reads navigator; the server imports the words from here too. Tested in device.test.ts.

export type ClientOs = 'mac' | 'windows' | 'linux' | 'ios' | 'android' | 'other';
export type ComputerPlatform = 'mac' | 'windows' | 'linux';

/** The OS of a user agent (`platform`: navigator.platform, which tells an iPad that says "Macintosh" by its touch). */
export function osOf(ua: string, touch = false): ClientOs {
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Mac OS X|Macintosh/i.test(ua)) return touch ? 'ios' : 'mac';
  if (/Linux|X11|CrOS/i.test(ua)) return 'linux';
  return 'other';
}

/** The OS of the device this page runs on. */
export function clientOs(): ClientOs {
  if (typeof navigator === 'undefined') return 'other';
  return osOf(navigator.userAgent, (navigator.maxTouchPoints ?? 0) > 1);
}

/** A computer platform from what a computer or a request says ("darwin", "win32", "macOS", …); undefined when unknown. */
export function normPlatform(x: unknown): ComputerPlatform | undefined {
  if (typeof x !== 'string') return undefined;
  const v = x.trim().toLowerCase();
  if (['mac', 'darwin', 'macos', 'osx'].includes(v)) return 'mac';
  if (['windows', 'win32', 'win'].includes(v)) return 'windows';
  if (v === 'linux') return 'linux';
  return undefined;
}

/** The paired computer by its platform: "Mac", "PC", "Linux computer"; "computer" when unknown. */
export function computerName(p?: ComputerPlatform | null): string {
  return p === 'mac' ? 'Mac' : p === 'windows' ? 'PC' : p === 'linux' ? 'Linux computer' : 'computer';
}

// ---------- a computer's display name (the rule: people only ever see this one) ----------

/** A hostname as a name a person says: without the network's suffix ("Alices-MacBook-Pro-2.fritz.box"). A name made from
 *  a written one (capital and small letters) gets its spaces back: "Alices MacBook Pro", Ubuntu's "alice-Latitude-5420"
 *  "alice Latitude 5420". Only a Mac's name (a Mac model word in it, `MAC_NAME`) also loses the "-2" a name clash on the
 *  network added; elsewhere the number is the model's. Plain hostnames ("ip-10-0-1-5", "DESKTOP-7QK2F1M", "alices-mac")
 *  and IP addresses stay as they are. Same rule in iOS ComputerName.swift and Android ComputerName.kt. */
/** A name macOS made: it has a Mac model word (MacBook, iMac, Mac mini, Mac Studio, Mac Pro). */
const MAC_NAME = /(^|-)(i?mac|macbook)(-|$)/i;

export function prettyHost(host: string): string {
  const h = host.trim();
  if (!h || /^[\d.]+$/.test(h) || h.includes(':')) return h;
  const first = h.split('.')[0] || h;
  if (!/[a-z]/.test(first) || !/[A-Z]/.test(first)) return first;
  const name = MAC_NAME.test(first) ? first.replace(/-\d+$/, '') : first;
  return name.replace(/[-_]+/g, ' ').trim() || first;
}

/** The name a computer is shown with everywhere (web, desktop app, phones, pushes): the name its own system gives it
 *  (`label`: macOS's Computer Name "Alice's MacBook Pro", Linux's pretty hostname), else its hostname made readable.
 *  The raw hostname and the network's name stay for matching only (`sameComputer`), never on screen. */
export function computerLabel(c: { label?: string | null; hostName?: string | null; host?: string | null; name?: string | null }): string {
  const l = c.label?.trim();
  if (l) return l;
  return prettyHost(c.hostName || c.host || c.name || '');
}

/** A label a computer sent in its hello: one line, no control characters, at most 80 characters; undefined when empty. */
export function cleanLabel(x: unknown): string | undefined {
  if (typeof x !== 'string') return undefined;
  const v = x.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return v || undefined;
}
