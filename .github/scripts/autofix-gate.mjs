#!/usr/bin/env node
// The rules that decide whether an automatic error fix may go live without a
// person (escoresheet/docs/error-autofix.md, "The merge gate"), and the steps
// of .github/workflows/autofix-merge.yml that use them. Claude proposes a pull
// request with the label `autofix`; this file, from main, decides. It never
// runs or checks out anything of the pull request.
//
//   autofix-gate.mjs explain <number>   the verdict on one pull request, changes nothing
//   autofix-gate.mjs pick               the pull request to merge now -> GITHUB_OUTPUT
//   autofix-gate.mjs merge              PR_NUMBER at HEAD_SHA, judged once more; starts main's tests
//   autofix-gate.mjs watch              MERGE_SHA on main: tests and web builds -> result=ok|bad|unknown
//   autofix-gate.mjs finish-undo        UNDO_SHA (branch UNDO_BRANCH) becomes main once its tests are green
//   autofix-gate.mjs tell               MESSAGE as a comment on PR_NUMBER (LABEL: one to add)
//
// Environment: GH_TOKEN, GITHUB_REPOSITORY. No npm packages.
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const LABEL = 'autofix'
export const UNDONE = 'autofix-undone'
export const HELD = 'autofix-held'
export const OWNER = 'Lucanepa'
export const REQUIRED = ['scan', 'test', 'backend']
// The desktop app's Rust components. A fix this gate lets through cannot touch
// them (judgeFiles), and a notice without a release that fixes it can stay red
// for weeks (owner, 27.12.2026).
export const IGNORED = 'cargo'
const WORKFLOWS = ['leak-scan.yml', 'frontend-tests.yml', 'backend-tests.yml']
const ACTIONS_APP = 15368
const PAGES_APP = 'cloudflare-workers-and-pages'
export const LIMITS = Object.freeze({ files: 8, lines: 80, perDay: 2, undoneDays: 30 })

