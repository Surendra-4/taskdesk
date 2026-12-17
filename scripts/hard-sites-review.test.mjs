import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markdown, review } from './hard-sites-review.mjs';

const list = { sites: [{ site: 'linkedin.com' }], helpers: ['challenges.cloudflare.com'] };
const s = (site, servers, homeServers = 0) => ({ site, servers, homeServers, hows: { cloudflare: servers }, listed: false, first: 0, last: 86_400_000 });

test('sites many servers report are proposed; fewer are watched; blocks through the residential IP count apart', () => {
  const r = review([s('new.example', 4, 1), s('few.example', 2), s('home.example', 3, 3), s('linkedin.com', 5, 3), s('challenges.cloudflare.com', 9)], list, 3);
  assert.deepEqual(r.propose.map((x) => x.site), ['new.example']);
  assert.deepEqual(r.watch.map((x) => x.site), ['few.example']);
  assert.deepEqual(r.homeFails.map((x) => x.site), ['linkedin.com']);
  assert.match(markdown(r, 3), /\*\*new\.example\*\*: 4 servers \(1 through a residential IP\)/);
});
