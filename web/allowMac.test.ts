import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('AllowMac Cua Driver row shows immediate install status, disables the button while busy, and offers Retry on error', () => {
  const src = readFileSync(new URL('./AllowMac.tsx', import.meta.url), 'utf8');
  assert.match(src, /pending === 'install'\s*\?\s*tr\('Starting Cua Driver installation…'\)/);
  assert.match(src, /install\.state === 'running'\s*\?\s*tr\('Installing Cua Driver…'\)/);
  assert.match(src, /actLabel:\s*error\s*\?\s*tr\('Retry'\)\s*:\s*cua\.installed\s*\?\s*tr\('Allow…'\)\s*:\s*tr\('Install'\)/);
  assert.match(src, /<Button\b[^>]*busy=\{r\.busy\}[^>]*disabled=\{r\.busy\}/);
  assert.match(src, /role="status"/);
  assert.match(src, /role="alert"/);
});
