import { addFolder, moveToFolder, removeFolder, sidebarOf, updateProject } from '../web/sidesort.ts';
import type { Sidebar } from '../web/api.ts';

// A phone sends a single edit. Apply it to the latest sidebar, preserving any unrelated changes on another device.
export function projectChange(current: Sidebar, body: Record<string, unknown>): { sidebar: Sidebar; id?: string } | { error: string } {
  const { action, id, task, name, cwd, instructions, icon, color } = body;
  let sidebar = current;
  let project = current.projects.find(p => p.id === id);
  if (action === 'move') {
    if (typeof task !== 'string' || !/^[\w-]{1,64}$/.test(task) || task === '__proto__') return { error: 'Invalid chat.' };
    if (id !== null && !project) return { error: 'This project no longer exists.' };
    return { sidebar: moveToFolder(current, task, project?.name ?? null) };
  }
  if (action === 'create' && typeof name === 'string') {
    sidebar = addFolder(current, name);
    if (sidebar === current) return { error: 'Choose a unique project name. You can have up to 50 projects.' };
    project = sidebar.projects.at(-1);
    sidebar = { ...sidebar, sort: 'folders' };
  } else if (action !== 'edit' && action !== 'remove') return { error: 'Invalid project action.' };
  if (!project) return { error: 'This project no longer exists.' };
  if (action === 'remove') return { sidebar: removeFolder(current, project.name) };
  if (typeof cwd !== 'string' || typeof instructions !== 'string' || instructions.length > 8000 || cwd.length > 1024) return { error: 'Invalid folder or instructions.' };
  return {
    id: project.id,
    sidebar: sidebarOf(updateProject(sidebar, project.id, cwd, instructions, {
      icon: icon === 'star' || icon === 'code' ? icon : undefined,
      color: color === 'green' || color === 'amber' ? color : undefined,
    })),
  };
}
