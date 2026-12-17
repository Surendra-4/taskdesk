// Pairing the phone app (iPhone and Android) from the web UI (no SSH): only through the server's Taskdesk network.
//   GET /api/mobile/pair   → { mesh: true }: ⇧I shows the phone invite link of POST /api/mesh/join (pairReply in
//                            mobile.ts). A computer without a server: 409 "The phone app needs a Taskdesk server."; a
//                            server without the network: 409 that says so.
//   POST /api/mobile/token → { token, target }: a phone that joined the Taskdesk network with a computer's invite link
//                            (a new server's setup code) asks for its own phone-listener token; target = the phone
//                            listener on the network (phoneTokenReply in mobile.ts). The person only, never an agent.
// Only on the web UI's listeners with their identity checks (identity.ts); the phone listener (mobile.ts `allowed`) does
// not allow it. Multiplayer: only a person, only their own token; never an agent. Never logged, never cached.
import type { Router } from './router.ts';
import { route } from './router.ts';
import { pairReply, phoneTokenReply } from '../mobile.ts';
import { isServer } from '../mode.ts';
import { meshConfig } from '../mesh.ts';

export function register(router: Router) {
  router.add((ctx, req, res, url) => {
    const { parts, method } = route(req, url);
    if (parts[0] !== 'api' || parts[1] !== 'mobile' || parts.length !== 3) return false;
    if (parts[2] === 'token' && method === 'POST') {
      const t = phoneTokenReply(ctx, meshConfig()?.mobileTarget ?? null);
      res.writeHead(t.status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(t.body));
      return true;
    }
    if (parts[2] !== 'pair' || method !== 'GET') return false;
    const r = pairReply(ctx, { server: isServer(), mesh: !!meshConfig() });
    res.writeHead(r.status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(r.body));
    return true;
  });
}