const SRC = 'escoresheet/frontend/src/'
const TEST_RE = /(^|\/)__tests__\/[^/]+\.test\.jsx?$/
// What a wrong change could spoil without a test noticing, or what keeps
// matches, people and accounts safe: always a person's merge.
const SENSITIVE = [
  /^(db|domain|contexts|legal|services|constants|diagnostics)\//,
  /^App\.jsx$/,
  /(^|\/)(auth|manage|corrections|rectify|rosters|rosterPhoto|signature|phonePair|connect|errorReport|activity|backupCrypto|nativeBackup|stickBackup)\//,
  /^lib\/(?!utils\.js$|selectAll\.js$|helpFiles\.js$|scoresheetWarmup\.js$)/,
  /(sync|sign|scoresheet|swissSheet|roster|backup|restore|session|account|access|licen[cs]e|password|passkey|pin(?!g)|token|wipe|handover|relay|realtime|eventCapture|scorerActions|classify)/i,
  /(^|\/)(Scoreboard|MatchSetup|MatchEnd|MatchEntry|CoinToss|EasyMatchModal|ManualAdjustments|ErrorBoundary)\.jsx$/
]
// Added code that reaches out, stores, runs text as code or silences a check
const FORBIDDEN = [
  [/\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts)\b/, 'a network call'],
  [/\b(eval|Function)\s*\(|\bimport\s*\(|javascript:/, 'code from text or a dynamic import'],
  [/dangerouslySetInnerHTML|\b(inner|outer)HTML\b|insertAdjacentHTML|document\.write|createElement\s*\(\s*['"`](script|iframe)/, 'raw HTML'],
  [/\b(localStorage|sessionStorage|indexedDB|cookie)\b/, 'stored data'],
  [/(https?|wss?):\/\//, 'an address'],
  [/\b(atob|btoa|fromCharCode)\b|\\x[0-9a-f]{2}|\\u\{?[0-9a-f]{2,}/i, 'encoded text'],
  [/eslint-disable|@ts-(ignore|nocheck|expect-error)/, 'a silenced check'],
  // eslint-disable-next-line no-control-regex
  [/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/, 'invisible characters']
]
const SKIPPED_TEST = /\b(it|test|describe)\s*\.\s*(skip|only|todo|skipIf|runIf|fails)\b|\b(xit|xdescribe|fit|fdescribe)\s*\(/
const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*|\brequire\s*\(\s*)(['"])([^'"]+)\1/g

const addedLines = (patch) => String(patch || '').split('\n').filter((l) => l.startsWith('+')).map((l) => l.slice(1))

/** missing | pending | failed | green, of the GitHub Actions runs with a name. */
export function checkState(runs, name, sha) {
  const mine = runs.filter((r) => r.name === name && r.app?.id === ACTIONS_APP && r.head_sha === sha)
  if (!mine.length) return 'missing'
  if (mine.some((r) => r.status === 'completed' && r.conclusion !== 'success')) return 'failed'
  return mine.some((r) => r.status !== 'completed') ? 'pending' : 'green'
}

/** What of the changed files keeps the pull request for a person: a list of reasons. */
export function judgeFiles(files) {
  const no = []
  if (!files.length || files.length > LIMITS.files) no.push(`${files.length} files (1 to ${LIMITS.files})`)
  const tests = []
  let lines = 0
  for (const f of files) {
    const name = String(f.filename)
    if (!/^[A-Za-z0-9_./-]+$/.test(name) || name.split('/').some((p) => p === '..' || p.startsWith('.')) || !name.startsWith(SRC)) { no.push(`outside ${SRC}: ${name.slice(0, 120)}`); continue }
    if (!/\.jsx?$/.test(name)) no.push(`not a .js or .jsx file: ${name}`)
    if (f.status !== 'added' && f.status !== 'modified') no.push(`${f.status}: ${name}`)
    if (typeof f.patch !== 'string') no.push(`no readable diff: ${name}`)
    const added = addedLines(f.patch)
    if (TEST_RE.test(name)) {
      tests.push(name)
      if (f.deletions > 0) no.push(`changes or removes lines of a test: ${name}`)
      if (added.some((l) => SKIPPED_TEST.test(l))) no.push(`skips or singles out a test: ${name}`)
      continue
    }
    if (/__tests__|\.test\./.test(name)) no.push(`a test helper: ${name}`)
    lines += f.additions + f.deletions
    const rel = name.slice(SRC.length)
    if (SENSITIVE.some((re) => re.test(rel))) no.push(`a part a person merges: ${name}`)
    for (const [re, what] of FORBIDDEN) if (added.some((l) => re.test(l))) no.push(`adds ${what}: ${name}`)
    for (const l of added) for (const m of l.matchAll(IMPORT_RE)) if (!m[2].startsWith('.') && !/^react(-dom)?$/.test(m[2])) no.push(`imports a package: ${name}`)
  }
  if (lines > LIMITS.lines) no.push(`${lines} changed lines beside the tests (at most ${LIMITS.lines})`)
  if (!tests.length) no.push('no test')
  if (tests.length === files.length) no.push('only tests')
  return { no, tests }
}

/**
 * The verdict: { no: reasons for a person, wait: reasons to look again later, tests }.
 * Merge only when both are empty.
 */
export function judge({ pr, files, runs, statuses, reviews, openThreads, mainRuns, mainSha, recent, now = Date.now() }) {
  const { no, tests } = judgeFiles(files)
  const wait = []
  const repo = pr.base?.repo?.full_name
  if (pr.state !== 'open' || pr.draft) wait.push('a draft, or not open')
  if (pr.base?.ref !== 'main') no.push('not into main')
  if (!repo || pr.head?.repo?.full_name !== repo || !String(pr.head?.ref).startsWith('claude/')) no.push('not a claude/ branch of this repository')
  if (pr.user?.login !== OWNER) no.push('not opened by the owner\'s account')
  if (!(pr.labels || []).some((l) => l.name === LABEL)) no.push(`no label ${LABEL}`)
  if ((pr.labels || []).some((l) => l.name === HELD)) no.push(`label ${HELD}: tried before and left for a person`)
  if (pr.changed_files !== files.length) no.push('not every changed file could be read')
  if (pr.mergeable === false) no.push('conflicts with main')
  else if (pr.mergeable !== true) wait.push('GitHub has not worked out yet whether it merges')
  for (const n of REQUIRED) {
    const s = checkState(runs, n, pr.head?.sha)
    if (s === 'failed') no.push(`check ${n} is not green`)
    else if (s !== 'green') wait.push(`check ${n} is ${s}`)
  }
  for (const r of runs) {
    if (REQUIRED.includes(r.name)) continue
    if (r.name === IGNORED && r.app?.id === ACTIONS_APP) continue
    if (r.status !== 'completed') wait.push(`check ${r.name} is running`)
    else if (!['success', 'skipped', 'neutral'].includes(r.conclusion)) no.push(`check ${r.name} is not green`)
  }
  for (const s of statuses) {
    if (s.state === 'pending') wait.push(`status ${s.context} is pending`)
    else if (s.state !== 'success') no.push(`status ${s.context} is not green`)
  }
  // the last word of each reviewer
  const last = new Map()
  for (const r of reviews) if (r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED' || r.state === 'DISMISSED') last.set(r.user?.login, r.state)
  if ([...last.values()].includes('CHANGES_REQUESTED')) no.push('a reviewer asks for changes')
  if (openThreads !== 0) no.push('an open review comment')
  for (const n of REQUIRED) {
    const s = checkState(mainRuns, n, mainSha)
    if (s !== 'green') wait.push(`main itself: check ${n} is ${s}`)
  }
  const mine = recent.filter((p) => p.merged_at && (p.labels || []).some((l) => l.name === LABEL))
  const within = (p, ms) => now - Date.parse(p.merged_at) < ms
  if (mine.filter((p) => within(p, 86400e3)).length >= LIMITS.perDay) wait.push(`${LIMITS.perDay} automatic merges in 24 hours`)
  if (mine.some((p) => within(p, LIMITS.undoneDays * 86400e3) && p.labels.some((l) => l.name === UNDONE))) wait.push(`stopped: an automatic fix was undone; remove its label ${UNDONE} to go on`)
  return { no, wait, tests }
}

/**
 * ok | bad | unknown | pending, of a commit on main: its tests and the web
 * builds main had before. A failed web build is `unknown`, not `bad`: that site
 * goes on with its old version (27.12.2026: one of eight builds failed at
 * Cloudflare, the same commit builds elsewhere), so a person looks, and it is
 * undone only when the live pages do not work.
 */
export function judgeMain({ sha, runs, pagesBefore }) {
  const tests = REQUIRED.map((n) => checkState(runs, n, sha))
  const pages = pagesBefore.map((n) => runs.find((r) => r.name === n && r.app?.slug === PAGES_APP && r.head_sha === sha))
  if (tests.includes('failed')) return 'bad'
  if (!pagesBefore.length) return 'unknown'
  if (!tests.every((s) => s === 'green') || !pages.every((r) => r?.status === 'completed')) return 'pending'
  return pages.every((r) => r.conclusion === 'success') ? 'ok' : 'unknown'
}
export const pagesOf = (runs) => [...new Set(runs.filter((r) => r.app?.slug === PAGES_APP).map((r) => r.name))]

// ------------------------------------------------------------------ GitHub

const env = process.env
const REPO = env.GITHUB_REPOSITORY || 'Lucanepa/openvolley'
const SHA_RE = /^[0-9a-f]{40}$/
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const out = (k, v) => { console.log(`${k}=${v}`); if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${k}=${v}\n`) }
const need = (k, re) => { const v = String(env[k] || ''); if (!re.test(v)) throw new Error(`${k} is missing or odd`); return v }

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`https://api.github.com/${path}`, {
    method,
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(env.GH_TOKEN ? { Authorization: `Bearer ${env.GH_TOKEN}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30000)
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${text.slice(0, 200)}`)
  return text ? JSON.parse(text) : null
}
const repo = (path, opts) => api(`repos/${REPO}/${path}`, opts)
/** Every page of a list; a list that does not end throws, it is never judged in part. */
async function all(path, key) {
  const list = []
  for (let page = 1; page <= 10; page++) {
    const r = await repo(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`)
    const part = key ? r[key] : r
    list.push(...part)
    if (part.length < 100) return list
  }
  throw new Error(`too many pages: ${path}`)
}
const runsOf = (sha) => all(`commits/${sha}/check-runs?filter=latest`, 'check_runs')
const mainSha = async () => (await repo('git/ref/heads/main')).object.sha

async function openThreads(number) {
  const [owner, name] = REPO.split('/')
  const r = await api('graphql', { method: 'POST', body: { query: 'query($o:String!,$n:String!,$p:Int!){repository(owner:$o,name:$n){pullRequest(number:$p){reviewThreads(first:100){totalCount nodes{isResolved}}}}}', variables: { o: owner, n: name, p: number } } })
  const t = r?.data?.repository?.pullRequest?.reviewThreads
  if (!t || t.totalCount > 100) throw new Error('cannot read the review comments')
  return t.nodes.filter((x) => !x.isResolved).length
}

async function verdict(number) {
  const pr = await repo(`pulls/${number}`)
  const main = await mainSha()
  const [files, runs, status, reviews, threads, mainRuns, recent] = await Promise.all([
    all(`pulls/${number}/files`), runsOf(pr.head.sha), repo(`commits/${pr.head.sha}/status`), all(`pulls/${number}/reviews`),
    openThreads(number), runsOf(main), repo('pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100')
  ])
  return { pr, ...judge({ pr, files, runs, statuses: status.statuses, reviews, openThreads: threads, mainRuns, mainSha: main, recent }) }
}
const say = (v) => {
  console.log(`#${v.pr.number} at ${v.pr.head.sha.slice(0, 12)}: ${v.no.length ? 'for a person' : v.wait.length ? 'not yet' : 'may go live'}`)
  for (const r of v.no) console.log(`  no: ${r}`)
  for (const r of v.wait) console.log(`  wait: ${r}`)
}
const startTests = async (ref) => { for (const w of WORKFLOWS) await repo(`actions/workflows/${w}/dispatches`, { method: 'POST', body: { ref } }) }

const commands = {
  async explain(number) { say(await verdict(Number(number))) },

  async pick() {
    const open = (await all('pulls?state=open&base=main&sort=created&direction=asc')).filter((p) => p.labels.some((l) => l.name === LABEL))
    for (const p of open) {
      const v = await verdict(p.number)
      say(v)
      if (v.no.length || v.wait.length) continue
      out('number', p.number)
      out('sha', v.pr.head.sha)
      out('tests', JSON.stringify(v.tests))
      return
    }
    console.log('nothing to merge')
  },

  async merge() {
    const number = Number(need('PR_NUMBER', /^\d+$/))
    const sha = need('HEAD_SHA', SHA_RE)
    const v = await verdict(number)
    say(v)
    if (v.pr.head.sha !== sha || v.no.length || v.wait.length) throw new Error('no longer what was tested: not merged')
    const before = await mainSha()
    out('pages', JSON.stringify(pagesOf(await runsOf(before))))
    // `sha`: GitHub refuses when the branch moved meanwhile
    const m = await repo(`pulls/${number}/merge`, { method: 'PUT', body: { sha, merge_method: 'merge' } })
    out('merge_sha', m.sha)
    // a merge by a workflow's token starts no workflow of its own
    await startTests('main')
  },

  async watch() {
    const sha = need('MERGE_SHA', SHA_RE)
    const pagesBefore = JSON.parse(env.PAGES || '[]')
    const end = Date.now() + 45 * 60e3
    let r = 'pending'
    while (r === 'pending' && Date.now() < end) {
      await sleep(30e3)
      try { r = judgeMain({ sha, runs: await runsOf(sha), pagesBefore }) } catch (err) { console.log(String(err.message)) }
    }
    // not finished in time (or main moved on before its tests began): a person looks
    out('result', r === 'pending' ? 'unknown' : r)
  },

  async 'finish-undo'() {
    const sha = need('UNDO_SHA', SHA_RE)
    const branch = need('UNDO_BRANCH', /^autofix-undo\/[0-9a-f]{12}$/)
    await startTests(branch)
    const end = Date.now() + 45 * 60e3
    for (;;) {
      await sleep(30e3)
      let s = ['pending']
      try { const runs = await runsOf(sha); s = REQUIRED.map((n) => checkState(runs, n, sha)) } catch (err) { console.log(String(err.message)) }
      if (s.every((x) => x === 'green')) break
      if (s.includes('failed')) throw new Error('the tests of the undo are not green')
      if (Date.now() > end) throw new Error('the tests of the undo did not finish')
    }
    // forward only: refused when main moved on meanwhile
    await repo('git/refs/heads/main', { method: 'PATCH', body: { sha, force: false } })
    console.log(`main is ${sha}`)
  },

  async tell() {
    const number = Number(need('PR_NUMBER', /^\d+$/))
    if (env.LABEL) await repo(`issues/${number}/labels`, { method: 'POST', body: { labels: [env.LABEL] } })
    await repo(`issues/${number}/comments`, { method: 'POST', body: { body: `@${OWNER} ${need('MESSAGE', /./)}` } })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, ...args] = process.argv.slice(2)
  if (!Object.hasOwn(commands, cmd)) { console.error('usage: autofix-gate.mjs explain|pick|merge|watch|finish-undo|tell'); process.exit(2) }
  commands[cmd](...args).catch((err) => { console.error(`::error::${err.message}`); process.exit(1) })
}
