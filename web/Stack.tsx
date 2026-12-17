// The decision stack on the web (docs/cards.md "Decision stack"): the card that waits now, with its prepared plain
// words and risks, its media (before and after), the person's questions and the agent's answers (CardQA.tsx), the keys
// (1–9 pick, ⌥1–9 or "?" a question on an option, ⌘I custom instructions, W explain, S skip, → next, ← back,
// B overview, Z undo), and the overview of
// every card with its state. The rules (which card, which order) are web/stack.ts; the server checks every pick.
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, sendKey, type StackCard, type StackSnapshot, type Task } from "./api.ts";
import { patchStackEvent } from "./eventstore.ts";
import { Badge, Button, CloseX, Kbd, Shimmer } from "./ui.tsx";
import { Md } from "./md.tsx";
import { Checkbox } from "./components/ui/checkbox.tsx";
import { Textarea } from "./components/ui/textarea.tsx";
import { ExplainBtn, LinkChips, MediaList, useExplainKey } from "./Chat.tsx";
import { AskField, QuestionThread } from "./CardQA.tsx";
import { useT } from "./i18n.ts";
import { safeHref } from "./links.ts";
import { record } from "./undo.ts";
import { inOverlay, isTyping } from "./typing.ts";
import { useOwns } from "./chatowner.ts";
import { myId } from "./team.ts";
import { flashNote } from "./shot.ts";
import { ariaKeys, modKey } from "./keys.ts";
import { stepOf, stepText } from "./keymap.ts";
import { STACK_INSTRUCTIONS_KEY } from "./keymap.data.ts";
import { DictationState, useDictationBox, useVoice, VoiceBar, VoiceError, VoiceMic } from "./Voice.tsx";
import { around, dictate } from "./voicetext.ts";
import {
  GRACE_MS,
  SKIP,
  applyPendingPicks,
  askingCard,
  countsOf,
  currentOf,
  decisionPhase,
  filterCountsOf,
  filterStackCards,
  graceCountdownSec,
  graceDueAt,
  nextAfter,
  positionOf,
  prunePendingPicks,
  resolvePickConflict,
  shownCards,
  stackLine,
  STATE_WORD,
  undoKind,
  unsentCards,
  waitingCard,
  waitsFor,
  type DecisionPhase,
  type PendingPick,
  type StackEv,
  type StackFilter,
} from "./stack.ts";
import { I } from "./icons.tsx";

/** A number key (1–9) for the open card (App.tsx sends it; Dock.tsx exports the same name). */
const DOCK_KEY = "taskdesk:dock-key";
/** The server's default question for explaining a whole card (server/cardqa.ts defaultQuestion('card')). */
const EXPLAIN_CARD_Q = "Explain this card before I decide.";

const STATE_TONE: Record<StackCard["state"], "neutral" | "outline" | "ok" | "bad" | "warn" | "now"> = {
  open: "outline",
  back: "warn",
  decided: "neutral",
  running: "ok",
  done: "neutral",
  failed: "bad",
  withdrawn: "outline",
};

export function StateBadge({ c }: { c: StackCard }) {
  const tr = useT();
  return (
    <Badge tone={STATE_TONE[c.state]} size="sm" className={`stack-state ${c.state}`}>
      {tr(STATE_WORD[c.state])}
    </Badge>
  );
}

