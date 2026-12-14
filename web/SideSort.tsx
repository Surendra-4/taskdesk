// The sidebar's filter (three lines, next to Needs you / Working / Archive): whose tasks it lists (multiplayer) and how
// it sorts them: one list (default), by group (Personal and the companies) or by the person's own folders, which they
// add and remove right in the menu. A task goes into a folder with a right click on its row (FolderPick) or by dragging
// it onto a folder's heading. Rules in web/sidesort.ts.
import { useState } from 'react';
import type { ProjectAppearance, Sidebar, SidebarProject } from './api.ts';
import { I } from './icons.tsx';
import { useT } from './i18n.ts';
import { NO_FOLDER, addFolder, removeFolder, updateProject } from './sidesort.ts';
import { Button, Dialog, IconButton } from './ui.tsx';
import { Textarea } from './components/ui/textarea.tsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './components/ui/select.tsx';
import { Input } from './components/ui/input.tsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from './components/ui/dropdown-menu.tsx';
import { PointMenu } from './SessionMenu.tsx';

type Who = 'mine' | 'all';

/** Sort into One list or Projects (the person's projects and the groups of the To-dos page are one: web/sidesort.ts
 *  withGroupProjects). `bots`: the Bots view, whose projects are the Bots' own project and subfolders, so the menu
 *  has no project list to edit there. */
