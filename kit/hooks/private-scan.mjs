#!/usr/bin/env node
// taskdesk private-scan: a PreToolUse hook that keeps private and infra data (our IPs, host and
// tailnet names, staff emails, phone numbers, Slack IDs, names from the private denylist) out of what
// a public repo publishes: commit messages, PR titles and bodies, branch names. Only in repos that opt
// in with a .private-scan.json at their top level (Taskdesk does); other repos are not checked.
//   Bash: git commit -m/-F, heredocs, gh pr create/edit --title/--body/--body-file/--head,
//         git checkout -b / switch -c / branch <new> / push <remote> <branch>
// The diff itself is checked by the repo's git pre-commit hook (.githooks/pre-commit).
// The rules are in lib/privatescan.mjs. A hit exits 2 with what to fix; everything else exits 0.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CONFIG_FILE, HOW_TO_FIX, format, loadConfig, loadDenylist, repoRoot, scanText } from '../lib/privatescan.mjs'

/** Splits a shell command into words and separators (&&, ||, ;, |, newline); quotes and escapes resolved. */
export function words(cmd) {
  const out = []
  let cur = null
  let i = 0
  const push = () => {
    if (cur !== null) out.push(cur)
    cur = null
  }
  while (i < cmd.length) {
    const c = cmd[i]
    if (c === "'") {
      const j = cmd.indexOf("'", i + 1)
      cur = (cur ?? '') + cmd.slice(i + 1, j < 0 ? cmd.length : j)
      i = j < 0 ? cmd.length : j + 1
    } else if (c === '"') {
      let j = i + 1
      let s = ''
      let depth = 0
      while (j < cmd.length && (cmd[j] !== '"' || depth > 0)) {
        if (cmd[j] === '\\' && j + 1 < cmd.length && '"\\$`'.includes(cmd[j + 1])) {
          s += cmd[j + 1]
          j += 2
          continue
        }
        if (cmd[j] === '$' && cmd[j + 1] === '(') depth++
        else if (cmd[j] === ')' && depth > 0) depth--
        s += cmd[j++]
      }
      cur = (cur ?? '') + s
      i = j + 1
    } else if (c === '\\' && i + 1 < cmd.length) {
      cur = (cur ?? '') + cmd[i + 1]
      i += 2
    } else if (/[\s]/.test(c)) {
      push()
      if (c === '\n') out.push({ sep: '\n' })
      i++
    } else if ('&|;'.includes(c)) {
      push()
      const two = cmd.slice(i, i + 2)
      out.push({ sep: two === '&&' || two === '||' ? two : c })
      i += two === '&&' || two === '||' ? 2 : 1
    } else {
      cur = (cur ?? '') + c
      i++
    }
  }
  push()
  return out
}

