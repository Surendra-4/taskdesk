// The open task stays open: only the person moves to another task. Agents (the `ui` tool) and Taskdesk itself
// (the window coming to the front) never take the person away from the task they have open; they point to the
// other task with a note that has "Open it" instead.

// ⌘K / menu commands that leave the open task (another task, a new or side chat, the history). The `ui` tool's
// `command` refuses them; the person still runs them by key, menu or palette.
export const LEAVES_TASK = new Set([
  'next',
  'prev',
  'side-next',
  'side-prev',
  'side-chat',
  'nav-back',
  'nav-forward',
  'new',
  'new-scheduled',
  'fix-system',
  'install-mac-app',
]);

// The only ⌘K commands an agent's `ui` `command` may run: they open or close a view (a panel, a page, a picker the
// person then uses). Every other command (a setting, "without asking", the guard, trust, sign-in/out, delete, archive,
// update, run …) stays the person's own: the window runs it with the person's rights, so an agent must never reach it.
// Fail closed: a command not on this list does nothing. server/tools.ts refuses it too, with this list.
export const AGENT_COMMANDS: ReadonlySet<string> = new Set([
  'search',
  'find',
  'to-newest',
  'steps',
  'links',
  'artifact',
  'changes',
  'files',
  'preview-full',
  'browser',
  'browser-dock',
  'panel',
  'side-panel',
  'panel-launcher',
  'panel-hide',
  'help',
  'todos',
  'inbox',
  'bots',
  'settings',
  'usage',
  'care',
  'memory',
  'connectors',
  'passwords',
  'secrets',
  'account',
  'mac',
  'model',
  'place',
]);

// The keymap actions (web/keymap.data.ts ids) an agent may put a key on (POST /api/keybindings): the same view
// commands as AGENT_COMMANDS plus pure navigation (move, open, scroll, zoom, pages). A key runs its action with the
// person's own keypress, so an agent binding a key the person presses often to a person-only action (a setting,
// "without asking", the guard, update, archive, delete, sign-out …) would make the person run it unknowingly.
// Fail closed: an id not on this list is the person's own (server/routes/settings.ts refuses it for agents).
export const AGENT_KEY_ACTIONS: ReadonlySet<string> = new Set([
  'tasks.search', 'tasks.todos', 'tasks.todos-beside', 'tasks.inbox', 'tasks.palette', 'tasks.needs-you', 'tasks.working',
  'tasks.show-archive', 'tasks.later', 'tasks.scheduled', 'tasks.design', 'tasks.load', 'tasks.passwords', 'tasks.keys',
  'tasks.next', 'tasks.previous',
  'inbox.next', 'inbox.previous', 'inbox.search', 'inbox.open',
  'inbox.calendar', 'inbox.day-before', 'inbox.day-after', 'inbox.today',
  'scheduled.next', 'scheduled.previous', 'scheduled.open',
  'project.next', 'project.previous', 'project.open',
  'todos.next', 'todos.previous', 'todos.open', 'todos.search', 'todos.view',
  'connectors.search', 'connectors.folders',
  'bots.all',
  'task.find', 'task.newest', 'task.steps', 'task.changes', 'task.files', 'task.links', 'task.preview', 'task.preview-full',
  'task.side-chat-previous', 'task.side-chat-next', 'task.tab-before', 'task.tab-after',
  'task.image-previous', 'task.image-next', 'task.image-zoom-in', 'task.image-zoom-out', 'task.image-fit',
  'task.details', 'task.side-panel', 'task.sidebar', 'task.back', 'task.forward',
  'task.section-fold', 'task.section-up', 'task.section-down',
  'taskdesk.help', 'taskdesk.settings', 'taskdesk.settings-beside', 'taskdesk.settings-search', 'taskdesk.mine',
  'taskdesk.providers', 'taskdesk.connectors', 'taskdesk.places', 'taskdesk.usage', 'taskdesk.computer',
  'taskdesk.browser', 'taskdesk.browser-dock',
  'settings.provider-next', 'settings.provider-previous', 'settings.usage-days', 'settings.load-days',
  'settings.usage-month', 'settings.usage-month-before', 'settings.usage-month-after', 'settings.usage-this-month',
]);

/** May an agent's `ui` command run? Only a view command, and never one that leaves the open task. */
export const agentCommandAllowed = (id: string, open: string | null): boolean =>
  AGENT_COMMANDS.has(id) && !(open && LEAVES_TASK.has(id));

/** Which task to show for an agent's `ui` action aimed at `target`: the target when nothing (or it) is open, else
 *  null (stay; the caller shows a note with Open it). */
export const agentTarget = (target: string, open: string | null): string | null => (!open || open === target ? target : null);

/** The window came to the front for a task that newly needs the person: open it only when no task is open. */
export const openOnRaise = (fresh: string, open: string | null, exists: (id: string) => boolean): boolean =>
  !open || open === fresh || !exists(open);
