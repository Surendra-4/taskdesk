// One card of Settings › AI providers, the same on a computer (AccountSwitch in dialogs.tsx) and on a shared server
// (ModelsPage.tsx): T3 Code's provider cards (MIT) in Taskdesk's look. A pick area (a click or ↵ uses the provider)
// with number, logo, name, badges, the plan or kind, the status and the usage bars; the key hints of the card under
// the keyboard; a ⋯ menu in the corner with every action and its key; forms (key, cap, edit, sharing) below.
import { ariaKeys } from './keys.ts';
import { Children, type ReactNode } from 'react';
import { Kbd } from './ui.tsx';
import { RowMenu, type Item } from './RowMenu.tsx';

export type KeyHint = [key: string, label: string];

export function ProviderCard({
  num,
  leading,
  logo,
  name,
  badges,
  aside,
  sub,
  note,
  noteBad = false,
  bars,
  keys,
  trailing,
  items = [],
  on = false,
  current = false,
  off = false,
  disabled = false,
  onPick,
  onHover,
  className = '',
  children,
}: {
  /** Its number for 1–9 (0-based place; past 9 the room stays); none: a page without numbers, no room for them. */
  num?: number;
  /** Leading slot inside the head (e.g. drag handle + global priority rank in the flat list). */
  leading?: ReactNode;
  logo: ReactNode;
  name: string;
  badges?: ReactNode;
  /** Quiet text at the right of the head ("checked 6 min ago"). */
  aside?: ReactNode;
  /** The plan, the org or the provider kind. */
  sub?: ReactNode;
  /** The status line. */
  note?: ReactNode;
  noteBad?: boolean;
  bars?: ReactNode;
  /** The key hints, shown while the card is under the keyboard (`on`). */
  keys?: KeyHint[];
  /** Extra control next to the ⋯ menu (e.g. per-row Auto / Ask first toggle). */
  trailing?: ReactNode;
  items?: Item[];
  on?: boolean;
  current?: boolean;
  /** Not usable by me (an account not shared with me): faded. */
  off?: boolean;
  disabled?: boolean;
  onPick?: () => void;
  onHover?: () => void;
  className?: string;
  children?: ReactNode;
}) {
  const body = (
    <>
      {num === undefined ? null : num < 9 ? <Kbd hint={!!onPick}>{num + 1}</Kbd> : <span className="kbd-space" />}
      <span className="acct-head">
        {leading}
        {logo}
        <span className="acct-email">{name}</span>
        {badges}
        {aside && <span className="acct-checked">{aside}</span>}
      </span>
      {sub && <span className="acct-sub">{sub}</span>}
      {note && <span className={`acct-note ${noteBad ? 'bad' : ''}`}>{note}</span>}
      {bars}
      {on && keys && keys.length > 0 && (
        <span className="pcard-keys" aria-hidden={onPick ? true : undefined}>
          {keys.map(([k, label]) => (
            <span key={k}>
              <Kbd>{k}</Kbd> {label}
            </span>
          ))}
        </span>
      )}
    </>
  );
  return (
    <div className={`pcard ${on ? 'on' : ''} ${current ? 'current' : ''} ${off ? 'faded' : ''} ${trailing ? 'has-trailing' : ''} ${className}`} onMouseEnter={onHover}>
      {onPick ? (
        <button type="button" className="pcard-pick" disabled={disabled} onClick={onPick} aria-keyshortcuts={ariaKeys(num !== undefined && num < 9 && num + 1)}>
          {body}
        </button>
      ) : (
        <span className="pcard-pick static">{body}</span>
      )}
      {(trailing || items.length > 0) && (
        <span className="pcard-menu">
          {trailing}
          {items.length > 0 && <RowMenu menu label={name} items={items} />}
        </span>
      )}
      {Children.toArray(children).length > 0 && <div className="pcard-more">{children}</div>}
    </div>
  );
}
