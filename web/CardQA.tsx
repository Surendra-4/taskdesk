// Questions on a card (server/cardqa.ts; docs/cards.md "Questions on a card"): under an option (or a whole stack card)
// the person's questions and the agent's answers, and the small field to ask one. "?" next to an option opens the
// field; ↵ sends (empty: "Explain this option"), esc closes. Nothing is picked; the card keeps its buttons.
import { useEffect, useRef, useState } from "react";
import type { CardQuestion } from "./api.ts";
import { Textarea } from "./components/ui/textarea.tsx";
import { Button } from "./ui.tsx";
import { Md } from "./md.tsx";
import { MediaList } from "./Chat.tsx";
import { useT } from "./i18n.ts";

/** The questions of one option (`option` a number), or of the whole card (`option` null: questions without one). */
export const questionsFor = (qa: CardQuestion[] | undefined, option: number | null) => (qa ?? []).filter((q) => (option === null ? q.option === undefined : q.option === option));

/** The questions and answers under an option or a card. */
export function QuestionThread({ qa, option }: { qa?: CardQuestion[]; option: number | null }) {
  const tr = useT();
  const list = questionsFor(qa, option);
  if (!list.length) return null;
  return (
    <div className="card-qa" aria-label={tr("Questions on this card")}>
      {list.map((q) => (
        <div key={q.id} className="card-qa-item">
          <div className="card-qa-q">
            <span className="card-qa-who">{tr("You")}</span> {q.q}
          </div>
          {q.a ? (
            <div className="card-qa-a">
              <Md text={q.a} />
              {!!q.media?.length && <MediaList paths={q.media} />}
            </div>
          ) : (
            <div className="card-qa-a waiting" role="status">
              <span className="card-qa-dots" aria-hidden /> {tr("The agent answers…")}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/** The field to ask a question on an option or a card. ↵ sends (empty text: the default "Explain" question when
 *  `emptyOk`), ⇧↵ a new line, esc closes. Preserves the draft when sending fails. */
export function AskField({ onSend, onClose, placeholder, emptyOk = true }: { onSend: (text: string) => Promise<boolean> | boolean | void; onClose: () => void; placeholder?: string; emptyOk?: boolean }) {
  const tr = useT();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const send = async () => {
    if (sending) return;
    if (!text.trim() && !emptyOk) return;
    setSending(true);
    try {
      const ok = await onSend(text.trim());
      if (ok !== false) {
        setText("");
        onClose();
      }
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="card-ask">
      <Textarea
        ref={ref}
        rows={2}
        className="card-ask-field"
        value={text}
        readOnly={sending}
        placeholder={placeholder ?? tr("Your question on this option. ↵ sends, empty ↵ asks for an explanation")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            void send();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      />
      <div className="card-ask-bar">
        <Button size="sm" kbd="↵" disabled={sending || (!emptyOk && !text.trim())} onClick={() => void send()}>
          {text.trim() ? tr("Ask") : tr("Explain")}
        </Button>
        <Button size="sm" variant="ghost" disabled={sending} onClick={onClose}>
          {tr("Cancel")}
        </Button>
      </div>
    </div>
  );
}
