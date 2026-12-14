// ⌘F in a task: a find bar over the chat, like a browser's. It searches the text the chat shows (also in folded
// parts: the current match opens its <details>), marks every match with the CSS Custom Highlight API (no DOM
// changes, so React's tree stays untouched) and scrolls to the current one. It starts at the newest match (the chat
// opens at its end); ↵ goes up to older matches, ⇧↵ down to newer ones, esc closes.
import { useEffect, useRef, useState, type RefObject } from "react";
import { I } from "./icons.tsx";
import { useT } from "./i18n.ts";
import { useOwns } from "./chatowner.ts";
import { IconButton } from "./ui.tsx";
import { Input } from "./components/ui/input.tsx";
import { OPEN_FIND, findCount, matchesIn, stepMatch } from "./find.ts";

const ALL = "taskdesk-find";
const NOW = "taskdesk-find-now";

type HL = { set(name: string, h: unknown): void; delete(name: string): void };
const highlights = (): HL | null => (globalThis.CSS as unknown as { highlights?: HL } | undefined)?.highlights ?? null;
const Highlight = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;

/** Every match of `query` in the text under `root`, as DOM ranges in reading order. */
function rangesIn(root: HTMLElement, query: string): Range[] {
  const out: Range[] = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      const p = n.parentElement;
      if (!p || p.closest("script,style,textarea,input,.chat-find")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const text = n.nodeValue ?? "";
    for (const i of matchesIn(text, query)) {
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + query.length);
      out.push(r);
    }
  }
  return out;
}

export function ChatFind(props: {
  /** The chat's scroll area: the text is searched there. */
  scrollRef: RefObject<HTMLDivElement | null>;
  /** Changes when the chat's content changes (new events): the matches are found again. */
  version: unknown;
  onClose: () => void;
}) {
  const tr = useT();
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState(-1);
  const [ranges, setRanges] = useState<Range[]>([]);
  const input = useRef<HTMLInputElement>(null);

  const mine = useOwns();
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
    const again = () => {
      if (!mine()) return;
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener(OPEN_FIND, again);
    return () => {
      window.removeEventListener(OPEN_FIND, again);
      highlights()?.delete(ALL);
      highlights()?.delete(NOW);
    };
  }, []);

  // Find again when the text or the chat changes; keep the current match where it was, as far as it goes.
  useEffect(() => {
    const root = props.scrollRef.current;
    const found = root && query.trim() ? rangesIn(root, query) : [];
    setRanges(found);
    setCurrent((c) => (found.length === 0 ? -1 : c < 0 ? found.length - 1 : Math.min(c, found.length - 1)));
  }, [query, props.version, props.scrollRef]);

  // Mark all matches, mark the current one stronger and bring it into view.
  useEffect(() => {
    const hl = highlights();
    if (hl && Highlight) {
      if (ranges.length) hl.set(ALL, new Highlight(...ranges));
      else hl.delete(ALL);
      const now = ranges[current];
      if (now) hl.set(NOW, new Highlight(now));
      else hl.delete(NOW);
    }
    const now = ranges[current];
    if (!now) return;
    const el = now.startContainer.parentElement;
    const folded = el?.closest("details:not([open])");
    if (folded) (folded as HTMLDetailsElement).open = true;
    const box = props.scrollRef.current;
    const rect = now.getBoundingClientRect();
    if (box && rect.height) {
      const view = box.getBoundingClientRect();
      if (rect.top < view.top + 60 || rect.bottom > view.bottom - 40)
        box.scrollTop += rect.top - view.top - view.height / 3;
    } else el?.scrollIntoView({ block: "center" });
  }, [ranges, current, props.scrollRef]);

  const step = (s: 1 | -1) => setCurrent((c) => stepMatch(c, ranges.length, s));
  const count = findCount(current, ranges.length, query);
  // find.ts gives the English counter ("3 of 12", "No results"); shown in the person's language.
  const countOf = /^(\d+) of (\d+)$/.exec(count);
  const shownCount = count === "No results" ? tr("No results") : countOf ? tr("{n} of {count}", { n: countOf[1], count: countOf[2] }) : count;

  return (
    <div className="chat-find" role="search">
      <span className="chat-find-icon">
        <I.search />
      </span>
      <Input
        bare
        ref={input}
        value={query}
        placeholder={tr("Find in this task")}
        aria-label={tr("Find in this task")}
        spellCheck={false}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          // The app's single-key shortcuts never see what is typed here.
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            step(e.shiftKey ? 1 : -1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            props.onClose();
          } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "g") {
            e.preventDefault();
            step(e.shiftKey ? 1 : -1);
          }
        }}
      />
      <span className={`chat-find-count${count === "No results" ? " none" : ""}`}>{shownCount}</span>
      <IconButton disabled={!ranges.length} onClick={() => step(-1)} tip={tr("Older · ↵")} label={tr("Older match")}>
        <span className="chat-find-up">
          <I.chevron />
        </span>
      </IconButton>
      <IconButton disabled={!ranges.length} onClick={() => step(1)} tip={tr("Newer · ⇧↵")} label={tr("Newer match")}>
        <span className="chat-find-down">
          <I.chevron />
        </span>
      </IconButton>
      <IconButton onClick={props.onClose} tip={tr("Close · esc")} label={tr("Close find")}>
        <I.close />
      </IconButton>
    </div>
  );
}
