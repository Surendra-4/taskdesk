// Tab stays inside a dialog: the dialogs are not modal for the browser (web/surface.tsx: a modal Radix part restyles
// the whole page on open and close), so the frame keeps the focus itself. The rest of the app sits under the scrim,
// which takes every click. Pure step rule tested in focustrap.test.ts.

const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

/** Where Tab (or ⇧Tab with `back`) goes from the focusable at `at` (-1: the focus is on none of them, e.g. the dialog
 *  itself) among `count`: null leaves it to the browser (the focus moves inside), else the index to focus (it wraps). */
export function tabTarget(at: number, count: number, back: boolean): number | null {
  if (count === 0) return -1;
  if (at < 0) return back ? count - 1 : 0;
  if (back && at === 0) return count - 1;
  if (!back && at === count - 1) return 0;
  return null;
}

/** On a keydown inside `box`: Tab past its last control comes back to its first (⇧Tab the other way). */
export function trapTab(e: { key: string; shiftKey: boolean; defaultPrevented: boolean; preventDefault: () => void }, box: HTMLElement | null) {
  if (e.key !== "Tab" || e.defaultPrevented || !box) return;
  const list = [...box.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
  const to = tabTarget(list.indexOf(document.activeElement as HTMLElement), list.length, e.shiftKey);
  if (to === null) return;
  e.preventDefault();
  (to < 0 ? box : list[to]).focus();
}
