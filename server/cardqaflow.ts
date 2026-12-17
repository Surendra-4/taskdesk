// Questions on a card, the effects (rules in cardqa.ts; docs/cards.md "Questions on a card"): the person's question is
// stored on the card and goes to the agent like an Explain (nothing picked, the card stays open, the task stays where it
// is); the agent's `card_answer` writes the answer into the card; a turn that ends without one takes the agent's chat
// text after the question as the answer. Tested in cardqa.test.ts.
import { getEvents, patchEvent, type CardQRef, type ChatEvent } from './store.ts';
import { addQuestion, answerFromChat, answerQuestion, defaultQuestion, openQuestion, type CardQuestion } from './cardqa.ts';
import { scheduleFlush } from './stackflow.ts';

export type AskTarget = { cardId: string; index?: number } | { stack: string; card: string; index?: number };

export type Asked = { question: CardQuestion; ref: CardQRef; chat: string; note: string; existing?: true };

/** Stores the person's question on its card. `text` empty: the ? button's default question. Null when the card or the
 *  option is gone, or the card no longer takes questions (a closed stack, a withdrawn card). */
export function askOnCard(taskId: string, t: AskTarget, text: string | undefined, who: string, by?: string, now = Date.now()): Asked | null {
  const events = getEvents(taskId);
  if ('stack' in t) {
    const ev = events.find((e): e is Extract<ChatEvent, { kind: 'stack' }> => e.id === t.stack && e.kind === 'stack');
    const card = ev?.cards.find((c) => c.id === t.card);
    if (!ev || !card || ev.closed || card.state === 'withdrawn') return null;
    const opt = t.index !== undefined ? card.options[t.index] : undefined;
    if (t.index !== undefined && !opt) return null;
    const q = text?.trim() || defaultQuestion(opt ? 'option' : 'card', opt?.label);
    const { list, question, existing } = addQuestion(card.qa, { q, ...(t.index !== undefined ? { option: t.index } : {}), ...(by ? { by } : {}) }, now);
    if (!existing) patchEvent(taskId, ev.id, { cards: ev.cards.map((c) => (c.id === card.id ? { ...c, qa: list } : c)) });
    const about = opt ? { label: opt.label, ...(opt.description ? { description: opt.description } : {}), kind: 'option' as const } : undefined;
    return { question, ref: { card: ev.id, stackCard: card.id, q: question.id }, chat: q, note: questionNote({ who, card: `[${card.id}] ${card.question}`, cardKind: 'stack card', about, id: question.id }), ...(existing ? { existing } : {}) };
  }
  const ev = events.find((e) => e.id === t.cardId);
  if (!ev || (ev.kind !== 'ask' && ev.kind !== 'done')) return null;
  const items = ev.kind === 'ask' ? ev.options : (ev.nextSteps ?? []);
  const item = t.index !== undefined ? items[t.index] : undefined;
  if (t.index !== undefined && (!Number.isInteger(t.index) || !item)) return null;
  const kind = ev.kind === 'done' ? 'next step' : 'option';
  const q = text?.trim() || defaultQuestion(item ? kind : 'card', item?.label);
  const { list, question, existing } = addQuestion(ev.qa, { q, ...(t.index !== undefined ? { option: t.index } : {}), ...(by ? { by } : {}) }, now);
  if (!existing) patchEvent(taskId, ev.id, { qa: list });
  const title = ev.kind === 'ask' ? ev.question : ev.summary.split('\n')[0].slice(0, 120);
  const about = item ? { label: item.label, ...(item.description ? { description: item.description } : {}), kind: kind as 'option' | 'next step' } : undefined;
  return { question, ref: { card: ev.id, q: question.id }, chat: q, note: questionNote({ who, card: title, cardKind: ev.kind === 'ask' ? 'question card' : 'done card', about, id: question.id }), ...(existing ? { existing } : {}) };
}

