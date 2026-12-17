// Sidebar quick-jump shortcuts (⌘1 – ⌘9 on Mac, Ctrl+1 – Ctrl+9 on Windows/Linux).
// Holding the platform command modifier shows the shortcut badges on the first 9 visible rows
// in the active sidebar mode (Chats or Bots), in their exact rendered top-to-bottom order.
import { isMacLike, keyText, modKey } from "./keys.ts";

/** Hold delay (ms) before showing badges, so quick shortcuts like ⌘C / ⌘K do not flash the sidebar. */
export const MOD_HOLD_DELAY_MS = 180;

/** Maximum number of rows that get a quick-jump shortcut (1–9). */
export const MAX_JUMP_ROWS = 9;

type ModKeyEvent = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean };
type JumpKeyEvent = ModKeyEvent & { code?: string };

/** True when `keydown` presses the platform's lone command key (⌘ on Mac, Ctrl on Windows/Linux). */
export function isModHoldKey(e: ModKeyEvent, mac = isMacLike()): boolean {
  if (e.altKey || e.shiftKey) return false;
  return mac ? e.key === "Meta" && !e.ctrlKey : e.key === "Control" && !e.metaKey;
}

/** True when `keyup` ends a command-key hold. */
export function isModHoldEnd(e: ModKeyEvent, mac = isMacLike()): boolean {
  return (mac ? e.key === "Meta" : e.key === "Control") || !modKey(e, mac);
}

/**
 * 0-based index (0..8) for ⌘1–⌘9 (Mac) or Ctrl+1–Ctrl+9 (Windows/Linux), or null if the key is not a jump key.
 * Reads `e.code` (`Digit1`–`Digit9`) first so international layouts work, falling back to `e.key`.
 */
export function jumpDigit(e: JumpKeyEvent, mac = isMacLike()): number | null {
  if (!modKey(e, mac) || e.shiftKey || e.altKey || (mac ? e.ctrlKey : e.metaKey)) return null;
  if (e.code && /^Digit[1-9]$/.test(e.code)) return Number(e.code.slice(5)) - 1;
  if (/^[1-9]$/.test(e.key)) return Number(e.key) - 1;
  return null;
}

/** The visible shortcut badge for 0-based index `i` (0 → "⌘1" on Mac, "Ctrl+1" on Windows/Linux). */
export const jumpLabel = (index: number, mac = isMacLike()): string => keyText(`⌘${index + 1}`, mac);

/** Map of task id → 1-based shortcut number (1..9) for the first `max` visible rows. */
export function jumpIndexMap<T extends { id: string }>(rows: readonly T[], max = MAX_JUMP_ROWS): Map<string, number> {
  const map = new Map<string, number>();
  const limit = Math.min(rows.length, max);
  for (let i = 0; i < limit; i++) {
    if (!map.has(rows[i].id)) map.set(rows[i].id, i + 1);
  }
  return map;
}

export type BotFolderNode<T> = { path: string; name: string; rows: T[]; kids: BotFolderNode<T>[] };

export type BotSidebarTree<T> = {
  pinned: T[];
  nodes: Map<string, BotFolderNode<T>>;
  projOrder: string[];
  visible: T[];
};

/**
 * Builds the Bots sidebar layout (list or folder tree) and returns the exact visible top-to-bottom row list,
 * excluding Bots inside collapsed folders, so rendering and ⌘1–⌘9 indexing stay in lockstep.
 */
export function buildBotSidebar<T extends { id: string }>(args: {
  activeBots: readonly T[];
  fixedBots: readonly T[];
  botOrder: readonly string[];
  isPinned: (t: T) => boolean;
  botSort: "folders" | "list";
  botPathOf: (t: T) => string;
  botFolders: readonly string[];
  projectNames: readonly string[];
  shutBotProjects: readonly string[];
  personalProject: string;
  noFolder: string;
}): BotSidebarTree<T> {
  const { activeBots, fixedBots, botOrder, isPinned, botSort, botPathOf, botFolders, projectNames, shutBotProjects, personalProject, noFolder } = args;
  const orderRank = new Map(botOrder.map((id, i) => [id, i]));
  const sortedActive = [...activeBots].sort((a, b) => {
    const ra = orderRank.has(a.id) ? orderRank.get(a.id)! : 1e9;
    const rb = orderRank.has(b.id) ? orderRank.get(b.id)! : 1e9;
    return ra - rb;
  });
  const pinned = sortedActive.filter(isPinned);
  const rest = sortedActive.filter((t) => !isPinned(t));

  if (botSort === "list") {
    return { pinned, nodes: new Map(), projOrder: [], visible: [...pinned, ...fixedBots, ...rest] };
  }

  const nodes = new Map<string, BotFolderNode<T>>();
  const nodeFor = (path: string): BotFolderNode<T> => {
    let n = nodes.get(path);
    if (n) return n;
    const parts = path.split(" / ");
    n = { path, name: parts[parts.length - 1], rows: [], kids: [] };
    nodes.set(path, n);
    if (parts.length > 1) nodeFor(parts.slice(0, -1).join(" / ")).kids.push(n);
    return n;
  };
  for (const t of [...fixedBots, ...rest]) nodeFor(botPathOf(t)).rows.push(t);
  for (const f of botFolders) nodeFor(f);

  const projSet = new Set(projectNames);
  const projOrder = [
    ...(nodes.has(personalProject) && !projSet.has(personalProject) ? [personalProject] : []),
    ...projectNames.filter((n) => nodes.has(n)),
    ...[...nodes.keys()]
      .filter((k) => !k.includes(" / ") && k !== noFolder && k !== personalProject && !projSet.has(k))
      .sort((a, b) => a.localeCompare(b)),
    ...(nodes.has(noFolder) ? [noFolder] : []),
  ];

  const shut = new Set(shutBotProjects);
  const visible: T[] = [...pinned];
  const walk = (n: BotFolderNode<T>) => {
    if (n.path === noFolder) {
      visible.push(...n.rows);
      return;
    }
    if (shut.has(n.path)) return;
    visible.push(...n.rows);
    const kids = [...n.kids].sort((a, b) => a.name.localeCompare(b.name));
    for (const k of kids) walk(k);
  };
  for (const p of projOrder) walk(nodes.get(p)!);

  return { pinned, nodes, projOrder, visible };
}
