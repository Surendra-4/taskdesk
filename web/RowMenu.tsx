// A row's actions for the quiet lists of Settings (Models, Places, Connectors, Your Mac).
// A wide row shows them as direct buttons; only a narrow row folds them into a ⋯ menu.
import { ariaKeys } from './keys.ts';
import { useLayoutEffect, useRef, useState } from 'react';
import { I } from './icons.tsx';
import { useT } from './i18n.ts';
import { Button, IconButton, Kbd } from './ui.tsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './components/ui/dropdown-menu.tsx';
import { useConfirm } from './ConfirmDialog.tsx';

/** `keys`: the item's key, shown at its right (keyboard first). `icon`: a short sign for the direct button
 * (↑ ↓), the label then goes into its tooltip. `disabled`: shown greyed as a direct button (keeps the
 * columns of a list in line), left out of the menu. `movesFocus`: the item opens something in place that takes the
 * focus itself, so the menu does not give it back to its ⋯ button. `confirm`: ask first in a dialog ("Remove Work?");
 * a string is the dialog's one-sentence note of what happens; `confirmTitle` replaces the question. */
export type Item = { label: string; danger?: boolean; confirm?: string | boolean; confirmTitle?: string; keys?: string; icon?: string; disabled?: boolean; movesFocus?: boolean; run: () => void };

/** Room the row's own content needs besides the buttons (name, badges, usage). */
const ROW_CONTENT = 720;
const buttonWidth = (it: Item) => (it.icon ? 28 : it.label.length * 6.6 + 22) + 4;

/** A row's actions: direct buttons when the row has room, else a ⋯ menu. An item with `confirm` asks first in a
 * dialog (Cancel / the red action). */
/** `menu`: always the ⋯ menu, also on a wide row (a card's corner). */
export function RowMenu({ items, label, menu = false }: { items: Item[]; label: string; menu?: boolean }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [confirmUi, ask] = useConfirm();
  const focusMoves = useRef(false);
  const [wide, setWide] = useState(true);
  const ref = useRef<HTMLSpanElement>(null);
  const need = ROW_CONTENT + items.reduce((n, it) => n + buttonWidth(it), 0);
  useLayoutEffect(() => {
    const row = ref.current?.closest('.mrow-main, .mrow') as HTMLElement | null;
    if (!row) return;
    const check = () => setWide(row.clientWidth >= need);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(row);
    return () => ro.disconnect();
  }, [need]);
  const act = async (it: Item) => {
    if (it.confirm && !(await ask({ title: it.confirmTitle ?? tr('{action} {name}?', { action: it.label, name: label }), body: typeof it.confirm === "string" ? it.confirm : undefined, action: it.label, danger: it.danger !== false }))) return;
    it.run();
  };
  if (!items.length) return null;
  if (wide && !menu)
    return (
      <span className="rowacts" ref={ref}>
        {items.map((it) => (
          <Button
            key={it.label}
            variant="ghost"
            size="sm"
            className={`rowact ${it.icon ? 'icon' : ''} ${it.danger ? 'danger' : ''}`}
            disabled={it.disabled}
            aria-label={`${it.label}: ${label}`}
            data-tip={it.icon || it.keys ? `${it.label}${it.keys ? ` · ${it.keys}` : ''}` : undefined}
            onClick={(e) => {
              e.stopPropagation();
              void act(it);
            }}
          >
            {it.icon ?? it.label}
          </Button>
        ))}
        {confirmUi}
      </span>
    );
  const shown = items.filter((it) => !it.disabled);
  if (!shown.length) return null;
  return (
    <span className="rowmenu" ref={ref}>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <IconButton size="sm" label={tr('More for {label}', { label })} tip={tr('More')}>
            <I.more />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          aria-label={tr('More for {label}', { label })}
          // An item that opens something that takes the focus (a dialog) keeps it: the menu then does not give it
          // back to its button.
          onCloseAutoFocus={(e) => {
            if (focusMoves.current) e.preventDefault();
            focusMoves.current = false;
          }}
        >
          {shown.map((it) => (
            <DropdownMenuItem
              key={it.label}
              variant={it.danger ? 'destructive' : undefined}
              onSelect={() => {
                // The menu closes; a confirm dialog then takes the focus.
                focusMoves.current = !!it.movesFocus || !!it.confirm;
                void act(it);
              }}
              aria-keyshortcuts={ariaKeys(it.keys)}
            >
              {it.label}
              {it.keys && <Kbd hint>{it.keys}</Kbd>}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {confirmUi}
    </span>
  );
}

/** True while a ⋯ menu is open: a page's own Esc handler leaves that Esc to the menu. */
export const rowMenuOpen = () => typeof document !== 'undefined' && !!document.querySelector('[data-slot=dropdown-menu-content]');
