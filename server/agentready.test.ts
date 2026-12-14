// Is a provider's agent ready on the person's computer (agentready.ts): the command per engine, the reasons in words,
// and unknown (an older app) never blocks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentBin, computerBins, notReadyOn } from './agentready.ts';
import { AGENTS } from './acpagents.ts';
import { ENGINES, ENGINE_CLI, ENGINE_IDS } from './engines.ts';

test('every engine that runs on a computer names what it starts there, the others nothing', () => {
  for (const e of ENGINE_IDS) assert.equal(!!ENGINE_CLI[e], ENGINES[e].elsewhere, e);
  assert.equal(agentBin('claude'), 'claude');
  assert.equal(agentBin('antigravity'), 'agy');
  assert.equal(agentBin('acp', 'kiro'), 'kiro-cli');
  assert.equal(agentBin('codex'), null);
  const bins = computerBins();
  for (const b of ['claude', 'agy', ...AGENTS.map((a) => a.bin)]) assert.ok(bins.includes(b), b);
});

test('not installed, not signed in, or ready', () => {
  const there = { agents: { claude: { cli: true }, agy: { cli: false, signedIn: false }, 'kiro-cli': { cli: true } } };
  assert.equal(notReadyOn('claude', undefined, 'OpenRouter', 'anns-laptop', there), null);
  assert.equal(notReadyOn('antigravity', undefined, 'Google Antigravity', 'anns-laptop', there), 'Google Antigravity is not installed on anns-laptop: install it and sign in there.');
  assert.equal(notReadyOn('antigravity', undefined, 'Google Antigravity', 'anns-laptop', { agents: { agy: { cli: true, signedIn: false } } }), 'Google Antigravity is not signed in on anns-laptop: sign in there.');
  assert.equal(notReadyOn('antigravity', undefined, 'Google Antigravity', 'anns-laptop', { agents: { agy: { cli: true, signedIn: true } } }), null);
  assert.equal(notReadyOn('acp', 'kiro', 'Kiro', 'anns-laptop', there), null);
  assert.equal(notReadyOn('acp', 'opencode', 'OpenCode', 'anns-laptop', { agents: { opencode: { cli: false } } }), 'OpenCode is not installed on anns-laptop: install it and sign in there.');
  // Claude Code gets its account from the server: only the install counts, and the command is named.
  assert.equal(notReadyOn('claude', undefined, 'OpenRouter', 'anns-laptop', { agents: { claude: { cli: false } } }), 'Claude Code is not installed on anns-laptop: install it there.');
});

test('a computer that says nothing about it does not block (an older app)', () => {
  assert.equal(notReadyOn('antigravity', undefined, 'Google Antigravity', 'x', null), null);
  assert.equal(notReadyOn('antigravity', undefined, 'Google Antigravity', 'x', {}), null);
  assert.equal(notReadyOn('acp', 'opencode', 'OpenCode', 'x', { agents: { claude: { cli: true } } }), null);
  assert.equal(notReadyOn('codex', undefined, 'Codex', 'x', { agents: {} }), null);
  // An older app reports Claude Code only through `claude`.
  assert.match(notReadyOn('claude', undefined, 'Claude', 'x', { claude: { cli: false, signedIn: false, email: null } })!, /not installed on x/);
});
