/** The agent's references in its messages (like Claude's), both plain text the agent writes at the start of a message:
 *
 *   [On: Fix the offline start]          ← the part of the task it works on (a small label above the message)
 *   [Replying to Alice's message]        ← the message of the person it answers (quote.ts's format)
 *   > first words of that message
 *
 *   The agent's own text
 *
 *  The chat shows the label, the quote as a block that jumps to the message, and "1 reply" under the person's message.
 *  The agent's quote need not match the message exactly: the newest person message that contains its first words
 *  counts. Pure; tested in cite.test.ts. */
import { perEvent } from "./evcache.ts";
import { splitQuote, type Quote } from "./quote.ts";

const ON = /^\[On: ([^\]\n]{1,80})\]\n+/;

/** An agent message's work-item label, its quote and the rest. */
export function splitCite(text: string): { on: string | null; quote: Quote | null; body: string } {
  const m = ON.exec(text);
  const on = m ? m[1].trim() : null;
  const rest = m ? text.slice(m[0].length) : text;
  const { quote, body } = splitQuote(rest);
  return { on, quote, body: quote ? body.trimStart() : rest };
}

const normText = (s: string) =>
  s
    .replace(/^\[Replying to [^\]\n]*\]\n(?:>[^\n]*\n?)+/, "")
    .replace(/[*_`>#]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** A person message's text as the quote search compares it (cached per event: a long chat has thousands). */
const normOf = perEvent((e: { text?: string }) => normText(e.text ?? ""));

/** The person message the agent's quote means: the newest one at or before `before` (an index into `events`) whose text
 *  contains the quote's first words (up to 60 characters, "…" dropped). */
export function citedEvent<E extends { id: string; kind: string; text?: string; by?: string; hidden?: unknown }>(events: E[], quote: Quote, before = events.length): E | undefined {
  const key = normText(quote.excerpt.replace(/\s*…$/, "")).slice(0, 60);
  if (key.length < 3) return undefined;
  for (let i = Math.min(before, events.length) - 1; i >= 0; i--) {
    const e = events[i];
    if (e.kind === "user" && !e.hidden && (!e.by || e.by === "person" || e.by === "coordinator") && normOf(e).includes(key)) return e;
  }
  return undefined;
}

/** The quote at the start of an agent message, cached per event. */
const quoteOf = perEvent((e: { text?: string }) => splitCite(e.text ?? "").quote);

/** For each person message the agent cites: the agent messages that cite it, in order (for "N replies"). */
export function repliesTo<E extends { id: string; kind: string; text?: string; by?: string; hidden?: unknown }>(events: E[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  events.forEach((e, i) => {
    if (e.kind !== "assistant" || e.hidden || !e.text) return;
    const quote = quoteOf(e);
    const src = quote && citedEvent(events, quote, i);
    if (src) (out[src.id] ??= []).push(e.id);
  });
  return out;
}
