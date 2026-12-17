// The service's unix sockets (TASKDESK_SOCKET, TASKDESK_ADMIN_SOCKET): never take one over from a process that still
// listens on it, and notice when the file at our path is no longer our own socket.
//
// Why: a test instance that inherited the service's socket variables removed the live service's socket files and bound
// its own; when it exited, nobody listened on the files any more (the service still held the deleted inodes), and
// the network node's serve got "connection refused" until a restart. Now a second process refuses a live socket, and the service
// binds its path again by itself when its file went away or went stale.
import fs from 'node:fs';
import net from 'node:net';

/** What is at a socket path: `none` (nothing), `other` (a file that is no socket: leave it), `dead` (a socket file
 *  nobody accepts on), `live` (a process accepts connections there; also when the check could not tell). */
export type SocketState = 'none' | 'other' | 'dead' | 'live';

export function probeSocket(file: string, timeoutMs = 1_000): Promise<SocketState> {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(file);
  } catch {
    return Promise.resolve('none');
  }
  if (!st.isSocket()) return Promise.resolve('other');
  return new Promise((resolve) => {
    const c = net.connect(file);
    let done = false;
    const end = (s: SocketState) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      c.destroy();
      resolve(s);
    };
    // No answer in time: someone may still hold it (a busy process). Never delete what might be live.
    const timer = setTimeout(() => end('live'), timeoutMs);
    c.once('connect', () => end('live'));
    c.once('error', (e: NodeJS.ErrnoException) => end(e.code === 'ECONNREFUSED' || e.code === 'ENOENT' ? 'dead' : 'live'));
  });
}

/** Makes `file` free for our own listen: removes a dead socket file, nothing else. `ok: false` when a live process
 *  listens there (or a file that is no socket is in the way), with the reason for the log. */
export async function claimSocketPath(file: string, timeoutMs?: number): Promise<{ ok: true } | { ok: false; reason: string }> {
  const state = await probeSocket(file, timeoutMs);
  if (state === 'live') return { ok: false, reason: `another process listens on ${file}` };
  if (state === 'other') return { ok: false, reason: `${file} exists and is not a socket` };
  if (state === 'dead') {
    try {
      fs.unlinkSync(file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return { ok: false, reason: `cannot remove the stale socket ${file}: ${(e as Error).message}` };
    }
  }
  return { ok: true };
}

/** Which socket file we bound: device and inode right after listen. */
export interface SocketId {
  dev: number;
  ino: number;
}
export const socketIdOf = (st: Pick<fs.Stats, 'dev' | 'ino'>): SocketId => ({ dev: st.dev, ino: st.ino });

/** Pure: is the file at our path still the socket we bound? `ok`, `missing` (removed), `replaced` (another file). */
export function socketFileState(now: Pick<fs.Stats, 'dev' | 'ino' | 'isSocket'> | null, mine: SocketId): 'ok' | 'missing' | 'replaced' {
  if (!now) return 'missing';
  return now.isSocket() && now.dev === mine.dev && now.ino === mine.ino ? 'ok' : 'replaced';
}

export function statOrNull(file: string): fs.Stats | null {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
}
