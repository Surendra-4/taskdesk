// The desktop app's hands-free dictation key (an Electron accelerator, electron/dictation.cjs) as key caps, and read
// from a key press in Settings › Voice › Shortcuts. Tested in accel.test.ts.

const ACC_MOD: Record<string, string> = { Control: "⌃", Alt: "⌥", Shift: "⇧", Command: "⌘", Super: "⌘" };

/** Each key of an Electron accelerator as its own key cap: the app's notation on the Mac ("Control+Alt+D" → ⌃ ⌥ D),
 *  names elsewhere (Ctrl Alt D), where Super is Win on Windows and Super on Linux, never Ctrl. */
export function accelKeys(acc: string, mac: boolean, win = false): string[] {
  const parts = acc.split("+");
  const key = parts.pop() ?? "";
  const order = ["Control", "Alt", "Shift", "Command", "Super"];
  const name: Record<string, string> = { Control: "Ctrl", Alt: "Alt", Shift: "Shift", Command: "Ctrl", Super: win ? "Win" : "Super" };
  return [...parts.sort((a, b) => order.indexOf(a) - order.indexOf(b)).map((m) => (mac ? ACC_MOD[m] : name[m]) ?? ""), key];
}

/** The accelerator of a key press for the hands-free key, or null while only modifiers are down or none is held. */
export function accelOf(e: { code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }, mac: boolean): string | null {
  let key: string | null = null;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5);
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.code)) key = e.code;
  else if (e.code === "Space") key = "Space";
  if (!key) return null;
  const mods = [e.ctrlKey && "Control", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && (mac ? "Command" : "Super")].filter(Boolean) as string[];
  if (!mods.length) return null;
  return [...mods, key].join("+");
}

