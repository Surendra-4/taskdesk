// Profile pictures (avatars.ts): which picture shows and uploads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-avatars-'));
process.env.TASKDESK_DATA = data;
const av = await import('./avatars.ts');
process.on('exit', () => fs.rmSync(data, { recursive: true, force: true }));

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24, 1)]);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(24, 2)]);

test('imageType knows PNG, JPEG, WebP and GIF, nothing else', () => {
  assert.equal(av.imageType(png), 'image/png');
  assert.equal(av.imageType(jpeg), 'image/jpeg');
  assert.equal(av.imageType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(av.imageType(Buffer.from('GIF89a......')), 'image/gif');
  assert.equal(av.imageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(av.imageType(Buffer.from('short')), null);
});

test('nobody has a picture at first: the initials', () => {
  assert.equal(av.avatarUrl('ana'), undefined);
  assert.deepEqual(av.avatarState('ana'), { mode: 'initials', url: undefined });
  assert.deepEqual(av.withAvatars([{ id: 'ana', name: 'Ana' }]), [{ id: 'ana', name: 'Ana' }]);
});

test('an upload shows, and a new one gets a new address', () => {
  av.setUpload('ana', jpeg);
  const first = av.avatarUrl('ana')!;
  assert.match(first, /^\/avatar\/ana\?v=\d+-[0-9a-f]{8}$/);
  assert.deepEqual(av.avatarFile('ana'), { type: 'image/jpeg', data: jpeg });
  assert.equal(av.avatarState('ana').mode, 'upload');
  assert.equal(av.withAvatars([{ id: 'ana' }])[0].avatar, first);
  av.setUpload('ana', png);
  assert.notEqual(av.avatarUrl('ana'), first, 'a new version, so the apps load it again');
  assert.equal(av.avatarFile('ana')!.type, 'image/png');
});

test('uploads must be small pictures', () => {
  assert.throws(() => av.setUpload('ana', Buffer.from('<svg onload=alert(1)>............')), /Not a picture/);
  assert.throws(() => av.setUpload('ana', Buffer.concat([png, Buffer.alloc(av.MAX_BYTES)])), /too big/);
  assert.throws(() => av.setUpload('../x', png), /Unknown person/);
});

test('a sign-in account picture an older version kept no longer shows', () => {
  fs.writeFileSync(path.join(av.AVATAR_DIR, 'bo.img'), jpeg);
  const index = path.join(av.AVATAR_DIR, 'index.json');
  const ix = JSON.parse(fs.readFileSync(index, 'utf8'));
  ix.bo = { type: 'image/jpeg', has: 'sso', sso: 'https://lh3.googleusercontent.com/a/x', v: 1 };
  fs.writeFileSync(index, JSON.stringify(ix));
  assert.equal(av.avatarUrl('bo'), undefined);
  assert.equal(av.avatarFile('bo'), null);
  assert.deepEqual(av.avatarState('bo'), { mode: 'initials', url: undefined });
  av.setUpload('bo', png);
  assert.equal(av.avatarState('bo').mode, 'upload');
});
