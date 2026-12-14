// A mail client's quote header by its shape, in any language (#2484, #3060): the line names the sender's <address>,
// has a date or time beside it and ends with ":", right above "> " lines. "Le lun. 14 déc. 2026 à 10:15, Jane Weber
// <jane@example.com> a écrit :", "El lun, 14 dic 2026 a las 10:15, Jane (<jane@example.com>) escribió:". Only the
// header: the person's own words between quoted lines are not part of it. Shared by kit/lib/inboxsync.mjs (the Inbox)
// and server/email.ts (the Email channel). Pure, no dependencies.

/** An address in <…>, also when the line wraps right after the "<" ("Ada <" / "ada@example.com>"). */
const BRACKETED = /<\s?[^\s<>@]+@[^\s<>]+>/
const namesSender = (s) => s.length <= 400 && BRACKETED.test(s) && /\d/.test(s.replace(BRACKETED, '')) && /:\s*$/.test(s)
const isQuote = (l) => /^\s*>/.test(l)
/** The next line with text is a "> " line. */
const quoteBelow = (lines, i) => isQuote(lines.slice(i).find((l) => l.trim()) ?? '')

/** How many lines (0, 1 or 2) at `lines[i]` are such a header. Two when the client wrapped it in or right before the address. */
export function quoteHeadAt(lines, i) {
  const l = lines[i] ?? ''
  const n = lines[i + 1] ?? ''
  if (isQuote(l)) return 0
  if (namesSender(l) && quoteBelow(lines, i + 1)) return 1
  // Wrapped: the break is in or right before the address; else the first line is the person's own ("At 10:" / "Ask Ada <…>:").
  if (n.trim() && !isQuote(n) && !/:\s*$/.test(l) && (l.includes('<') || n.trimStart().startsWith('<'))
    && !namesSender(n) && namesSender(`${l.trimEnd()} ${n.trim()}`) && quoteBelow(lines, i + 2)) return 2
  return 0
}