/** The stack's card that waits now, the last thing in the chat's stream (Dock.tsx OpenCards). */
export function StackDock({ task, stack, onClose }: { task: Task; stack: StackEv; onUndo?: () => void; onClose: (stackId: string) => Promise<unknown> }) {
  const tr = useT();
  const root = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<string | null>(null);
  const [plain, setPlain] = useState(false);
  const [overview, setOverview] = useState(false);
  const [overviewFilter, setOverviewFilter] = useState<StackFilter>("all");
  const [monitorFilter, setMonitorFilter] = useState<StackFilter>("all");
  const [flushing, setFlushing] = useState(false);
  const [clock, setClock] = useState(() => Date.now());
  const [comment, setComment] = useState("");
  const [commentOpen, setCommentOpen] = useState(false);
  const [sendingComment, setSendingComment] = useState(false);
  const [explaining, setExplaining] = useState<string | null>(null);
  const [undoing, setUndoing] = useState<string | null>(null);
  const [undoIds, setUndoIds] = useState<string[]>([]);
  const commentButton = useRef<HTMLButtonElement>(null);
  const commentBox = useRef<HTMLTextAreaElement>(null);
  const [leftOut, setLeftOut] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Optimistic local picks and in-flight HTTP ids: applied on top of `stack.cards` so rapid sequential picks or lagging
  // WebSocket updates never bounce back to a card whose decision is already saving/processing.
  const [pendingPicks, setPendingPicks] = useState<Record<string, PendingPick>>({});
  const pendingRef = useRef<Record<string, PendingPick>>({});
  pendingRef.current = pendingPicks;
  const [inFlightIds, setInFlightIds] = useState<Set<string>>(() => new Set());
  const inFlightRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    setPendingPicks((prev) => {
      const next = prunePendingPicks(stack.cards, prev);
      pendingRef.current = next;
      return next;
    });
  }, [stack.cards]);
  const effectiveStack = useMemo<StackEv>(
    () => ({ ...stack, cards: applyPendingPicks(stack.cards, pendingPicks) }),
    [stack, pendingPicks],
  );
  const allDecided = !effectiveStack.cards.some(waitingCard);
  const anyInFlight = inFlightIds.size > 0;
  const unsent = useMemo(() => unsentCards(effectiveStack.cards), [effectiveStack.cards]);
  const dueAt = useMemo(() => graceDueAt(effectiveStack.cards), [effectiveStack.cards]);
  useEffect(() => {
    if (dueAt === null) return;
    setClock(Date.now());
    const id = window.setInterval(() => setClock(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [dueAt]);
  const graceSec = graceCountdownSec(dueAt, clock);
  const gracePct = dueAt === null ? 0 : Math.max(0, Math.min(100, ((dueAt - clock) / GRACE_MS) * 100));
  const latestUnsent = useMemo(() => {
    if (!unsent.length) return null;
    return unsent.reduce((best, c) => ((c.decision?.at ?? 0) >= (best.decision?.at ?? 0) ? c : best), unsent[0]);
  }, [unsent]);
  const flushNow = async () => {
    if (flushing || anyInFlight || !unsent.length) return;
    setError(null);
    setFlushing(true);
    try {
      const res = await api.stackFlush(task.id, stack.id);
      syncFromPayload(res);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) syncFromPayload(e.data as { stack?: StackSnapshot; card?: StackCard });
      setError((e as Error).message);
    } finally {
      setFlushing(false);
    }
  };
  const openOverview = (filter: StackFilter = "all") => {
    setOverviewFilter(filter);
    setOverview(true);
  };
  // The card on screen stays there while the stack changes under it (an answer brings another card back to its place).
  const [pin, setPin] = useState<string | null>(null);
  // An option's question field, by index.
  const [asking, setAsking] = useState<number | null>(null);
  const [info, setInfo] = useState<{ card: string; text: string } | null>(null);
  // Who may decide is the server's rule (stack-pick checks it, like a card's options); a refusal shows as the error.
  const can = true;
  const pinned = pin && effectiveStack.cards.some((c) => c.id === pin && waitingCard(c)) ? pin : null;
  const card = currentOf(effectiveStack, [], at ?? pinned);
  // Dictation into the Custom Instructions field, scoped per card so a late transcript never lands on another card.
  const dictBox = `stack:${stack.id}:${card?.id ?? ""}`;
  const voice = useVoice(dictBox, (rec) => rec && dictate(dictBox, rec, around(commentBox.current, document.activeElement === commentBox.current)), { label: tr("Custom instructions") });
  const dictation = useDictationBox(dictBox, commentBox, setComment);
  useEffect(() => {
    if (card && waitingCard(card) && card.id !== pin) setPin(card.id);
  }, [card, pin]);
  const counts = countsOf(effectiveStack);
  const pos = card ? positionOf(effectiveStack, card.id) : null;
  const blocked = card ? waitsFor(effectiveStack, card) : [];
  const decidedView = !!card && !waitingCard(card);
  const phase: DecisionPhase | null = card ? decisionPhase(card, inFlightIds) : null;
  // A new card on screen starts clean: no comment, every item ticked, the plain words folded.
  const shownId = card?.id ?? null;
  const shownRev = card?.rev ?? 0;
  const lastShown = useRef<string | null>(null);
  const lastRev = useRef<number>(0);
  if (lastShown.current !== shownId) {
    lastShown.current = shownId;
    lastRev.current = shownRev;
    if (comment) setComment("");
    if (commentOpen) setCommentOpen(false);
    if (leftOut.length) setLeftOut([]);
    if (plain) setPlain(false);
    if (asking !== null) setAsking(null);
    if (error) setError(null);
  } else if (lastRev.current !== shownRev) {
    lastRev.current = shownRev;
    if (leftOut.length) setLeftOut([]);
  }

  const go = (id: string | null) => {
    setError(null);
    setInfo(null);
    setAt(id);
    if (id === null) setPin(null);
  };
  const advanceTo = (nextId: string | null) => {
    setError(null);
    setAt(null);
    setPin(nextId);
  };
  const setCardPending = (cardId: string, entry: PendingPick | null) => {
    setPendingPicks((prev) => {
      const next = { ...prev };
      if (entry) next[cardId] = entry;
      else delete next[cardId];
      pendingRef.current = next;
      return next;
    });
  };
  const setCardInFlight = (cardId: string, on: boolean) => {
    const next = new Set(inFlightRef.current);
    if (on) next.add(cardId);
    else next.delete(cardId);
    inFlightRef.current = next;
    setInFlightIds(next);
  };
  const syncFromPayload = (payload: { stack?: StackSnapshot; card?: StackCard } | null | undefined) => {
    if (!payload) return;
    if (payload.stack || payload.card) patchStackEvent(task.id, stack.id, payload);
  };

  /** A question on the card or one of its options: it goes to the agent, and the person goes on with the next card;
   *  this one comes back with the answer (web/stack.ts queueOf). */
  const ask = async (text: string, index?: number) => {
    if (!card) return false;
    const askedId = card.id;
    const wasWaiting = waitingCard(card);
    setError(null);
    try {
      const res = await api.stackAsk(task.id, stack.id, askedId, text, index);
      syncFromPayload(res);
      if (lastShown.current !== askedId) return true;
      const next = wasWaiting ? nextAfter(effectiveStack, [], askedId) : null;
      if (next && next !== askedId) {
        setInfo({ card: askedId, text: tr("The agent’s reply will appear on the card.") });
        advanceTo(next);
      } else setInfo(null);
      return true;
    } catch (e) {
      if (lastShown.current === askedId) setError((e as Error).message);
      return false;
    }
  };
  const sendComment = async () => {
    if (!card || !comment.trim() || inFlightRef.current.has(card.id) || sendingComment) return;
    // Instructions on a waiting card are its answer ("open a new task for this"): the card is done and does not come
    // back like a question. On a decided card they go to the agent as a question on it.
    if (waitingCard(card)) {
      const text = comment.trim();
      await pick(SKIP, text);
      return;
    }
    setSendingComment(true);
    try {
      if (await ask(comment.trim()) && lastShown.current === card.id) {
        setComment("");
        setCommentOpen(false);
        commentButton.current?.focus();
      }
    } finally {
      setSendingComment(false);
    }
  };
  const navigate = (direction: 1 | -1) => {
    if (!card) return;
    // Both arrows only move along the progress indicators; nothing is decided or deferred. Skip (S) decides a card.
    const cards = shownCards(effectiveStack);
    if (cards.length < 2) return;
    const index = cards.findIndex((entry) => entry.id === card.id);
    const next = cards[(index + direction + cards.length) % cards.length];
    go(next.id);
  };

  /** Undo (or ask to undo) a specific card on this stack, patching the store immediately from the response. */
  const undoCard = async (target: StackCard) => {
    if (undoing === target.id || inFlightRef.current.has(target.id)) return;
    setError(null);
    setUndoing(target.id);
    try {
      const res = await api.stackUndo(task.id, stack.id, target.id);
      setCardPending(target.id, null);
      syncFromPayload(res);
      setUndoIds((ids) => ids.filter((id) => id !== target.id));
      if (res.kind === "ask") {
        flashNote(tr("Asked the agent to undo {card}", { card: target.id }));
      } else {
        setOverview(false);
        setAt(null);
        setPin(target.id);
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) syncFromPayload(e.data as { stack?: StackSnapshot; card?: StackCard });
      setError((e as Error).message);
    } finally {
      setUndoing((id) => (id === target.id ? null : id));
    }
  };

  /** An option (0–8), or SKIP: the card is done for the person without an option (with the instructions as the whole
   *  answer, when they wrote some); Undo (Z) opens it again. */
  const pick = async (k: number, instructions?: string) => {
    if (!card || !waitingCard(card) || !can || inFlightRef.current.has(card.id) || sendingComment) return;
    const note = instructions ?? (commentOpen ? comment.trim() : "");
    const o = k === SKIP ? { label: note ? tr("Instructions only") : tr("Skipped") } : card.options[k];
    if (!o) return;
    const pickedCard = card;
    const pickedLeftOut = [...leftOut];
    const hadCommentOpen = commentOpen || !!instructions;
    const entry: PendingPick = {
      option: k,
      label: o.label,
      ...(note ? { note } : {}),
      ...(pickedLeftOut.length ? { skip: pickedLeftOut } : {}),
      rev: pickedCard.rev,
      at: Date.now(),
    };
    const nextPending = { ...pendingRef.current, [pickedCard.id]: entry };
    const nextEffective: StackEv = { ...stack, cards: applyPendingPicks(stack.cards, nextPending) };
    const next = nextAfter(nextEffective, [], pickedCard.id);
    setCardPending(pickedCard.id, entry);
    setCardInFlight(pickedCard.id, true);
    setInfo(null);
    if (hadCommentOpen) {
      setComment("");
      setCommentOpen(false);
    }
    advanceTo(next);
    const idempKey = sendKey();
    try {
      const res = await api.stackPick(
        task.id,
        stack.id,
        pickedCard.id,
        k,
        pickedCard.rev,
        { ...(note ? { note } : {}), ...(pickedLeftOut.length ? { skip: pickedLeftOut } : {}) },
        idempKey,
      );
      setCardPending(pickedCard.id, null);
      syncFromPayload(res);
      setUndoIds((ids) => [...ids.filter((id) => id !== pickedCard.id), pickedCard.id]);
      record(k === SKIP && !note ? tr("Skipped {card}", { card: pickedCard.id }) : tr("Decided {card}: {label}", { card: pickedCard.id, label: o.label }), async () => {
        const u = await api.stackUndo(task.id, stack.id, pickedCard.id);
        syncFromPayload(u);
        setOverview(false);
        setAt(null);
        setPin(pickedCard.id);
      });
      if (!next) {
        flashNote(tr("All decided. Your answers go to the agent."));
      }
    } catch (e) {
      setCardPending(pickedCard.id, null);
      if (e instanceof ApiError && e.status === 409) {
        const payload = e.data as { stack?: StackSnapshot; card?: StackCard };
        syncFromPayload(payload);
        const serverCard = payload.card ?? payload.stack?.cards.find((c) => c.id === pickedCard.id);
        if (serverCard) {
          const kind = resolvePickConflict(serverCard, k, myId());
          if (kind === "same") {
            // Already decided with the same option (stale client / double-tap): reconcile silently, never bounce back.
            return;
          }
          if (kind === "withdrawn") {
            setInfo({ card: pickedCard.id, text: e.message });
            return;
          }
          if (kind === "other") {
            setAt(pickedCard.id);
            setInfo({ card: "", text: e.message });
            return;
          }
        } else if (payload.stack?.closed) {
          return;
        }
      }
      // Genuine error or agent updated card (`changed`): restore the person's draft so nothing is lost.
      setAt(pickedCard.id);
      if (note) {
        setComment(note);
        setCommentOpen(true);
      }
      if (pickedLeftOut.length) setLeftOut(pickedLeftOut);
      setError((e as Error).message);
    } finally {
      setCardInFlight(pickedCard.id, false);
    }
  };
  const undo = async () => {
    if (!card) return;
    await undoCard(card);
  };

  // App.tsx resolves the number keys and B. The remaining shortcuts belong to the visible card.
  const toggleComment = () => {
    if (!card || overview) return;
    if (commentOpen) closeComment();
    else setCommentOpen(true);
  };
  // Closing the field empties it (Tim, 15.12.2026): text the person can no longer see never goes with a pick.
  const closeComment = () => {
    setComment("");
    setCommentOpen(false);
    commentButton.current?.focus();
  };
  const canUndo = effectiveStack.cards.some((c) => !!undoKind(c));
  const handleUndo = () => {
    const byId = new Map(effectiveStack.cards.map((c) => [c.id, c]));
    const target =
      [...undoIds].reverse().map((id) => byId.get(id)).find((c): c is StackCard => !!c && !!undoKind(c)) ??
      (card && undoKind(card) ? card : undefined) ??
      [...effectiveStack.cards].reverse().find((c) => !!undoKind(c));
    if (target) void undoCard(target);
  };
  // Close goes off the screen at once (App.tsx patches the stack event as closed, optimistic.ts) and the call runs
  // behind; a refused close brings the stack back and says why (Tim, 15.12.2026: it waited for the round trip).
  const closeStack = async () => {
    if (anyInFlight) return;
    const title = stack.title;
    try {
      await onClose(stack.id);
      record(tr("Closed {title}", { title }), async () => {
        const res = await api.stackClose(task.id, stack.id, true);
        syncFromPayload(res);
      });
    } catch (e) {
      flashNote(tr("Not closed: {error}", { error: (e as Error).message }));
    }
  };
  const explainQ = card?.qa ? [...card.qa].reverse().find((q) => q.option === undefined && q.q === EXPLAIN_CARD_Q) : undefined;
  const otherQa = card?.qa?.filter((q) => !(q.option === undefined && q.q === EXPLAIN_CARD_Q));
  const requestExplain = async () => {
    if (!card || explaining === card.id) return;
    const explainedId = card.id;
    setError(null);
    setExplaining(explainedId);
    try {
      const res = await api.stackAsk(task.id, stack.id, explainedId, "");
      syncFromPayload(res);
    } catch (e) {
      if (lastShown.current === explainedId) setError((e as Error).message);
    } finally {
      setExplaining((id) => (id === explainedId ? null : id));
    }
  };
  const toggleExplain = () => {
    if (!card || overview) return;
    if (plain) {
      setPlain(false);
      return;
    }
    setPlain(true);
    // Only a card without plain words of its own asks the agent on opening: with them, Explain just shows them (and
    // their risks), and "Ask the agent to explain more" is one click away (as on the phones). Asking every time cost a
    // turn and showed "Asking the agent to explain…" for minutes over text that was already there.
    if (!explainQ && !card.explain?.trim()) void requestExplain();
  };
  const skip = () => void pick(SKIP);
  const monitorMode = allDecided && at === null;
  const keys = useRef({
    pick,
    navigate,
    skip,
    toggleComment,
    closeComment,
    commentOpen,
    plain: toggleExplain,
    overview,
    decidedView,
    waitingCount: counts.waiting,
    allDecided,
    go,
    closeOverview: () => setOverview(false),
    flushNow,
    hasUnsent: unsent.length > 0,
  });
  keys.current = {
    pick,
    navigate,
    skip,
    toggleComment,
    closeComment,
    commentOpen,
    plain: toggleExplain,
    overview,
    decidedView,
    waitingCount: counts.waiting,
    allDecided,
    go,
    closeOverview: () => setOverview(false),
    flushNow,
    hasUnsent: unsent.length > 0,
  };
  useExplainKey(!overview && !!card && !decidedView && !monitorMode, (k) => card && k < card.options.length && setAsking(k));
  const mine = useOwns();
  useEffect(() => {
    const num = (e: Event) => {
      if (!overview && mine()) void keys.current.pick((e as CustomEvent<number>).detail - 1);
    };
    const hasVisibleDialog = () =>
      Array.from(document.querySelectorAll("[role=dialog]")).some((el) => !el.closest("[hidden]") && el.getClientRects().length > 0);
    const letters = (e: KeyboardEvent) => {
      if (!mine() || !root.current?.getClientRects().length || e.defaultPrevented || e.isComposing || hasVisibleDialog()) return;
      if (e.key === "Escape" && keys.current.overview) {
        e.preventDefault();
        e.stopImmediatePropagation();
        keys.current.closeOverview();
        return;
      }
      // Shift+Enter flushes queued decisions in the 5 s grace window immediately (from triage or live monitor).
      if (e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && e.key === "Enter" && !isTyping(e) && keys.current.hasUnsent) {
        if (inOverlay(e) || document.activeElement?.closest(".term, .xterm, iframe, webview")) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) void keys.current.flushNow();
        return;
      }
      if (overview || monitorMode) return;
      if (modKey(e) && !(e.metaKey && e.ctrlKey)) {
        if (e.key === "Enter" && !isTyping(e)) {
          if (inOverlay(e) || document.activeElement?.closest(".term, .xterm, iframe, webview")) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          if (!e.repeat) void keys.current.pick(0);
          return;
        }
        const step = stepOf(e);
        if (step && stepText(step) === STACK_INSTRUCTIONS_KEY) {
          if (inOverlay(e) || document.activeElement?.closest(".term, .xterm, iframe, webview")) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          if (!e.repeat) keys.current.toggleComment();
          return;
        }
      }
      if (isTyping(e)) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key === "Escape") {
        if (keys.current.commentOpen) {
          e.preventDefault();
          e.stopImmediatePropagation();
          keys.current.closeComment();
          return;
        }
        if (keys.current.decidedView && (keys.current.waitingCount > 0 || keys.current.allDecided)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          keys.current.go(null);
          return;
        }
      }
      const arrow = e.key === "ArrowRight" || e.key === "ArrowLeft";
      if (arrow && document.activeElement?.closest(".rp-tabs")) return;
      const explain = e.key.toLowerCase() === "w";
      const skipKey = e.key.toLowerCase() === "s";
      if (!explain && !arrow && !skipKey) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (skipKey) {
        if (!e.repeat) keys.current.skip();
      } else if (explain) keys.current.plain();
      else keys.current.navigate(e.key === "ArrowRight" ? 1 : -1);
    };
    window.addEventListener(DOCK_KEY, num);
    window.addEventListener("keydown", letters, true);
    return () => {
      window.removeEventListener(DOCK_KEY, num);
      window.removeEventListener("keydown", letters, true);
    };
  }, [overview, monitorMode]);

  const phaseText =
    phase === "saving"
      ? tr("Saving your answer…")
      : phase === "queued"
        ? tr("Queued for the agent · Undo is instant")
        : phase === "sent"
          ? tr("Sent to the agent · processing")
          : phase === "running"
            ? tr("Agent is working on this")
            : null;

  const graceBar = unsent.length > 0 && (
    <GraceBar
      count={unsent.length}
      sec={graceSec}
      pct={gracePct}
      flushing={flushing || anyInFlight}
      canUndo={!!latestUnsent && undoing === null}
      onFlush={() => void flushNow()}
      onUndo={() => latestUnsent && void undoCard(latestUnsent)}
    />
  );

  return (
    <div ref={root} className="dock-card stack-card" aria-label={tr("Decision stack")}>
      <div className="stack-head">
        <span className="stack-title">{effectiveStack.title}</span>
        <span className="stack-meta">
          {monitorMode ? (
            <>
              {tr("{done} of {total} done", { done: counts.done + counts.failed, total: counts.total })}
              {counts.running ? ` · ${tr("{n} running", { n: counts.running })}` : ""}
              {unsent.length ? ` · ${tr("{n} queued", { n: unsent.length })}` : ""}
            </>
          ) : (
            <>
              {pos ? tr("{n} of {of}", { n: pos.n, of: pos.of }) : ""} ·{" "}
              {/* design-lint: allow inline count link inside the card header summary */}
              <button type="button" className="stack-meta-jump" onClick={() => openOverview("open")}>
                {tr("{n} wait", { n: counts.waiting })}
              </button>
              {counts.running > 0 && (
                <>
                  {" · "}
                  {/* design-lint: allow inline count link inside the card header summary */}
                  <button type="button" className="stack-meta-jump" onClick={() => openOverview("active")}>
                    {tr("{n} running", { n: counts.running })}
                  </button>
                </>
              )}
            </>
          )}
        </span>
        {!anyInFlight && (
          <CloseX
            className="stack-close"
            label={tr("Close decision stack")}
            tip={tr("Close without deciding the rest")}
            onClick={() => void closeStack()}
          />
        )}
      </div>
      {graceBar}
      {overview ? (
        <Overview
          stack={effectiveStack}
          filter={overviewFilter}
          onFilter={setOverviewFilter}
          inFlight={inFlightIds}
          onGo={(id) => (setOverview(false), go(id))}
        />
      ) : monitorMode ? (
        <LiveMonitor
          stack={effectiveStack}
          filter={monitorFilter}
          onFilter={setMonitorFilter}
          inFlight={inFlightIds}
          undoing={undoing}
          error={error}
          onGo={(id) => go(id)}
          onUndo={(c) => void undoCard(c)}
        />
      ) : !card ? (
        <div className="stack-empty">{tr("Every card is decided. The agent works on them; their state shows in the overview.")}</div>
      ) : (
        <div className="dock-body">
          <div className="stack-kicker">
            <span className="stack-id">{card.id}</span>
            {decidedView && <StateBadge c={card} />}
            {phase === "saving" && <span className="stack-phase"><Shimmer>{tr("Saving…")}</Shimmer></span>}
          </div>
          {card.state === "back" && card.note && <div className="stack-banner back">↩ {tr("Came back")}: {card.note}</div>}
          {card.changed && waitingCard(card) && <div className="stack-banner changed">↻ {tr("Changed by the agent")}{card.changed.why ? `: ${card.changed.why}` : ""}</div>}
          {blocked.length > 0 && <div className="stack-banner wait">⏸ {tr("Waits for {ids}. You can still decide it now.", { ids: blocked.join(", ") })}</div>}
          {(otherQa?.some((q) => !q.a) || (askingCard(card) && !plain)) && <div className="stack-banner asking" role="status">{tr("Waiting for the agent’s reply. You can decide the other cards now.")}</div>}
          {info && card.id !== info.card && <div className="stack-banner info">{info.text}</div>}
          {error && <div className="stack-banner error">{error}</div>}
          <Md text={card.question} className="dock-q" card />
          {card.context && (
            <div className="dock-text dock-ctx">
              <Md text={card.context} />
            </div>
          )}
          {!!card.media?.length && <MediaList paths={card.media} captions={card.captions} />}
          <LinkChips links={card.links} />
          <QuestionThread qa={otherQa} option={null} />
          {!!card.items?.length && (
            <div className="stack-items">
              {card.items.map((it, i) => {
                const href = safeHref(it.url);
                const skippedItems = decidedView ? (card.decision?.skip ?? []) : leftOut;
                return (
                <label key={it.label + i} className="stack-item">
                  <Checkbox checked={!skippedItems.includes(i)} disabled={!waitingCard(card)} onCheckedChange={(on) => setLeftOut((l) => (on === true ? l.filter((x) => x !== i) : [...l, i]))} />
                  {href ? (
                    <a href={href} target="_blank" rel="noreferrer">
                      {it.label}
                    </a>
                  ) : (
                    it.label
                  )}
                </label>
                );
              })}
            </div>
          )}
          {plain && (
            <div className="stack-plain" role="region" aria-label={tr("Explanation")}>
              {card.explain && (
                <>
                  <div className="stack-plain-h">{tr("In plain words")}</div>
                  <Md text={card.explain} />
                </>
              )}
              {explainQ?.a ? (
                <>
                  {card.explain && <div className="stack-plain-h">{tr("More from the agent")}</div>}
                  <Md text={explainQ.a} />
                  {!!explainQ.media?.length && <MediaList paths={explainQ.media} />}
                </>
              ) : explainQ || explaining === card.id ? (
                <div className="stack-plain-wait" role="status">
                  <Shimmer>{tr("Asking the agent to explain…")}</Shimmer>
                </div>
              ) : (
                <Button size="sm" variant="ghost" className="stack-plain-more" onClick={() => void requestExplain()}>
                  {tr("Ask the agent to explain more")}
                </Button>
              )}
              {!!card.risks?.length && (
                <>
                  <div className="stack-plain-h">{tr("Risks")}</div>
                  <ul>
                    {card.risks.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
          {decidedView ? (
            <div className="stack-decided">
              <div>
                {card.decision ? tr("Your answer: {label}", { label: card.decision.label }) : tr(STATE_WORD[card.state])}
                {card.decision?.note ? ` · ${card.decision.note}` : ""}
              </div>
              {phaseText && (
                <div className="stack-phase-line" role="status">
                  {phase === "saving" ? <Shimmer>{phaseText}</Shimmer> : phaseText}
                </div>
              )}
              {card.note && <div className="stack-note">{card.note}</div>}
              {card.link && <LinkChips links={[card.link]} />}
              <div className="stack-decided-actions">
                {undoKind(card) && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!can || undoing === card.id || phase === "saving"}
                    onClick={() => void undo()}
                    tip={undoKind(card) === "undo" ? tr("The card waits for you again") : tr("Asks the agent to take it back")}
                  >
                    {undoKind(card) === "undo" ? tr("Change answer") : tr("Ask to undo")}
                  </Button>
                )}
                {counts.waiting > 0 ? (
                  <Button size="sm" variant="ghost" onClick={() => go(null)}>
                    {tr("Back to next open")}
                  </Button>
                ) : allDecided ? (
                  <Button size="sm" variant="ghost" onClick={() => go(null)}>
                    {tr("Back to live monitor")}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="dock-opts">
              {card.options.map((o, k) => (
                <Fragment key={o.label + k}>
                <div className="dock-opt-wrap">
                  {/* design-lint: allow the same option button as the question card's (Dock.tsx), shared look in dock-opt */}
                  <button
                    type="button"
                    className={`dock-opt${k === 0 ? " first" : ""}`}
                    disabled={!can || sendingComment || inFlightIds.has(card.id)}
                    onClick={() => void pick(k)}
                    aria-keyshortcuts={ariaKeys(k < 9 && k + 1)}
                  >
                    {k < 9 && <Kbd hint>{k + 1}</Kbd>}
                    <span className="opt-text">
                      <span className="opt-label">{commentOpen && comment.trim() ? tr("{label} + instructions", { label: o.label }) : o.label}</span>
                      {o.description && <span className="opt-desc">{o.description}</span>}
                    </span>
                    {k === 0 && !/recommend/i.test(o.label) && <span className="dock-rec">{tr("Recommended")}</span>}
                  </button>
                  <ExplainBtn n={k + 1} keys what="option" label={o.label} asked={!!card.qa?.some((q) => q.option === k)} onExplain={() => setAsking((a) => (a === k ? null : k))} />
                </div>
                {asking === k && <AskField onSend={(text) => ask(text, k)} onClose={() => setAsking(null)} />}
                <QuestionThread qa={card.qa} option={k} />
                </Fragment>
              ))}
            </div>
          )}
          {commentOpen && (
            <form className="stack-comment" onSubmit={(e) => { e.preventDefault(); void sendComment(); }}>
              <Textarea
                ref={commentBox}
                rows={2}
                value={comment}
                readOnly={sendingComment}
                autoFocus
                aria-label={tr("Custom Instructions")}
                placeholder={decidedView ? tr("Write instructions") : tr("Send instructions or pick an option to attach them")}
                onChange={(e) => setComment(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    void sendComment();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (comment.trim()) e.currentTarget.blur();
                    else closeComment();
                  }
                }}
              />
              <VoiceError voice={voice} />
              <div className="stack-comment-bar">
                <Button type="submit" size="sm" kbd="↵" disabled={!comment.trim() || sendingComment || dictation.working > 0}>
                  {tr("Send instructions")}
                </Button>
                {voice.recording ? <VoiceBar voice={voice} /> : <DictationState box={dictBox} />}
                {!dictation.working && <VoiceMic voice={voice} />}
              </div>
            </form>
          )}
        </div>
      )}
      <div className="stack-foot">
        {!overview && card && !monitorMode && (
          <>
            <Button size="sm" variant="ghost" onClick={toggleExplain} kbd="W" aria-expanded={plain} tip={tr("What it means, in plain words, and the risks")}>
              {tr("Explain")}
            </Button>
            <Button ref={commentButton} size="sm" variant="ghost" onClick={toggleComment} kbd={STACK_INSTRUCTIONS_KEY} aria-expanded={commentOpen} tip={tr("Add instructions for this decision")}>
              {tr("Custom Instructions")}
            </Button>
            {waitingCard(card) && (
              <Button size="sm" variant="ghost" disabled={inFlightIds.has(card.id)} onClick={skip} kbd="S" tip={tr("Done without an option; Z opens it again")}>
                {tr("Skip")}
              </Button>
            )}
            {/* Only once something on the stack was decided: before that there is nothing here to take back. */}
            {canUndo && (
              <Button size="sm" variant="ghost" disabled={undoing !== null} onClick={handleUndo} kbd="Z" tip={tr("Undo the last action")}>
                {tr("Undo")}
              </Button>
            )}
          </>
        )}
        {!monitorMode && (
          <Button size="sm" variant="ghost" className="stack-overview-toggle" onClick={() => (overview ? setOverview(false) : openOverview("all"))} kbd="B" aria-expanded={overview} tip={tr("Every card with its state")}>
            {overview ? tr("Back to the card") : tr("Overview")}
          </Button>
        )}
        {!overview && card && !monitorMode && (
          <div className="stack-nav">
            <Button size="sm" variant="ghost" onClick={() => navigate(-1)} kbd="←" aria-label={tr("Previous card")} tip={tr("Previous card")} />
            <Button size="sm" variant="ghost" onClick={() => navigate(1)} kbd="→" aria-label={tr("Next card")} tip={tr("Next card")} />
          </div>
        )}
      </div>
      <Dots stack={effectiveStack} current={monitorMode ? null : card?.id ?? null} inFlight={inFlightIds} onGo={(id) => (setOverview(false), go(id))} />
    </div>
  );
}

/** Visible 5 s batch-grace bar with countdown, Send now (⇧↵) and instant Undo while picks wait to flush. */
function GraceBar({
  count,
  sec,
  pct,
  flushing,
  canUndo,
  onFlush,
  onUndo,
}: {
  count: number;
  sec: number;
  pct: number;
  flushing: boolean;
  canUndo: boolean;
  onFlush: () => void;
  onUndo: () => void;
}) {
  const tr = useT();
  const label =
    flushing || sec <= 0
      ? tr("Sending to the agent…")
      : count === 1
        ? tr("Sending 1 decision in {s}s", { s: sec })
        : tr("Sending {n} decisions in {s}s", { n: count, s: sec });
  return (
    <div className="stack-grace" role="status" aria-live="polite">
      <div className="stack-grace-row">
        <span className="stack-grace-label">{flushing || sec <= 0 ? <Shimmer>{label}</Shimmer> : label}</span>
        <div className="stack-grace-actions">
          <Button size="sm" variant="outline" disabled={flushing} onClick={onFlush} kbd="⇧↵" tip={tr("Send queued decisions to the agent right away")}>
            {tr("Send now")}
          </Button>
          {canUndo && (
            <Button size="sm" variant="ghost" disabled={flushing} onClick={onUndo} tip={tr("Take back the newest queued decision")}>
              {tr("Undo")}
            </Button>
          )}
        </div>
      </div>
      <div className="stack-grace-track" aria-hidden="true">
        <div className="stack-grace-fill" style={{ width: `${flushing ? 0 : pct}%` }} />
      </div>
    </div>
  );
}

/** Segmented progress bar across done, failed, running/sent, queued, and open cards. */
function StackProgress({ cards }: { cards: StackCard[] }) {
  const shown = cards.filter((c) => c.state !== "withdrawn");
  if (shown.length < 2) return null;
  const total = shown.length;
  const done = shown.filter((c) => c.state === "done").length;
  const failed = shown.filter((c) => c.state === "failed").length;
  const active = shown.filter((c) => c.state === "running" || (c.state === "decided" && c.decision?.sent)).length;
  const queued = shown.filter((c) => c.state === "decided" && !c.decision?.sent).length;
  return (
    <div className="stack-progress" aria-hidden="true">
      {done > 0 && <span className="stack-seg done" style={{ width: `${(done / total) * 100}%` }} />}
      {failed > 0 && <span className="stack-seg failed" style={{ width: `${(failed / total) * 100}%` }} />}
      {active > 0 && <span className="stack-seg active" style={{ width: `${(active / total) * 100}%` }} />}
      {queued > 0 && <span className="stack-seg queued" style={{ width: `${(queued / total) * 100}%` }} />}
    </div>
  );
}

/** Horizontally scrollable state filter pills for Overview and Live Monitor. */
function StackFilterBar({
  cards,
  filter,
  onFilter,
  allowWithdrawn = false,
}: {
  cards: StackCard[];
  filter: StackFilter;
  onFilter: (f: StackFilter) => void;
  allowWithdrawn?: boolean;
}) {
  const tr = useT();
  const fc = filterCountsOf(cards, allowWithdrawn);
  const buckets = (
    [
      { id: "all" as const, label: tr("All"), count: fc.all },
      { id: "open" as const, label: tr("Open"), count: fc.open },
      { id: "active" as const, label: tr("Active"), count: fc.active },
      { id: "done" as const, label: tr("Done"), count: fc.done },
    ] as const
  ).filter((b) => b.id === "all" || b.count > 0);
  if (buckets.length <= 2) return null;
  return (
    <div className="stack-filters" role="group" aria-label={tr("Filter cards")}>
      {buckets.map((b) => (
        // design-lint: allow compact filter chip inside horizontal scroll bar
        <button
          key={b.id}
          type="button"
          className={`stack-filter${filter === b.id ? " on" : ""}`}
          aria-pressed={filter === b.id}
          onClick={() => onFilter(b.id)}
        >
          <span>{b.label}</span>
          <span className="stack-filter-n">{b.count}</span>
        </button>
      ))}
    </div>
  );
}

/** Live progress monitor shown in the dock after the last pick while decisions flush and the agent processes cards. */
function LiveMonitor({
  stack,
  filter,
  onFilter,
  inFlight,
  undoing,
  error,
  onGo,
  onUndo,
}: {
  stack: StackEv;
  filter: StackFilter;
  onFilter: (f: StackFilter) => void;
  inFlight: ReadonlySet<string>;
  undoing: string | null;
  error: string | null;
  onGo: (id: string) => void;
  onUndo: (c: StackCard) => void;
}) {
  const tr = useT();
  const visible = filterStackCards(stack.cards, filter, false);
  const rows = visible.length ? visible : filterStackCards(stack.cards, "all", false);
  return (
    <div className="stack-monitor" role="region" aria-label={tr("Live progress")}>
      {error && <div className="stack-banner error">{error}</div>}
      <StackProgress cards={stack.cards} />
      <StackFilterBar cards={stack.cards} filter={filter} onFilter={onFilter} />
      <div className="stack-monitor-list">
        {rows.map((c) => {
          const ph = decisionPhase(c, inFlight);
          const phaseBadge =
            ph === "saving" ? (
              <span className="stack-monitor-phase"><Shimmer>{tr("Saving…")}</Shimmer></span>
            ) : ph === "running" ? (
              <span className="stack-monitor-phase running"><Shimmer>{tr("Running")}</Shimmer></span>
            ) : ph === "queued" ? (
              <Badge tone="neutral" size="sm">{tr("Queued")}</Badge>
            ) : ph === "sent" ? (
              <Badge tone="now" size="sm">{tr("Sent")}</Badge>
            ) : (
              <StateBadge c={c} />
            );
          return (
            <div key={c.id} className="stack-monitor-row">
              {/* design-lint: allow whole-row jump into a decided card from live monitor */}
              <button type="button" className="stack-monitor-main" onClick={() => onGo(c.id)}>
                <div className="stack-monitor-top">
                  {phaseBadge}
                  <span className="stack-id">{c.id}</span>
                  <span className="stack-monitor-q">{c.question}</span>
                </div>
                <div className="stack-monitor-sub">
                  {c.decision && <span className="stack-monitor-ans">→ {c.decision.label}</span>}
                  {c.note && <span className="stack-note"> · {c.note}</span>}
                </div>
              </button>
              {ph === "queued" && (
                <Button size="sm" variant="ghost" disabled={undoing === c.id} onClick={() => onUndo(c)} tip={tr("The card waits for you again")}>
                  {tr("Undo")}
                </Button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** One small square per card, in the stack's order: its state, the card on screen ringed. A click shows that card. */
function Dots({ stack, current, inFlight, onGo }: { stack: StackEv; current: string | null; inFlight: ReadonlySet<string>; onGo: (id: string) => void }) {
  const tr = useT();
  return (
    <div className="stack-dots" role="group" aria-label={tr("Cards")}>
      {shownCards(stack).map((c) => {
        const phase = decisionPhase(c, inFlight);
        const statusWord = phase === "saving" ? tr("Saving…") : phase === "sent" ? tr("Sent to the agent") : tr(STATE_WORD[c.state]);
        return (
          // design-lint: allow a tiny square per card, a whole-row button would not fit 50 of them
          <button
            key={c.id}
            type="button"
            className={`stack-dot ${c.state}${phase === "saving" ? " saving" : ""}${phase === "sent" ? " sent" : ""}${askingCard(c) ? " asking" : ""}${c.id === current ? " cur" : ""}`}
            onClick={() => onGo(c.id)}
            data-tip={`${c.id} · ${statusWord}`}
            aria-label={`${c.id}: ${statusWord}`}
            aria-current={c.id === current || undefined}
          />
        );
      })}
    </div>
  );
}

/** Every card with its state and answer: the overview (B) and, folded in the chat, the summary at the end. */
export function Overview({
  stack,
  onGo,
  allowWithdrawn = false,
  filter: controlledFilter,
  onFilter,
  inFlight,
}: {
  stack: StackEv;
  onGo?: (id: string) => void;
  allowWithdrawn?: boolean;
  filter?: StackFilter;
  onFilter?: (f: StackFilter) => void;
  inFlight?: ReadonlySet<string>;
}) {
  const tr = useT();
  const [localFilter, setLocalFilter] = useState<StackFilter>("all");
  const activeFilter = controlledFilter ?? localFilter;
  const setFilter = onFilter ?? setLocalFilter;
  const filtered = filterStackCards(stack.cards, activeFilter, allowWithdrawn);
  const rows = filtered.length ? filtered : filterStackCards(stack.cards, "all", allowWithdrawn);
  return (
    <div className="stack-overview-wrap">
      <StackProgress cards={stack.cards} />
      <StackFilterBar cards={stack.cards} filter={activeFilter} onFilter={setFilter} allowWithdrawn={allowWithdrawn} />
      <div className="stack-overview">
        <table>
          <thead>
            <tr>
              <th>{tr("State")}</th>
              <th>{tr("Card")}</th>
              <th>{tr("Answer")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => {
              const clickable = !!onGo && (allowWithdrawn || c.state !== "withdrawn");
              const ph = inFlight ? decisionPhase(c, inFlight) : null;
              return (
                <tr key={c.id} onClick={clickable ? () => onGo(c.id) : undefined} className={clickable ? "go" : undefined}>
                  <td>
                    {ph === "saving" ? (
                      <Shimmer>{tr("Saving…")}</Shimmer>
                    ) : ph === "queued" ? (
                      <Badge tone="neutral" size="sm">{tr("Queued")}</Badge>
                    ) : ph === "sent" ? (
                      <Badge tone="now" size="sm">{tr("Sent")}</Badge>
                    ) : (
                      <StateBadge c={c} />
                    )}
                  </td>
                  <td className="q">
                    <span className="stack-id">{c.id}</span> {c.question}
                    {c.note && <div className="stack-note">{c.note}</div>}
                  </td>
                  <td>
                    {c.decision?.label ?? ""}
                    {c.decision?.note && <div className="stack-note">{c.decision.note}</div>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** One card of a past decision stack, opened read-only from StackRow so every detail stays inspectable afterwards. */
function PastStackCard({ stack, card, onBack, onGo }: { stack: StackEv; card: StackCard; onBack: () => void; onGo: (id: string) => void }) {
  const tr = useT();
  const cards = stack.cards;
  const idx = cards.findIndex((c) => c.id === card.id);
  const step = (dir: -1 | 1) => {
    if (cards.length < 2 || idx < 0) return;
    onGo(cards[(idx + dir + cards.length) % cards.length].id);
  };
  const skipped = new Set(card.decision?.skip ?? []);
  return (
    <div className="stack-past">
      <div className="stack-past-nav">
        <Button size="sm" variant="ghost" onClick={onBack}>
          ← {tr("Overview")}
        </Button>
        <span className="stack-meta">{tr("{n} of {of}", { n: idx + 1, of: cards.length })}</span>
        {cards.length > 1 && (
          <div className="stack-nav">
            <Button size="sm" variant="ghost" onClick={() => step(-1)} aria-label={tr("Previous card")} tip={tr("Previous card")}>
              ←
            </Button>
            <Button size="sm" variant="ghost" onClick={() => step(1)} aria-label={tr("Next card")} tip={tr("Next card")}>
              →
            </Button>
          </div>
        )}
      </div>
      <div className="stack-past-body">
        <div className="stack-kicker">
          <span className="stack-id">{card.id}</span>
          <StateBadge c={card} />
        </div>
        <Md text={card.question} className="ask-q" />
        {card.context && <Md text={card.context} className="ask-ctx" />}
        {!!card.media?.length && <MediaList paths={card.media} captions={card.captions} />}
        <LinkChips links={card.links} />
        <QuestionThread qa={card.qa} option={null} />
        {!!card.items?.length && (
          <div className="stack-items">
            {card.items.map((it, i) => {
              const href = safeHref(it.url);
              const leftOut = skipped.has(i);
              return (
                <div key={it.label + i} className={`stack-item${leftOut ? " skipped" : ""}`}>
                  {leftOut ? <span className="past-dot" /> : <I.check />}
                  {href ? (
                    <a href={href} target="_blank" rel="noreferrer">
                      {it.label}
                    </a>
                  ) : (
                    <span>{it.label}</span>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {!!card.options.length && (
          <div className="past-opts">
            {card.options.map((o, k) => {
              const picked = card.decision?.option === k;
              return (
                <Fragment key={o.label + k}>
                  <div className={`past-opt${picked ? " picked" : ""}`}>
                    {picked ? <I.check /> : <span className="past-dot" />}
                    <span>
                      {o.label}
                      {o.description && <span className="opt-desc"> · {o.description}</span>}
                    </span>
                  </div>
                  <QuestionThread qa={card.qa} option={k} />
                </Fragment>
              );
            })}
          </div>
        )}
        {(card.decision?.option === SKIP || card.decision?.note || card.note || card.link) && (
          <div className="stack-decided">
            {card.decision?.option === SKIP && <div>{tr("Your answer: {label}", { label: card.decision.label })}</div>}
            {card.decision?.note && <div className="fold-note">{card.decision.note}</div>}
            {card.note && <div className="stack-note">{card.note}</div>}
            {card.link && <LinkChips links={[card.link]} />}
          </div>
        )}
        {(card.explain || !!card.risks?.length) && (
          <div className="stack-plain">
            {card.explain && (
              <>
                <div className="stack-plain-h">{tr("In plain words")}</div>
                <Md text={card.explain} />
              </>
            )}
            {!!card.risks?.length && (
              <>
                <div className="stack-plain-h">{tr("Risks")}</div>
                <ul>
                  {card.risks.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** The stack in the chat once it is finished or closed: one line with the counts; a click shows the overview and lets
 *  the person inspect every card in full. While cards wait, StackDock shows it at the end of the chat. */
export function StackRow({ stack }: { stack: StackEv }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = selectedId ? (stack.cards.find((c) => c.id === selectedId) ?? null) : null;
  const toggle = () => {
    setOpen((v) => {
      if (v) setSelectedId(null);
      return !v;
    });
  };
  return (
    <div className={`stack-row${open ? " open" : ""}`} data-ev={stack.id}>
      {/* design-lint: allow a whole line that opens, like the folded past cards */}
      <button type="button" className="stack-row-line" onClick={toggle} aria-expanded={open} data-tip={open ? tr("Fold the card") : tr("Show the whole card")}>
        <span className="card-icon">
          <I.listView />
        </span>
        <span className="stack-row-title">
          {tr("Decisions")} · {stack.title}
        </span>
        <span className="stack-row-counts">{stack.closed ? `${stackLine(stack)} · ${stack.closed}` : stackLine(stack)}</span>
        <span className={`chev${open ? " open" : ""}`}>
          <I.chevron />
        </span>
      </button>
      {open && (selected ? <PastStackCard stack={stack} card={selected} onBack={() => setSelectedId(null)} onGo={(id) => setSelectedId(id)} /> : <Overview stack={stack} onGo={(id) => setSelectedId(id)} allowWithdrawn />)}
    </div>
  );
}
