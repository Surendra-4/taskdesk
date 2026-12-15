# UI rules (web, desktop app, phone apps)

Taskdesk uses one look everywhere: shadcn's components (Radix + Tailwind v4, in `web/components/ui/`) on our own
tokens, with Geist. The tokens (colors, type, radii, spacing, layers) come from `design/tokens.json`; the shared
React parts are in `web/ui.tsx`; the gallery `#/design` shows all of them. The iPhone (`ios/Taskdesk/Theme.swift`) and
Android (`android/…/Theme.kt`) apps use the same tokens and button kinds. Where things are and how to build new UI:
[design-system.md](design-system.md).

## Rules

1. **Buttons.** `<Button>` / `<IconButton>` (web/ui.tsx), never a raw `<button>` with its own look. One primary
   (dark) button per area. Row actions are outline buttons, minor ones ghost, destructive ones `danger`. No action is
   plain text. Heights: 36 px (default) or 32 px (`sm`); icon buttons 30 px.
2. **Every control is a shadcn part.** Fields `Input`/`Textarea`, dropdowns `Select`, checkboxes `Checkbox`, one pick
   of a list `RadioGroup` or `Segmented`, on/off `Switch`, toggles `Chip`, action menus `DropdownMenu`, right-click
   menus `ContextMenu`, small floating panels `Popover`, modals `Dialog`, folding parts `Collapsible`. Radix gives
   them the keys (arrows, typeahead, Enter, Esc), focus handling and ARIA. Only file pickers, sliders and colour wells
   stay native. A label names its control with `htmlFor`; never put a `Select` or a button inside a `<label>` (a
   click anywhere on its row would open it).
   No Radix part is modal for the browser: a modal one puts `pointer-events: none`, a scroll lock (an inherited CSS
   variable on `<body>`) and `aria-hidden` on the app, and the browser restyles every node of the page on open and on
   close (~250 ms each with a long chat). Dialogs (`web/surface.tsx`, `components/ui/dialog.tsx`, the confirm dialog)
   pass `modal={false}`, draw their own scrim, keep Tab inside (`web/focustrap.ts`) and say `aria-modal`; `Select` is
   built on the menu's radio items, since Radix's Select is always modal; menus pass `modal={false}`.
2a. **Keys.** An open Radix overlay (dropdown, menu, popover) owns its keys: window key handlers return early on
   `inOverlay(e)` (web/typing.ts). A dialog keeps the app's Esc order (App.tsx): Radix does not close it by itself.
   A key the input method is composing with never reaches a handler (`guardComposing`, web/typing.ts): a new
   handler needs no `isComposing` check of its own.
3. **Short text.** A group shows its title and at most one short line. Longer help goes behind an ⓘ (`InfoTip` in
   `web/ui.tsx`); `SetGroup`'s `note` does this by itself when the note is longer than one line.
   The iPhone app does not use an ⓘ: its settings keep the full footer text (iOS convention).
4. **Rows.** The name first, its meta under it; a state is a `<Badge>` (tones neutral, outline, ok, bad, warn), not a long "a · b · c" text on the right. The row's main action is an outline button; the rest goes
   into its ⋯ menu.
5. **Colors.** Only the tokens of `design/tokens.json` (generated into `web/tokens.css`, `node scripts/tokens.mjs`). Green means live or connected, red means failed or
   destructive; nothing else is colored.
6. **Type.** Only the sizes of the type scale (`--fs-*`). Page titles `--fs-2xl`, group titles `--fs-lg`, body
   `--fs-md`, meta `--fs-sm`.

7. **Loading and motion.** One system (`web/css/motion.css`, tokens `--dur-fast`, `--dur`, `--dur-slow`, `--ease`):
   - **Every loading state must be animated with a shimmer** — never a blank area, an empty `Suspense` fallback
     (`fallback={null}` or an empty `<div />`), plain static "Loading…" / "Checking…" / "Connecting…" / "Searching…" /
     "Starting…" text, a spinner, or bouncing dots.
   - Use `Skeleton` / `SkeletonRows` / `PageSkeleton` while content or a lazy-loaded page loads (the shape of what
     comes), `Shimmer` for a line or badge that waits ("Checking the code…"), and `<Button busy>` while a click is
     answered (its label shimmers, its size stays). A running step's label shimmers (tool rows, the working line).
   - Coming in: `td-enter` (fade and a 4 px rise) for what appears (toasts, banners, cards, new rows); `td-pop` (fade
     and scale from 95 %) for what opens over the page, the same as the shadcn overlays. Going: a short fade.
   - Hover and press change colour only. `prefers-reduced-motion` stops all of it. Determinate progress stays a
     `Progress` bar. Lint: `spinner`, `loading-static`.
