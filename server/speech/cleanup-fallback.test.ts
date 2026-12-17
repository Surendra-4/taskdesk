// Automatic voice clean-up fallback only uses providers allowed for automatic switching.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-cleanup-fallback-'));
fs.mkdirSync(path.join(dir, 'data', 'events'), { recursive: true });
process.env.TASKDESK_DATA = path.join(dir, 'data');
process.env.HOME = dir;
process.env.TASKDESK_KIT_SECRETS = 'file';
process.env.TASKDESK_MOBILE = '0';

const settings = await import('../settings.ts');
const llm = await import('./llm.ts');

test('automatic clean-up falls back only to automatic providers, not ask-first paid ones', async () => {
  const prov = (id: string, kind: string, models: string[] = []) => ({ id, name: id, kind, models }) as never;
  const all = [prov('claude', 'claude'), prov('openrouter', 'openrouter', ['moonshotai/kimi']), prov('codex', 'codex', ['gpt'])];
  const tiers = async (p: { kind: string }) => (p.kind === 'codex' ? { strong: 'gpt-big', fast: 'gpt-mini' } : { strong: '', fast: '' });
  settings.saveSettings({ use: { provider: 'claude', model: 'opus' }, fallback: { by: 'order', order: ['claude', 'openrouter', 'codex'], modes: {} } });
  assert.deepEqual(await llm.autoCleanupModels(null, all, () => 'cheap/model', tiers, () => true), [
    { provider: 'claude', model: 'haiku' },
    { provider: 'codex', model: 'gpt-mini' },
  ]);
  settings.saveSettings({ fallback: { by: 'order', order: ['claude', 'openrouter', 'codex'], modes: { openrouter: 'auto' } } });
  assert.deepEqual(await llm.autoCleanupModels(null, all, () => 'cheap/model', tiers, () => true), [
    { provider: 'claude', model: 'haiku' },
    { provider: 'openrouter', model: 'cheap/model' },
    { provider: 'codex', model: 'gpt-mini' },
  ]);
});
