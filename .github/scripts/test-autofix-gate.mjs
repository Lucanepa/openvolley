#!/usr/bin/env node
// Tests of autofix-gate.mjs (the rules, and pick/merge/undo against a stubbed
// GitHub) and autofix-proof.sh (a scratch repository, a stubbed vitest).
// Offline. node --test .github/scripts/test-autofix-gate.mjs
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkState, judge, judgeFiles, judgeMain, pagesOf, HELD, LABEL, UNDONE } from './autofix-gate.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = 'escoresheet/frontend/src/'
const HEAD = 'a'.repeat(40)
const MAIN = 'b'.repeat(40)
const file = (name, added = ['const a = 1'], over = {}) => ({ filename: name.startsWith('/') ? name.slice(1) : SRC + name, status: 'modified', additions: added.length, deletions: 0, patch: ['@@ -1 +1 @@', ...added.map((l) => `+${l}`)].join('\n'), ...over })
const FIX = file('hooks/useThing.js')
const TEST = file('hooks/__tests__/useThing.test.jsx', ["import { it } from 'vitest'", "it('works', () => {})"], { status: 'added' })
const run = (name, conclusion = 'success', sha = HEAD, app = { id: 15368, slug: 'github-actions' }) => ({ name, head_sha: sha, app, status: conclusion ? 'completed' : 'in_progress', conclusion })
const green = (sha) => ['scan', 'test', 'backend'].map((n) => run(n, 'success', sha))
const page = (name, conclusion = 'success', sha = MAIN) => run(name, conclusion, sha, { id: 1, slug: 'cloudflare-workers-and-pages' })
const NOW = Date.parse('2027-01-10T12:00:00Z')
const good = (pr = {}, over = {}) => ({
  pr: {
    number: 7, state: 'open', draft: false, mergeable: true, changed_files: 2, user: { login: 'Lucanepa' }, labels: [{ name: LABEL }],
    base: { ref: 'main', repo: { full_name: 'Lucanepa/openvolley' } }, head: { ref: 'claude/fix', sha: HEAD, repo: { full_name: 'Lucanepa/openvolley' } }, ...pr
  },
  files: [FIX, TEST], runs: green(HEAD), statuses: [], reviews: [], openThreads: 0, mainRuns: green(MAIN), mainSha: MAIN, recent: [], now: NOW, ...over
})
const verdict = (pr, over) => { const v = judge(good(pr, over)); return v.no.length ? 'no' : v.wait.length ? 'wait' : 'go' }

describe('the files', () => {
  const no = (...files) => judgeFiles(files).no.join('; ')
  it('a small fix with its test may go', () => {
    assert.deepEqual(judgeFiles([FIX, TEST]), { no: [], tests: [TEST.filename] })
  })
  it('not without a test, only tests, nothing, or too much', () => {
    assert.match(no(FIX), /no test/)
    assert.match(no(TEST), /only tests/)
    assert.match(no(), /0 files/)
    assert.match(no(...Array.from({ length: 8 }, (_, i) => file(`hooks/a${i}.js`)), TEST), /9 files/)
    assert.match(no(file('hooks/a.js', Array(81).fill('x')), TEST), /81 changed lines/)
  })
  it('nothing outside the web app\'s source, and no trick path', () => {
    for (const f of ['/escoresheet/backend/server.js', '/.github/workflows/x.yml', '/escoresheet/frontend/package.json', '/escoresheet/frontend/vite.config.js', '../../backend/a.js', 'hooks/../../x.js', 'hooks/.hidden.js', 'hooks/a b.js', 'hooks/\u202ea.js']) assert.match(no(file(f), TEST), /outside/, f)
    assert.match(no(file('styles.css'), TEST), /not a \.js/)
    for (const status of ['removed', 'renamed']) assert.match(no(file('hooks/a.js', ['x'], { status }), TEST), new RegExp(status))
    assert.match(no(file('hooks/a.js', ['x'], { patch: undefined }), TEST), /no readable diff/)
  })
  it('what keeps matches, people and accounts safe is a person\'s merge', () => {
    for (const f of ['App.jsx', 'db/db.js', 'domain/x.js', 'hooks/useSyncQueue.js', 'components/Scoreboard.jsx', 'components/SignaturePad.jsx', 'auth/x.js', 'components/manage/X.jsx', 'utils/pinHash.js', 'utils/backupManager.js', 'contexts/AuthContext.jsx', 'components/ErrorBoundary.jsx', 'utils/errorReport/boot.js']) assert.match(no(file(f), TEST), /a part a person merges/, f)
  })
  it('no added network call, dynamic code, HTML, storage, address, encoded or hidden text, package', () => {
    for (const l of ['fetch(x)', 'new WebSocket(u)', 'navigator.sendBeacon(u)', 'eval(x)', 'new Function("x")', "await import('./x')", '<div dangerouslySetInnerHTML={x} />', 'el.innerHTML = x', 'localStorage.setItem(a, b)', 'document.cookie', "a = 'https://x.example'", 'atob(x)', "'\\x41'", '// eslint-disable-next-line', 'const a\u200b = 1', "import x from 'left-pad'", "require('fs')"]) assert.notEqual(no(file('hooks/a.js', [l]), TEST), '', l)
    assert.equal(no(file('hooks/a.js', ["import { useState } from 'react'", "import a from './a'"]), TEST), '')
  })
  it('a test may only be added to', () => {
    assert.match(no(FIX, { ...TEST, status: 'modified', deletions: 1 }), /removes lines of a test/)
    for (const l of ["it.skip('x')", "describe.only('x')", "xit('x')", "it.todo('x')"]) assert.match(no(FIX, file('hooks/__tests__/a.test.js', [l])), /skips/, l)
    assert.match(no(FIX, TEST, file('hooks/__tests__/helper.js')), /a test helper/)
  })
})