/** The bodies of the command's heredocs (<<EOF … EOF). */
export function heredocs(cmd) {
  return [...cmd.matchAll(/<<-?\s*(['"]?)([A-Za-z_][\w]*)\1[^\n]*\n([\s\S]*?)\n\s*\2\s*(?=\n|$|\))/g)].map(m => m[3])
}

const readFile = (f, cwd) => {
  try {
    return fs.readFileSync(path.resolve(cwd, f), 'utf8')
  } catch {
    return ''
  }
}

/** What a command publishes: { texts: [{where, text}], branches: [name], dir } (dir from cd/-C). */
export function published(cmd, cwd = process.cwd()) {
  const texts = []
  const branches = []
  let dir = cwd
  const ws = words(cmd)
  const segs = [[]]
  for (const w of ws) typeof w === 'string' ? segs.at(-1).push(w) : segs.push([])
  let publishes = false
  for (let seg of segs) {
    if (seg[0] === 'cd' && seg[1]) dir = path.resolve(dir, seg[1])
    let at = cwd
    if (seg[0] === 'git') {
      // git -C dir …, git -c k=v …
      let k = 1
      while (seg[k]?.startsWith('-')) {
        if (seg[k] === '-C') at = path.resolve(dir, seg[k + 1] ?? '.')
        k += seg[k] === '-C' || seg[k] === '-c' ? 2 : 1
      }
      if (at !== cwd) dir = at
      const sub = seg[k]
      const a = seg.slice(k + 1)
      if (sub === 'commit') {
        publishes = true
        for (let i = 0; i < a.length; i++) {
          a[i] = a[i].replace(/^-[aeinopqsvz]+(?=[mF])/, '-') // -am "…" is -a -m "…"
          const m = /^(?:-m|--message)(?:=(.*))?$/.exec(a[i])
          const f = /^(?:-F|--file)(?:=(.*))?$/.exec(a[i])
          if (m) texts.push({ where: 'commit message', text: m[1] ?? a[++i] ?? '' })
          else if (/^-m./.test(a[i])) texts.push({ where: 'commit message', text: a[i].slice(2) })
          else if (f) {
            const file = f[1] ?? a[++i]
            if (file && file !== '-') texts.push({ where: 'commit message', text: readFile(file, dir) })
          }
        }
      } else if (sub === 'checkout' || sub === 'switch') {
        const i = a.findIndex(x => /^-[bBcC]$/.test(x) || x === '--orphan')
        if (i >= 0 && a[i + 1]) branches.push(a[i + 1])
      } else if (sub === 'branch') {
        const plain = a.filter(x => !x.startsWith('-'))
        const rename = a.some(x => /^-(m|M|-move)$/.test(x))
        if (plain.length && !a.some(x => /^-(d|D|-delete|l|-list|a|r|v|vv|-show-current|u|-set-upstream-to.*)$/.test(x)))
          branches.push(rename ? plain.at(-1) : plain[0])
      } else if (sub === 'push') {
        const plain = []
        for (let i = 0; i < a.length; i++) {
          if (/^(-o|--push-option|--repo|--receive-pack|--exec)$/.test(a[i])) i++
          else if (!a[i].startsWith('-')) plain.push(a[i])
        }
        for (const ref of plain.slice(1)) {
          const name = ref.replace(/^\+/, '').split(':').at(-1).replace(/^refs\/heads\//, '')
          if (name && name !== 'HEAD' && !name.startsWith('refs/tags/')) branches.push(name)
        }
      } else if (sub === 'tag') publishes = true
    } else if (seg[0] === 'gh' && seg[1] === 'pr' && /^(create|edit|new)$/.test(seg[2] ?? '')) {
      publishes = true
      const a = seg.slice(3)
      for (let i = 0; i < a.length; i++) {
        const opt = /^(--title|-t|--body|-b|--body-file|-F|--head|-H)(?:=(.*))?$/.exec(a[i])
        if (!opt) continue
        const v = opt[2] ?? a[++i] ?? ''
        if (/^(--title|-t)$/.test(opt[1])) texts.push({ where: 'PR title', text: v })
        else if (/^(--body|-b)$/.test(opt[1])) texts.push({ where: 'PR body', text: v })
        else if (/^(--body-file|-F)$/.test(opt[1])) {
          if (v !== '-') texts.push({ where: 'PR body', text: readFile(v, dir) })
        } else branches.push(v.split(':').at(-1))
      }
    }
  }
  if (publishes) for (const h of heredocs(cmd)) texts.push({ where: 'message (heredoc)', text: h })
  return { texts, branches, dir }
}

/** The findings of one tool call; empty when it may run (also when the repo does not opt in). */
export function check(call, env = process.env) {
  if (call?.tool_name !== 'Bash') return []
  const cmd = String(call.tool_input?.command ?? '')
  if (!/\b(git|gh)\b/.test(cmd)) return []
  const cwd = call.cwd ?? process.cwd()
  const { texts, branches, dir } = published(cmd, cwd)
  if (!texts.length && !branches.length) return []
  const root = repoRoot(fs.existsSync(dir) ? dir : cwd)
  if (!root || !fs.existsSync(path.join(root, CONFIG_FILE))) return []
  const opts = { config: loadConfig(root), deny: loadDenylist(env) }
  const out = []
  for (const t of texts) out.push(...scanText(t.text, { ...opts, where: t.where }))
  for (const b of branches) {
    const where = `branch ${b}`
    out.push(...scanText(b, { ...opts, where }), ...scanText(b.replace(/[/_]/g, ' '), { ...opts, where }))
  }
  const seen = new Set()
  return out.filter(f => !seen.has(`${f.where}|${f.rule}|${f.value}`) && seen.add(`${f.where}|${f.rule}|${f.value}`))
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  let call = {}
  try {
    call = JSON.parse(fs.readFileSync(0, 'utf8') || '{}')
  } catch {
    process.exit(0)
  }
  let found = []
  try {
    found = check(call)
  } catch {
    process.exit(0)
  }
  if (found.length) {
    process.stderr.write(
      `Blocked by taskdesk (private-scan): this repo goes public, and the call would publish private data:\n${format(found)}\n${HOW_TO_FIX}\n`,
    )
    process.exit(2)
  }
  process.exit(0)
}
