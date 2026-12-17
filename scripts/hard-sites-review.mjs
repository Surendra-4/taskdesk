#!/usr/bin/env node
// The weekly review of site reports (docs/hard-sites.md): reads the counts of the site-reports Worker and Taskdesk's
// list (server/hardsites.json) and says which sites to propose, which to watch and which the residential IP does not help.
// A maintainer (or the maintainer Bot) turns the proposals into one PR that edits hardsites.json; a person approves
// each site by merging it. Nothing here changes the list.
//
//   SITE_REPORTS_TOKEN=… node scripts/hard-sites-review.mjs [--json] [--min=3]
// TASKDESK_SITE_TALLY_URL overrides the Worker's address.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DEFAULT_TALLY_URL = 'https://site-reports.taskdesk.dev/v1/tally';

/**
 * Sorts the tally against the list (pure). `min`: different servers that must have reported a site before it is
 * proposed. A site counts only through reports from outside the residential IP (a block through it says the residential IP does not
 * help, not that the site blocks servers).
 */
export function review(sites, list, min = 3) {
  const listed = new Set(list.sites.map((s) => s.site));
  const propose = [];
  const watch = [];
  const homeFails = [];
  for (const s of sites) {
    const outside = s.servers - s.homeServers;
    if (listed.has(s.site)) {
      if (s.homeServers >= min) homeFails.push(s);
      continue;
    }
    if (list.helpers?.includes(s.site)) continue;
    if (outside >= min) propose.push(s);
    else if (outside > 0) watch.push(s);
  }
  return { propose, watch, homeFails };
}

const hows = (h) => Object.entries(h).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ');
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

export function markdown(r, min) {
  const line = (s) => `- **${s.site}**: ${s.servers} servers (${s.homeServers} through a residential IP), ${hows(s.hows)}, ${day(s.first)} to ${day(s.last)}`;
  return [
    `## Propose (${min}+ servers outside a residential IP)`,
    ...(r.propose.length ? r.propose.map(line) : ['- none']),
    '',
    '## Watch (fewer servers)',
    ...(r.watch.length ? r.watch.map(line) : ['- none']),
    '',
    '## Listed, but the residential IP does not help',
    ...(r.homeFails.length ? r.homeFails.map(line) : ['- none']),
  ].join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const min = Number(args.find((a) => a.startsWith('--min='))?.slice(6)) || 3;
  const token = process.env.SITE_REPORTS_TOKEN;
  if (!token) {
    console.error('SITE_REPORTS_TOKEN is not set (the Worker secret TALLY_TOKEN; site-reports/README.md).');
    process.exit(2);
  }
  const res = await fetch(process.env.TASKDESK_SITE_TALLY_URL || DEFAULT_TALLY_URL, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) {
    console.error(`The tally answered ${res.status}.`);
    process.exit(1);
  }
  const { sites } = await res.json();
  const list = JSON.parse(fs.readFileSync(new URL('../server/hardsites.json', import.meta.url), 'utf8'));
  const r = review(sites, list, min);
  console.log(args.includes('--json') ? JSON.stringify(r, null, 2) : markdown(r, min));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) void main();
