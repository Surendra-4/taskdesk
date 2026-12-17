#!/usr/bin/env node
// Where each release channel stands, for the agent that proposes promotions (docs/RELEASING.md, "Channels and
// promotion"): per channel (edge, beta, stable) the commit, tag, date and the iPhone build and Android versionCode on
// it; the commits between edge → beta and beta → stable; the beta candidate and its CI state; the stable candidate (the
// newest beta 24 h old while no regression is open); open bugs since the
// last beta. Reads GitHub only (gh with GH_TOKEN or the person's own login), no Apple or Google key: the builds come
// from the ios-b* and android-b* tags (android-v* before).
// Usage: node scripts/release-status.mjs [--json] [--text]   (default: the JSON, then the text)
import { allTags, androidInfo, branchCommits, buildsOn, canaryStatus, ciOf, commitOf, commitsBetween, findCandidate, openIssues, releaseDate, releaseNotes, versionBumpState, REPO, BRANCH } from './release-gh.mjs'
import { buildTags, compareVersions, hoursSince, newestBeta, newestStable, phoneBuildsFromNotes, pickStableBeta, releasePlatformChoice, releaseTags, statusText } from './release-lib.mjs'

const args = new Set(process.argv.slice(2))
const wantJson = args.has('--json') || !args.has('--text')
const wantText = args.has('--text') || !args.has('--json')

const tags = allTags()
const names = tags.map((t) => t.name)
const shaOf = (tag) => tags.find((t) => t.name === tag)?.sha ?? null

async function channel(tag, sha, date) {
  if (!sha) return null
  return { tag, sha, date, hours: hoursSince(date), ...(await buildsOn(sha, tags, [])), ...phoneBuildsFromNotes(releaseNotes(tag)) }
}

const head = commitOf(BRANCH)
const { ios, android, desktop } = buildTags(tags)
const edge = {
  tag: null, sha: head.sha, date: head.date, hours: hoursSince(head.date),
  ios: ios[0] ? { build: ios[0].build, tag: ios[0].name, sha: ios[0].sha } : null,
  android: androidInfo(android[0]),
  desktop: desktop[0] ? { version: desktop[0].version, tag: desktop[0].name, sha: desktop[0].sha } : null,
}
const b = newestBeta(names)
const s = newestStable(names)
const beta = b ? await channel(b.tag, shaOf(b.tag), releaseDate(b.tag, shaOf(b.tag))) : null
const stable = s ? await channel(s.tag, shaOf(s.tag), releaseDate(s.tag, shaOf(s.tag))) : null

let candidate = null
try {
  const c = findCandidate(tags)
  if (c) candidate = { sha: c.sha, subject: c.subject, date: c.date, ci: c.ci, hoursOnMaster: hoursSince(c.date), note: c.ci === 'green-pr' ? `its own ${BRANCH} checks did not finish; the pull request's passed` : '' }
} catch (e) {
  const c = branchCommits(1)[0]
  candidate = { sha: c.sha, subject: c.subject, date: c.date, ci: ciOf(c.sha), hoursOnMaster: hoursSince(c.date), note: e.message }
}

// Open bugs that came in since the last beta (all open bugs while there is none), and every open regression: an open
// `regression` issue blocks the release train (docs/RELEASING.md).
const since = beta?.date ?? stable?.date ?? null
const bugs = openIssues('bug').filter((i) => !since || i.createdAt >= since)
const regressions = openIssues('regression')

// The beta the next stable train takes (promote.mjs stable default): the newest beta 24 h old with no open regression
// at all. The phone builds' review state is not on GitHub: the agent checks it before it promotes.
const betasSinceStable = releaseTags(names).filter((t) => t.beta !== null && (!s || compareVersions(t.version, s.version) > 0))
  .map((t) => ({ ...t, date: releaseDate(t.tag, shaOf(t.tag)) }))
const stablePick = pickStableBeta({ betas: betasSinceStable, stable: s, regressions })
const stableCandidate = stablePick.beta
  ? { tag: stablePick.beta.tag, sha: shaOf(stablePick.beta.tag), date: stablePick.beta.date, hours: hoursSince(stablePick.beta.date), platforms: releasePlatformChoice(releaseNotes(stablePick.beta.tag)) }
  : { tag: null, reason: stablePick.reason }

const status = {
  repo: REPO, branch: BRANCH, now: new Date().toISOString(),
  edge, beta, stable,
  edgeToBeta: commitsBetween(beta?.sha ?? stable?.sha, edge.sha),
  betaToStable: beta ? commitsBetween(stable?.sha, beta.sha) : [],
  candidate,
  stableCandidate,
  // After a stable: package.json on the branch still at the released version (the version bump pull request is not
  // merged), so no beta can be made (docs/RELEASING.md, "Version names").
  versionBump: versionBumpState(tags),
  canary: canaryStatus({ branch: BRANCH }),
  hoursSinceBeta: beta?.hours ?? null,
  hoursSinceStable: stable?.hours ?? null,
  bugs,
  regressions,
}
if (wantJson) console.log(JSON.stringify(status, null, 2))
if (wantText) console.log(`${wantJson ? '\n' : ''}${statusText(status)}`)
