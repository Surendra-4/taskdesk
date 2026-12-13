// A Windows PC's file over the computer channel (server/winfile.ts): the scripts take the path only as base64 and
// refuse Taskdesk's own files and a bad token. The real PowerShell run is in computerimport-ps.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OWN_FILES, WIN_FILE, readFilePs, recyclePs } from './winfileps.ts';

test('the path goes in as base64 only; bad paths and tokens are refused', () => {
  const tok = 'a'.repeat(20);
  const evil = "C:\\Users\\ann\\Downloads\\x'; Remove-Item C:\\ -Recurse; '.csv";
  const s = readFilePs(tok, evil, 1000);
  assert.doesNotMatch(s, /Remove-Item C:\\\\ -Recurse/);
  assert.match(s, new RegExp(Buffer.from(evil).toString('base64').replace(/[+/=]/g, '\\$&')));
  assert.doesNotMatch(recyclePs(evil), /Remove-Item C:/);
  assert.throws(() => readFilePs('x; rm', 'C:\\a.csv', 10), /bad token/);
  assert.match(readFilePs(tok, 'C:\\a.csv', 10), /\$f\.FullName -match '\(\^\|/, 'the resolved path is checked again on the PC');
  assert.match(readFilePs(tok, 'C:\\a.csv', 10), /ReparsePoint/, 'symlinks and junctions are refused on read');
  assert.match(recyclePs('C:\\a.csv'), /ReparsePoint/, 'symlinks and junctions are refused on recycle');
  assert.match(recyclePs('C:\\a.csv'), /\$f\.FullName -match '\(\^\|/, 'resolved path is checked on recycle');
  for (const bad of ['relative.csv', '/Users/ann/a.csv', 'C:\\Users\\ann\\.taskdesk\\key', '~\\.taskdesk\\x', 'C:\\a\nb', 'C:\\Users\\ann\\TASKDE~1\\key', 'C:\\Users\\ann\\.taskdesk.\\key', 'C:\\Users\\ann\\AppData\\Roaming\\Taskdesk\\device-key.json', 'C:\\Users\\ann\\AppData\\Local\\taskdesk\\Update.exe']) assert.throws(() => readFilePs(tok, bad, 10), /bad path/, bad);
  for (const ok of ['C:\\Users\\ann\\Downloads\\passwords.csv', 'D:/x/bitwarden.json', '\\\\server\\share\\a.csv', '~\\Downloads\\a.csv']) assert.ok(WIN_FILE.test(ok) && !OWN_FILES.test(ok), ok);
});
