// Profile pictures of the people of a shared server (multiplayer). Each person has one of two:
//   - "upload": a picture the person chose in Settings › Profile (the app makes it small first).
//   - none: the apps draw the initial in the person's colour (the default).
// Files in <data>/avatars/: <id>.img (the picture) and index.json (a version per person for the apps' cache).
// Single-user Taskdesk never uses this. A sign-in account's picture (an older version kept one, `has: 'sso'`) no
// longer shows.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './store.ts';

export const AVATAR_DIR = path.join(DATA_DIR, 'avatars');
const INDEX = path.join(AVATAR_DIR, 'index.json');
const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** The largest picture kept (an upload is made 256 px by the app). */
export const MAX_BYTES = 1024 * 1024;
/** Where the apps load a picture: outside /api/, since an <img> cannot send the x-taskdesk header (index.ts). */
export const AVATAR_PATH = '/avatar/';

export type AvatarMode = 'upload' | 'initials';
type Entry = {
  /** The kind of picture in <id>.img. */
  type?: string;
  /** What <id>.img holds: only an upload shows. */
  has?: string;
  /** The first hex digits of the picture's SHA-256. */
  h?: string;
  v: number;
};
type Index = Record<string, Entry>;

function readIndex(): Index {
  try {
    const raw = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}
function writeIndex(ix: Index) {
  fs.mkdirSync(AVATAR_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${INDEX}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(ix, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, INDEX);
}
const fileOf = (id: string) => path.join(AVATAR_DIR, `${id}.img`);

/** The kind of image these bytes are (PNG, JPEG, WebP, GIF), else null. Pure, for tests. */
export function imageType(b: Buffer): string | null {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  return null;
}

/** Whether this entry shows a picture (an upload), else the initials. Pure, for tests. */
export function shown(e: Entry | undefined): boolean {
  return e?.has === 'upload' && !!e.type;
}

/** The address the apps load a person's picture from, or undefined (draw the initials). */
export function avatarUrl(id: string): string | undefined {
  const e = readIndex()[id];
  return shown(e) ? `${AVATAR_PATH}${id}?v=${e.v}${e.h ? `-${e.h}` : ''}` : undefined;
}

/** The people list of /api/me and /api/people with each one's picture. */
export function withAvatars<T extends { id: string }>(people: T[]): (T & { avatar?: string })[] {
  const ix = readIndex();
  return people.map((p) => {
    const e = ix[p.id];
    return shown(e) ? { ...p, avatar: `${AVATAR_PATH}${p.id}?v=${e!.v}${e!.h ? `-${e!.h}` : ''}` } : p;
  });
}

/** The picture's bytes and kind, or null. */
export function avatarFile(id: string): { type: string; data: Buffer } | null {
  if (!ID.test(id)) return null;
  const e = readIndex()[id];
  if (!shown(e)) return null;
  try {
    return { type: e!.type!, data: fs.readFileSync(fileOf(id)) };
  } catch {
    return null;
  }
}

/** What Settings shows: an upload or the initials, and the current address. */
export function avatarState(id: string): { mode: AvatarMode; url?: string } {
  const url = avatarUrl(id);
  return { mode: url ? 'upload' : 'initials', url };
}

function store(id: string, data: Buffer, type: string) {
  const ix = readIndex();
  const prev = ix[id];
  fs.mkdirSync(AVATAR_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${fileOf(id)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, fileOf(id));
  // The version also carries a hash of the picture, so a lost index.json never reuses an address a browser cached.
  const h = createHash('sha256').update(data).digest('hex').slice(0, 8);
  ix[id] = { type, has: 'upload', h, v: (prev?.v ?? 0) + 1 };
  writeIndex(ix);
}

/** The person's own upload. Throws with a message for the person on a bad file. */
export function setUpload(id: string, data: Buffer) {
  if (!ID.test(id)) throw new Error('Unknown person.');
  if (data.length > MAX_BYTES) throw new Error('The picture is too big (1 MB at most).');
  const type = imageType(data);
  if (!type) throw new Error('Not a picture (PNG, JPEG, WebP or GIF).');
  store(id, data, type);
}

/** GET /avatar/<id>: a person's picture for every person of the server (index.ts checks the Host and who asks). */
export function serveAvatar(res: import('node:http').ServerResponse, pathname: string) {
  const f = avatarFile(pathname.slice(AVATAR_PATH.length));
  if (!f) {
    res.writeHead(404, { 'cache-control': 'no-store' }).end();
    return;
  }
  // The address carries a version, so the apps keep it until it changes.
  res.writeHead(200, { 'content-type': f.type, 'content-length': f.data.length, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" });
  res.end(f.data);
}