describe('the pull request', () => {
  it('goes when everything holds', () => assert.equal(verdict(), 'go'))
  it('goes with a red or running cargo check, and only that one', () => {
    for (const c of ['failure', null]) assert.equal(verdict({}, { runs: [...green(HEAD), run('cargo', c)] }), 'go')
    for (const r of [run('cargo', 'failure', HEAD, { id: 999 }), run('cargo-x', 'failure'), run('npm (escoresheet/frontend)', 'failure')]) assert.equal(verdict({}, { runs: [...green(HEAD), run('cargo', 'failure'), r] }), 'no')
    const rust = file('/escoresheet/frontend/src-tauri/Cargo.lock')
    assert.equal(verdict({ changed_files: 3 }, { files: [FIX, TEST, rust], runs: [...green(HEAD), run('cargo', 'failure')] }), 'no')
  })
  it('is left to a person', () => {
    for (const [pr, over] of [
      [{ labels: [] }], [{ labels: [{ name: LABEL }, { name: HELD }] }], [{ user: { login: 'someone' } }], [{ mergeable: false }], [{ changed_files: 3 }],
      [{ base: { ref: 'other', repo: { full_name: 'Lucanepa/openvolley' } } }],
      [{ head: { ref: 'claude/fix', sha: HEAD, repo: { full_name: 'stranger/openvolley' } } }], [{ head: { ref: 'claude/fix', sha: HEAD, repo: null } }],
      [{ head: { ref: 'feature', sha: HEAD, repo: { full_name: 'Lucanepa/openvolley' } } }],
      [{}, { runs: [...green(HEAD).slice(1), run('scan', 'failure')] }], [{}, { runs: [...green(HEAD), run('npm', 'failure')] }],
      [{}, { statuses: [{ context: 'x', state: 'failure' }] }], [{}, { openThreads: 1 }],
      [{}, { reviews: [{ user: { login: 'r' }, state: 'APPROVED' }, { user: { login: 'r' }, state: 'CHANGES_REQUESTED' }] }]
    ]) assert.equal(verdict(pr, over), 'no', JSON.stringify([pr, over]).slice(0, 160))
  })
  it('waits', () => {
    const merged = (h, labels = [LABEL]) => ({ merged_at: new Date(NOW - h * 3600e3).toISOString(), labels: labels.map((name) => ({ name })) })
    for (const [pr, over] of [
      [{ draft: true }], [{ state: 'closed' }], [{ mergeable: null }], [{}, { runs: green(HEAD).slice(1) }], [{}, { runs: green('c'.repeat(40)) }],
      [{}, { runs: [...green(HEAD).slice(1), run('scan', 'success', HEAD, { id: 999 })] }], [{}, { runs: [...green(HEAD), run('npm', null)] }],
      [{}, { mainRuns: [] }], [{}, { mainRuns: [...green(MAIN), run('test', 'failure', MAIN)] }],
      [{}, { recent: [merged(1), merged(20)] }], [{}, { recent: [merged(24 * 29, [LABEL, UNDONE])] }]
    ]) assert.equal(verdict(pr, over), 'wait', JSON.stringify([pr, over]).slice(0, 160))
    assert.equal(verdict({}, { recent: [merged(1), merged(30), merged(2, [])] }), 'go')
    assert.equal(verdict({}, { recent: [merged(24 * 31, [LABEL, UNDONE])] }), 'go')
  })
  it('a check counts only from GitHub Actions and for this commit', () => {
    assert.equal(checkState([run('scan', 'success', HEAD, { id: 2 })], 'scan', HEAD), 'missing')
    assert.equal(checkState([run('scan'), run('scan', 'cancelled')], 'scan', HEAD), 'failed')
    assert.equal(checkState([run('scan'), run('scan', null)], 'scan', HEAD), 'pending')
  })
})