/** The note only the agent reads after the person's question (send's `explain`). */
export function questionNote(p: { who: string; card: string; cardKind: 'question card' | 'done card' | 'stack card'; about?: { label: string; description?: string; kind: 'option' | 'next step' }; id: string }): string {
  const about = p.about ? `the ${p.about.kind} "${p.about.label}"${p.about.description ? ` (${p.about.description})` : ''}` : 'the whole card';
  return `\n\n[Taskdesk: ${p.who} asked this on the ${p.cardKind} "${p.card}", about ${about}. A plain "Explain …" wants what it does, why you suggest it, the trade-offs and what happens without it. Answer with the card_answer tool (question "${p.id}"): plain words, short, standing on its own; it shows inside the card, under ${p.about ? `that ${p.about.kind}` : 'the card'}, not in the chat. Add media (a screenshot, before and after) when that shows it better. It is a question, not a choice: do not pick or do it, and do not put the card up again; ${p.who} decides on the card afterwards. Were you working on something else, go on with it after answering; else end your turn.]`;
}

type Found = { ev: ChatEvent; stackCard?: string; list: CardQuestion[] };

function findQuestion(taskId: string, id: string): Found | null {
  for (const ev of getEvents(taskId)) {
    if ((ev.kind === 'ask' || ev.kind === 'done') && ev.qa?.some((q) => q.id === id)) return { ev, list: ev.qa };
    if (ev.kind === 'stack') for (const c of ev.cards) if (c.qa?.some((q) => q.id === id)) return { ev, stackCard: c.id, list: c.qa };
  }
  return null;
}

function store(taskId: string, f: Found, list: CardQuestion[]) {
  if (f.ev.kind === 'stack') {
    patchEvent(taskId, f.ev.id, { cards: f.ev.cards.map((c) => (c.id === f.stackCard ? { ...c, qa: list } : c)) });
    scheduleFlush(taskId);
  } else patchEvent(taskId, f.ev.id, { qa: list });
}

/** The agent's card_answer. */
export function answerOnCard(taskId: string, id: string, text: string, media?: string[]): { ok: true; question: CardQuestion } | { ok: false; error: string } {
  if (!text.trim()) return { ok: false, error: 'The answer is empty.' };
  const f = findQuestion(taskId, id);
  if (!f) {
    const open = openQuestionsOf(taskId);
    return { ok: false, error: `No question "${id}" on a card of this chat.${open.length ? ` Open ones: ${open.map((o) => `"${o.question.id}" (${o.question.q.slice(0, 80)})`).join(', ')}.` : ''}` };
  }
  const list = answerQuestion(f.list, id, { text, ...(media?.length ? { media } : {}) })!;
  store(taskId, f, list);
  return { ok: true, question: list.find((q) => q.id === id)! };
}

/** Every question of the task still without an answer, with where it is. */
export function openQuestionsOf(taskId: string): { question: CardQuestion; card: string; stackCard?: string }[] {
  const out: { question: CardQuestion; card: string; stackCard?: string }[] = [];
  for (const ev of getEvents(taskId)) {
    if (ev.hidden) continue;
    if (ev.kind === 'ask' || ev.kind === 'done') for (const q of ev.qa ?? []) if (openQuestion(q)) out.push({ question: q, card: ev.id });
    if (ev.kind === 'stack') for (const c of ev.cards) for (const q of c.qa ?? []) if (openQuestion(q)) out.push({ question: q, card: ev.id, stackCard: c.id });
  }
  return out;
}

/** A turn ended: an open question whose message the agent read and answered in the chat instead of with card_answer
 *  gets that text as its answer, so the card does not wait forever. Only text after the question's own message and
 *  before the person's next one, skipping questions and messages still queued for a later turn. */
export function fillFromChat(taskId: string, now = Date.now()) {
  const events = getEvents(taskId);
  for (const o of openQuestionsOf(taskId)) {
    const i = events.findIndex((e) => e.kind === 'user' && e.cardQ?.q === o.question.id);
    if (i < 0) continue;
    const askEv = events[i];
    if (askEv.kind === 'user' && askEv.queued) continue;
    const texts: string[] = [];
    for (const e of events.slice(i + 1)) {
      if (e.kind === 'user' && e.queued) continue;
      if (e.kind === 'user' && e.by === 'person') break;
      if (e.kind === 'assistant') texts.push(e.text);
    }
    const a = answerFromChat(texts);
    if (!a) continue;
    const f = findQuestion(taskId, o.question.id);
    if (f) store(taskId, f, answerQuestion(f.list, o.question.id, { text: a, fromChat: true }, now)!);
  }
}