export function SideSort({ sidebar, onChange, who, onWho, showWho, bots = false }: { sidebar: Sidebar; onChange: (s: Sidebar) => void; who: Who; onWho: (w: Who) => void; showWho: boolean; groups?: number; bots?: boolean }) {
  const tr = useT();
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<SidebarProject | null>(null);
  const sort = sidebar.sort === 'groups' ? 'folders' : sidebar.sort;
  const active = sort !== (bots ? 'folders' : 'list') || who === 'all';
  const sorts: { id: Sidebar['sort']; label: string; tip: string }[] = [
    { id: 'list', label: tr('One list'), tip: bots ? tr('All Bots in one list') : tr('All chats in one list') },
    { id: 'folders', label: tr('Projects'), tip: bots ? tr('Each Bot in its project and subfolder') : tr('Your projects and companies; drag a chat onto a project') },
  ];
  const add = () => {
    const next = addFolder(sidebar, name);
    if (next !== sidebar) onChange({ ...next, sort: 'folders' });
    setName('');
  };
  // A pick keeps the menu open (it filters the list behind it, as before); Esc or a click outside closes it.
  const keep = (e: Event) => e.preventDefault();
  return (
    <div className="side-sort">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton size="sm" className={`side-sort-btn ${active ? 'on' : ''}`} label={tr("Sort and filter tasks")}>
            <I.filter />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="side-sort-menu" aria-label={tr("Sort and filter tasks")}>
          {showWho && (
            <>
              <DropdownMenuLabel>{tr("Show")}</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={who} onValueChange={(w) => onWho(w as Who)}>
                {(['mine', 'all'] as const).map((w) => (
                  <DropdownMenuRadioItem key={w} value={w} onSelect={keep}>
                    {w === 'all' ? <I.people /> : <I.user />}
                    <span>{w === 'all' ? tr('Everyone') : tr('Only mine')}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuLabel>{tr("Sort into")}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={sort} onValueChange={(v) => onChange({ ...sidebar, sort: v as Sidebar['sort'] })}>
            {sorts.map((s) => (
              <DropdownMenuRadioItem key={s.id} value={s.id} data-tip={s.tip} onSelect={keep}>
                {s.id === 'folders' ? <I.folder /> : <I.filter />}
                <span>{s.label}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          {!bots && sidebar.sort === 'folders' && (
            <div className="side-sort-folders">
              {sidebar.projects.map((p) => (
                <div className="side-sort-folder" key={p.id}>
                  <span>{p.name}</span>
                  <DropdownMenuItem className="side-sort-x" aria-label={tr("Edit project {name}", { name: p.name })} onSelect={() => setEditing(p)}>
                    <I.gear />
                  </DropdownMenuItem>
                  <DropdownMenuItem className="side-sort-x" aria-label={tr("Remove project {name}", { name: p.name })} data-tip={tr("Remove the project (its chats stay)")} onSelect={(e) => (e.preventDefault(), onChange(removeFolder(sidebar, p.name)))}>
                    <I.close />
                  </DropdownMenuItem>
                </div>
              ))}
              <Input
                className="side-sort-input"
                value={name}
                placeholder={tr("New project… ↵")}
                aria-label={tr("New project")}
                maxLength={40}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  // The field's keys stay in it: the menu's typeahead and Tab trap must not take them (Esc still closes).
                  if (e.key !== 'Escape') e.stopPropagation();
                  if (e.key === 'Enter') (e.preventDefault(), add());
                }}
              />
            </div>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {editing && (
        <ProjectSettings project={editing} onClose={() => setEditing(null)} onSave={(cwd, instructions, appearance) => {
          onChange(updateProject(sidebar, editing.id, cwd, instructions, appearance));
          setEditing(null);
        }} />
      )}
    </div>
  );
}

export function ProjectSettings({ project, onClose, onSave }: { project: SidebarProject; onClose: () => void; onSave: (cwd: string, instructions: string, appearance: ProjectAppearance) => void }) {
  const tr = useT();
  const [cwd, setCwd] = useState(project.cwd ?? '');
  const [instructions, setInstructions] = useState(project.instructions ?? '');
  const [icon, setIcon] = useState(project.icon);
  const [color, setColor] = useState(project.color);
  return (
    <Dialog className="sidebar-project-settings" onClose={onClose} onKeyDown={(e) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
    }}>
      <h2>{tr("Edit project {name}", { name: project.name })}</h2>
      <form onSubmit={(e) => { e.preventDefault(); onSave(cwd, instructions, { icon, color }); }}>
        <label>
          <span>{tr("Default working folder")}</span>
          <Input value={cwd} onChange={(e) => setCwd(e.target.value)} maxLength={1024} autoFocus />
        </label>
        <label>
          <span>{tr("Project instructions")}</span>
          <Textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} maxLength={8000} rows={6} />
        </label>
        <div className="sidebar-project-field">
          <span>{tr("Project icon")}</span>
          <Select value={icon ?? "default"} onValueChange={(value) => setIcon(value === "star" || value === "code" ? value : undefined)}>
            <SelectTrigger aria-label={tr("Project icon")}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="default">{tr("Folder")}</SelectItem>
              <SelectItem value="star">{tr("Star")}</SelectItem>
              <SelectItem value="code">{tr("Code")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="sidebar-project-field">
          <span>{tr("Project color")}</span>
          <Select value={color ?? "default"} onValueChange={(value) => setColor(value === "green" || value === "amber" ? value : undefined)}>
            <SelectTrigger aria-label={tr("Project color")}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="default">{tr("Default")}</SelectItem>
              <SelectItem value="green">{tr("Green")}</SelectItem>
              <SelectItem value="amber">{tr("Amber")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="sidebar-project-settings-actions">
          <Button onClick={onClose}>{tr("Cancel")}</Button>
          <Button type="submit" variant="primary">{tr("Save")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** A right click on a sidebar row while the list shows folders: which folder the task goes into. */
export function FolderPick({ at, sidebar, taskId, onMove, onClose }: { at: { x: number; y: number }; sidebar: Sidebar; taskId: string; onMove: (folder: string | null) => void; onClose: () => void }) {
  const tr = useT();
  const cur = sidebar.projects.find((p) => p.id === sidebar.taskProjects[taskId])?.name ?? null;
  // Radix's radio values are strings: the "no folder" choice travels as "".
  return (
    <PointMenu at={at} label={tr("Move to project")} className="side-sort-menu" onClose={onClose}>
      <DropdownMenuLabel>{tr("Move to project")}</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={cur ?? ''} onValueChange={(v) => onMove(v || null)}>
        {[...sidebar.projects.map((p) => p.name), null].map((f) => (
          <DropdownMenuRadioItem key={f ?? ''} value={f ?? ''}>
            <I.folder />
            <span>{f ?? tr(NO_FOLDER)}</span>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </PointMenu>
  );
}