describe('main after a merge', () => {
  const judged = (runs, pagesBefore = ['P1', 'P2']) => judgeMain({ sha: MAIN, runs, pagesBefore })
  it('ok only with the tests and every web build main had', () => {
    assert.equal(judged([...green(MAIN), page('P1'), page('P2')]), 'ok')
    assert.equal(judged([...green(MAIN), page('P1')]), 'pending')
    assert.equal(judged([...green(MAIN), page('P1'), page('P2', null)]), 'pending')
    assert.equal(judged([...green(MAIN).slice(1), page('P1'), page('P2')]), 'pending')
    assert.equal(judged([...green(MAIN), page('P1'), page('P2', 'failure')]), 'unknown')
    assert.equal(judged([...green(MAIN), page('P1', 'failure')]), 'pending')
    assert.equal(judged([run('test', 'failure', MAIN)]), 'bad')
    assert.equal(judged(green(MAIN), []), 'unknown')
    assert.deepEqual(pagesOf([page('P1'), page('P1'), run('test')]), ['P1'])
  })
})

/** Runs a command of the script against a stubbed GitHub; { code, out, sent }. */
function command(cmd, { env = {}, answers = {}, moved = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ov-gate-'))
  try {
    const g = good()
    const base = {
      'GET pulls/7': g.pr, 'GET pulls': [{ ...g.pr, merged_at: null }], 'GET git/ref/heads/main': { object: { sha: MAIN } }, 'GET pulls/7/files': g.files,
      [`GET commits/${HEAD}/check-runs`]: { check_runs: green(HEAD) }, [`GET commits/${MAIN}/check-runs`]: { check_runs: [...green(MAIN), page('P1')] },
      [`GET commits/${HEAD}/status`]: { statuses: [] }, 'GET pulls/7/reviews': [], 'PUT pulls/7/merge': { sha: 'd'.repeat(40) },
      'POST graphql': { data: { repository: { pullRequest: { reviewThreads: { totalCount: 0, nodes: [] } } } } }, ...answers
    }
    writeFileSync(join(dir, 'stub.mjs'), `
      import { appendFileSync } from 'node:fs'
      const answers = ${JSON.stringify(base)}
      globalThis.setTimeout = (fn) => { setImmediate(fn); return 0 }
      globalThis.fetch = async (url, { method, body }) => {
        const u = new URL(url)
        if (u.origin !== 'https://api.github.com') throw new Error('another host: ' + u.origin)
        let path = u.pathname.replace('/repos/Lucanepa/openvolley/', '').replace(/^\\//, '')
        if (path === 'pulls' && u.searchParams.get('state') === 'closed') return new Response('[]')
        const key = method + ' ' + path
        if (method !== 'GET' && path !== 'graphql') appendFileSync(${JSON.stringify(join(dir, 'sent'))}, key + ' ' + (body || '') + '\\n')
        if (key in answers) return new Response(JSON.stringify(answers[key]))
        return method === 'GET' ? new Response('{}', { status: 404 }) : new Response(null, { status: 204 })
      }`)
    writeFileSync(join(dir, 'out'), ''); writeFileSync(join(dir, 'sent'), '')
    const r = spawnSync(process.execPath, ['--import', join(dir, 'stub.mjs'), join(HERE, 'autofix-gate.mjs'), cmd], {
      encoding: 'utf8', timeout: 20000, env: { PATH: process.env.PATH, GITHUB_REPOSITORY: 'Lucanepa/openvolley', GH_TOKEN: 't', GITHUB_OUTPUT: join(dir, 'out'), ...env }
    })
    return { code: r.status, log: r.stdout + r.stderr, out: readFileSync(join(dir, 'out'), 'utf8'), sent: readFileSync(join(dir, 'sent'), 'utf8').trim().split('\n').filter(Boolean) }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
const M = { PR_NUMBER: '7', HEAD_SHA: HEAD }

describe('the steps', () => {
  it('pick names the pull request and changes nothing', () => {
    const r = command('pick')
    assert.equal(r.code, 0, r.log)
    assert.equal(r.out, `number=7\nsha=${HEAD}\ntests=${JSON.stringify([TEST.filename])}\n`)
    assert.deepEqual(r.sent, [])
    assert.equal(command('pick', { answers: { 'GET pulls/7/reviews': [{ user: { login: 'r' }, state: 'CHANGES_REQUESTED' }] } }).out, '')
  })
  it('merge: exactly the tested commit, then main\'s own tests', () => {
    const r = command('merge', { env: M })
    assert.equal(r.code, 0, r.log)
    assert.equal(r.sent[0], `PUT pulls/7/merge {"sha":"${HEAD}","merge_method":"merge"}`)
    assert.deepEqual(r.sent.slice(1), ['leak-scan.yml', 'frontend-tests.yml', 'backend-tests.yml'].map((w) => `POST actions/workflows/${w}/dispatches {"ref":"main"}`))
    assert.equal(r.out, `pages=["P1"]\nmerge_sha=${'d'.repeat(40)}\n`)
  })
  it('merge: not when the branch moved, a rule no longer holds, or GitHub cannot be read', () => {
    for (const o of [{ env: { ...M, HEAD_SHA: 'e'.repeat(40) } }, { env: M, answers: { 'GET pulls/7': good({ draft: true }).pr } }, { env: M, answers: { 'POST graphql': { errors: [] } } }, { env: { PR_NUMBER: '7' } }]) {
      const r = command('merge', o)
      assert.equal(r.code, 1)
      assert.deepEqual(r.sent, [])
    }
  })
  it('watch says what main became', () => {
    const w = (runs) => command('watch', { env: { MERGE_SHA: MAIN, PAGES: '["P1"]' }, answers: { [`GET commits/${MAIN}/check-runs`]: { check_runs: runs } } }).out
    assert.equal(w([...green(MAIN), page('P1')]), 'result=ok\n')
    assert.equal(w([...green(MAIN), page('P1', 'failure')]), 'result=unknown\n')
    assert.equal(w([run('test', 'failure', MAIN)]), 'result=bad\n')
  })
  it('the undo becomes main only with green tests, and never by force', () => {
    const env = { UNDO_SHA: HEAD, UNDO_BRANCH: `autofix-undo/${'d'.repeat(12)}` }
    const r = command('finish-undo', { env })
    assert.equal(r.code, 0, r.log)
    assert.equal(r.sent.at(-1), `PATCH git/refs/heads/main {"sha":"${HEAD}","force":false}`)
    const red = command('finish-undo', { env, answers: { [`GET commits/${HEAD}/check-runs`]: { check_runs: [run('test', 'failure')] } } })
    assert.equal(red.code, 1)
    assert.equal(red.sent.some((s) => s.startsWith('PATCH')), false)
    assert.equal(command('finish-undo', { env: { ...env, UNDO_BRANCH: 'main' } }).code, 1)
  })
  it('tell: the label and the comment', () => {
    const r = command('tell', { env: { PR_NUMBER: '7', MESSAGE: 'hello', LABEL: HELD } })
    assert.deepEqual(r.sent, [`POST issues/7/labels {"labels":["${HELD}"]}`, 'POST issues/7/comments {"body":"@Lucanepa hello"}'])
  })
})

describe('the proof', () => {
  const T = SRC + '__tests__/a.test.js'
  /** the fix changes a.js and adds b.js; vitest is a stub that runs `node <test>` */
  function prove(testBody, list = [T]) {
    const dir = mkdtempSync(join(tmpdir(), 'ov-proof-'))
    const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
    const put = (f, s) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), s) }
    try {
      git('init', '-q', '-b', 'main')
      put(SRC + 'a.js', 'module.exports = 1\n'); git('add', '-A'); git('commit', '-qm', 'base')
      git('checkout', '-qb', 'fix')
      put(SRC + 'a.js', 'module.exports = 2\n'); put(SRC + 'b.js', 'module.exports = 3\n'); put(T, testBody); git('add', '-A'); git('commit', '-qm', 'fix')
      put('bin/npx', '#!/bin/sh\nshift 3\nfor f in "$@"; do node "$f" || exit 1; done\n'); chmodSync(join(dir, 'bin/npx'), 0o755)
      const r = spawnSync(join(HERE, 'autofix-proof.sh'), [dir, 'main', JSON.stringify(list)], { encoding: 'utf8', env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}` } })
      return { code: r.status, log: r.stdout + r.stderr, left: git('status', '--porcelain', '--', 'escoresheet') }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
  it('a test that fails without the fix proves it', () => {
    const r = prove("if (require('../a.js') !== 2 || require('../b.js') !== 3) process.exit(1)\n")
    assert.equal(r.code, 0, r.log)
    assert.match(r.log, /proved/)
    assert.equal(r.left, '')
  })
  it('one that always passes, never passes, or is no test file does not', () => {
    assert.match(prove('\n').log, /pass without the fix too/)
    assert.equal(prove('\n').code, 1)
    assert.equal(prove('process.exit(1)\n').code, 1)
    for (const l of [[], ['../x.test.js'], [SRC + 'a.js'], ['--config=x']]) assert.equal(prove('process.exit(1)\n', l).code, 1)
  })
})