8. **Keycaps.** `<Kbd>`: on the Mac the modifiers are drawn glyphs (⇧ ⌘ ⌥ ⌃ ↵ ⌫ ⇥ and the arrows,
   `web/ui/keycap.ts`), elsewhere the words ("Ctrl+Shift+K"). Never a raw `<kbd>`.
   Use `<Button kbd="E">` to keep the shortcut out of the accessible name. For other controls, use `<Kbd hint>`
   and set `aria-keyshortcuts={ariaKeys("E")}` on the control. Keep keys in help and instructions readable.

A new page or component follows these rules from its first version; screenshots of every UI change (light and dark)
go into its PR.

## Design lint

`pnpm design:check` (CI, job "Typecheck, test, build") reads web, iOS and Android and fails on new raw colors,
font sizes, radii, z-index values, fixed inline styles, inline `<svg>` outside `web/icons.tsx`, own dialogs,
`var(--…)` names that no file defines, and one-off parts: a `<button>` with a class of its own (`button-raw`), a
hand-written class of a part that has a component (`part-class`, `badge` → `<Badge>`, `notice` and `field-error` → `<Notice>`, `dot` → `<Dot>`, `progress` → `<Progress>`, `empty` → `<Empty>`, `seg` → `<Segmented>`, `chip-btn` → `<Chip>`, `menu` → `<Menu>`), a hand-made `role="menu"` popover (`menu-raw`), a native field, dropdown, `<details>` or hand-made scrim outside the
parts (`control-raw`), a `Select` inside a `<label>` (`select-in-label`), a toggle hover that makes an off toggle look
on (`toggle-hover`), `all: unset`
(`css-unset`), a selector given a rule a second time outside `@media` (`selector-dup`; `.a, .b { … }` lists are fine),
and every rule in `web/styles.css` (`styles-rule`: that file only shrinks, new CSS goes into `web/css/`). Today's findings are in `design/lint-baseline.json`; the counts may only go
down: after a fix run `node scripts/design-lint.mjs --update`. `--list` prints every finding. A value that must
stay gets `design-lint: allow <reason>` on its line. Rules and tests: `scripts/design-lint.mjs`.

## Design audit

`pnpm build && pnpm design:audit` opens every main page (the gallery `#/design`, the task list, To-dos, Later,
Scheduled, Bots, Hire a Bot and the Settings sections) on a test instance with demo data in headless Chrome, at desktop
width (light and dark), the desktop app's narrow window (760 px) and phone width (light and dark). It also opens
states that only show after a key or a click (`STATES` in `scripts/design-audit.mjs`: ⌘K, ?, ⇧A, ⇧P, a settings
search, an open setup item), and the gallery's "Notices in place" shows the floating parts (toast, update panel, setup
checklist) with long texts in the page, so their wrapping is checked at every width. A new dialog or floating part
goes into one of the two. It checks what the static lint cannot see:

- axe-core (WCAG 2.2 AA): contrast, names of buttons and fields, roles;
- colors, font sizes and radii on screen that are no token value;
- pages wider than the screen (sideways overflow);
- errors in the page.

Like the lint it ratchets: `design/audit-baseline.json` holds the counts per page, view and rule, which may only go
down (`--update` after a fix, `--list` shows each finding, `--only design,todos` runs a few pages). `--shots <dir>`
writes a screenshot per page and view, `--compare <old dir>` marks the screens that look different
(`scripts/pngdiff.mjs`, `<dir>/diff/*.png`, `<dir>/summary.md`). The workflow `.github/workflows/design.yml` runs it
on every PR that touches the web UI, compares with the newest screenshots from master and lists the changed screens
in the job summary. Chrome comes from `$CHROME` or the usual places (`scripts/headless.mjs`).
