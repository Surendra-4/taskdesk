import type { Tone } from '../contracts/chatitem.gen.ts';

const activityLabels = {
  account: 'Account switched',
  provider: 'Model changed',
  place: 'Run location changed',
  rename: 'Chat renamed',
  schedule: 'Schedule updated',
  unschedule: 'Schedule removed',
  remind: 'Reminder set',
  reminded: 'Reminder due',
  unremind: 'Reminder removed',
  split: 'Chat split',
  merge: 'Chats merged',
  import: 'Chat imported',
} as const;

export const INFO_SUMMARY_KEYS = [
  'Model selected automatically', 'Model upgraded', 'Waiting for room', 'Request failed',
  'Folder unavailable', 'Model provider removed', 'Run location removed',
  'Repository cloning', 'Folder created', 'Folder selected', 'Computer disconnected',
  'Chat moved', 'Run location selected', 'Trying again', 'Update needs attention', 'Chat status updated',
  'Chat activity', ...Object.values(activityLabels),
] as const;

type SummaryKey = (typeof INFO_SUMMARY_KEYS)[number];

const needsSummary = (text: string) => text.length > 64 || /[\r\n]|https?:\/\/|(?:^|\s)[~.]?\/\S|\([^)]{12,}\)/.test(text);

/** Only the collapsed label. Keep the existing event text and translations for the expanded row. */
export function infoSummary(kind: string, text: string, opts: { act?: string; labelKey?: string; tone?: Tone } = {}): SummaryKey | undefined {
  const full = text.trim();
  if (!full) return undefined;
  if (kind === 'activity') {
    // Cards and grouped file-overlap details have their own presentation.
    if (opts.act === 'page' || opts.act === 'widget' || opts.act === 'overlap') return undefined;
    if (full.startsWith('Automatic: moved up to ')) return 'Model upgraded';
    if (full.startsWith('Automatic: ')) return 'Model selected automatically';
    const act = opts.act as keyof typeof activityLabels | undefined;
    if (act && Object.hasOwn(activityLabels, act)) return activityLabels[act];
    return needsSummary(full) ? 'Chat activity' : undefined;
  }
  if (kind === 'error') {
    if (opts.labelKey?.startsWith('The folder {dir}')) return 'Folder unavailable';
    if (opts.labelKey?.startsWith('The provider "{provider}"')) return 'Model provider removed';
    if (opts.labelKey?.startsWith('The place "{place}"')) return 'Run location removed';
    return 'Request failed';
  }
  if (kind === 'status') {
    if (full.startsWith('Waiting for room: ')) return 'Waiting for room';
    const key = opts.labelKey ?? '';
    if (key.startsWith('Cloning {origin}')) return 'Repository cloning';
    if (key.startsWith('Created the empty folder') || key.startsWith('Taskdesk made a new folder')) return 'Folder created';
    if (key.startsWith('Taskdesk chose the folder')) return 'Folder selected';
    if (key.startsWith('Computer offline.') || key.startsWith('Computer disconnected.')) return 'Computer disconnected';
    if (key.startsWith('Moved to {place}') || key.startsWith('Your computer could not take this task')) return 'Chat moved';
    if (key.startsWith('Runs on {name}') || key.startsWith('Taskdesk chose {place}')) return 'Run location selected';
    if (opts.tone === 'retry' && needsSummary(full)) return 'Trying again';
  }
  if (!needsSummary(full)) return undefined;
  return opts.tone === 'warn' || opts.tone === 'danger' ? 'Update needs attention' : 'Chat status updated';
}
