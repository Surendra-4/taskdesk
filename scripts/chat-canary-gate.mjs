#!/usr/bin/env node
// Cheap gate for the nightly chat canary check (docs/chat-canary.md, server/schedgate.ts): reads the latest nightly
// report written by scripts/chat-canary-nightly.sh (under ~/.taskdesk/chat-canary/latest) and checks for open
// `chat-canary` GitHub issues. On a fresh green run with no open issue it prints TASKDESK_SKIP and exits 1 (zero AI
// tokens). On a red run, a missing/stale report (>26 h), or a green run with an open issue to close, it prints the
// reason and report and exits 0 so the scheduled agent wakes up.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gateDecision } from './chat-canary-lib.mjs';

const realHome = process.env.TASKDESK_REAL_HOME || os.homedir();
const reports = process.env.CHAT_CANARY_REPORTS || path.join(realHome, '.taskdesk/chat-canary');
const latest = path.join(reports, 'latest');
const repo = process.env.CANARY_ISSUE_REPO || 'taskdeskdev/taskdesk';

let result = null;
try {
  result = JSON.parse(fs.readFileSync(path.join(latest, 'result.json'), 'utf8'));
} catch {}

let issues = [];
if (process.env.CANARY_GATE_NO_GH !== '1') {
  try {
    const out = execFileSync('gh', ['issue', 'list', '-R', repo, '--label', 'chat-canary', '--state', 'open', '--json', 'number,title,url'], {
      encoding: 'utf8',
      timeout: 15_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const parsed = JSON.parse(out);
    if (Array.isArray(parsed)) issues = parsed;
  } catch {}
}

const d = gateDecision({ result, openIssues: issues.length });
if (!d.run) {
  console.log('TASKDESK_SKIP');
  process.exit(1);
}

console.log(`Chat canary gate: ${d.reason}`);
console.log(`Report folder: ${latest}`);
if (issues.length) {
  console.log('Open chat-canary issues:');
  for (const i of issues) console.log(`- #${i.number} ${i.title} (${i.url})`);
}
try {
  const md = fs.readFileSync(path.join(latest, 'report.md'), 'utf8').trim();
  if (md) console.log(`\n${md}`);
} catch {}
process.exit(0);
