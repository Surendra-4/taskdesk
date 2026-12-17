// L: the task's important links in one list; 1–9 opens one in the default browser (the server browser on a server).
import { ariaKeys } from './keys.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChatEvent, Link } from './api.ts';
import { I } from './icons.tsx';
import { isServerMode, linkTarget } from './mode.ts';
import { linkChoice, openLink, openLinkAs, previewLink } from './links.ts';
import { LinkChoicePopup } from './LinkChoice.tsx';
import { useT, useTN } from './i18n.ts';
import { Button, Dialog, Kbd } from './ui.tsx';

/** Links the agent offered (newest card first), then other web links from the agent's recent messages. */
export function taskLinks(events: ChatEvent[]): Link[] {
  const out = new Map<string, Link>();
  const cards = events.filter((e) => e.kind === 'ask' || e.kind === 'done').reverse();
  for (const ev of cards) if (ev.kind === 'ask' || ev.kind === 'done') for (const l of ev.links) if (!out.has(l.url)) out.set(l.url, l);
  const texts = events
    .slice(-40)
    .reverse()
    .map((e) => (e.kind === 'assistant' ? e.text : e.kind === 'ask' ? `${e.question}\n${e.context ?? ''}` : e.kind === 'done' ? e.summary : ''));
  for (const text of texts) {
    for (const m of text.matchAll(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s)<>"'`]+)/g)) {
      const url = (m[2] ?? m[3]).replace(/[.,;:]+$/, '');
      if (!out.has(url)) out.set(url, { label: m[1] ?? url.replace(/^https?:\/\//, '').slice(0, 60), url });
    }
  }
  return [...out.values()];
}

export function LinkPicker({ links, onClose }: { links: Link[]; onClose: () => void }) {
  const tr = useT();
  const tn = useTN();
  const [active, setActive] = useState(0);
  const server = isServerMode();
  // Server mode: a link without a remembered choice asks where to open it, in the same popup as a card's link chip.
  const [choosing, setChoosing] = useState<{ link: Link; rect: DOMRect } | null>(null);
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  const open = (l: Link | undefined, ask = false) => {
    if (!l) return;
    if (!ask && previewLink(l)) return onClose(); // desktop app: a share link or localhost page opens next to the chat
    if (server && (ask || !linkChoice())) {
      const i = links.indexOf(l);
      const el = rows.current[i];
      if (el) {
        setActive(i);
        return setChoosing({ link: l, rect: el.getBoundingClientRect() });
      }
    }
    const chosen = server ? linkChoice() : null;
    if (chosen) openLinkAs(l.url, chosen);
    else openLink(l.url);
    onClose();
  };
  const host = useMemo(() => links.map((l) => l.url.replace(/^https?:\/\//, '').split('/')[0]), [links]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (choosing) return; // the popup has the keys
      if (e.metaKey || e.ctrlKey) return;
      if (e.altKey && e.key === 'Enter') {
        open(links[active], true);
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (e.altKey) return;
      if (/^[1-9]$/.test(e.key)) open(links[Number(e.key) - 1]);
      else if (e.key === 'ArrowDown' || e.key === 'j') setActive((a) => Math.min(links.length - 1, a + 1));
      else if (e.key === 'ArrowUp' || e.key === 'k') setActive((a) => Math.max(0, a - 1));
      else if (e.key === 'Enter') open(links[active]);
      else if (e.key === 'Escape' || e.key === 'l') onClose();
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    // Capture phase: runs before the app's own shortcuts.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  return (
    <Dialog className="links-dialog" onClose={onClose}>
        <h2>{tr('Links')}</h2>
        {links.length === 0 ? (
          <p className="muted">{tr('This chat has no links yet.')}</p>
        ) : (
          <div className="pick-list">
            {links.map((l, i) => (
              <button type="button" key={l.url} ref={(el) => {
                  rows.current[i] = el;
                }}
                className={`pick-row ${i === active ? 'on' : ''}`}
                onMouseEnter={() => setActive(i)}
                onClick={(e) => open(l, e.altKey)}
                aria-keyshortcuts={ariaKeys(i < 9 && i + 1)}
              >
                {i < 9 ? <Kbd hint>{i + 1}</Kbd> : <span className="kbd-space" />}
                <span className="pick-name">{l.label}</span>
                <span className="pick-path">{host[i]}</span>
                <I.external />
              </button>
            ))}
          </div>
        )}
        {choosing && (
          <LinkChoicePopup
            link={choosing.link}
            rect={choosing.rect}
            onClose={() => setChoosing(null)}
            onDone={onClose}
          />
        )}
        <div className="dialog-bar">
          <span className="composer-hint">
          {server ? (
            <>
              <span className="hint-item">{tn('{range} or {enter} open', { range: <><Kbd>1</Kbd>–<Kbd>9</Kbd></>, enter: <Kbd>↵</Kbd> })}</span>
              {linkChoice() ? <span className="hint-item"><Kbd>⌥↵</Kbd> {tr('choose again')}</span> : null}
            </>
          ) : (
            <>
              <span className="hint-item">{tn('{range} open in {target}', { range: <><Kbd>1</Kbd>–<Kbd>9</Kbd></>, target: tr(linkTarget()) })}</span>
              <span className="hint-item"><Kbd>↑</Kbd><Kbd>↓</Kbd><Kbd>↵</Kbd> {tr('choose')}</span>
            </>
          )}
          </span>
          <span style={{ flex: 1 }} />
          <Button variant="ghost" onClick={onClose} kbd="esc">
            {tr('Close')}
          </Button>
        </div>
    </Dialog>
  );
}
