/**
 * The reference clients of the scoreboard feed (tools/scoreboard-client,
 * docs/scoreboard-feed.md) against the --local relay: the Node client over
 * the WebSocket and over HTTP, the Python one over HTTP. Each prints the
 * score line of the match the code names; a wrong code exits 3.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { bootServer, openSocket } from './helpers/e2eServer.js'

const TOOLS = fileURLToPath(new URL('../../tools/scoreboard-client/', import.meta.url))
const hasPython = spawnSync('python3', ['--version']).status === 0

function run(cmd, args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: TOOLS, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out, err }) })
  })
}

describe('scoreboard feed reference clients', () => {
  let srv
  let scorer
  const room = `client-${Date.now().toString(36)}`
  const LINE = 'VBC Musterdorf • 1 | 12 : 9 | 0 Volley Beispiel · set 2 · sets 25:21 · time-outs 1/0 · subs 2/1'
  before(async () => {
    srv = await bootServer({}, ['--local'])
    scorer = await openSocket(srv.wsUrl)
    scorer.send({
      type: 'sync-match-data',
      matchId: 1,
      match: { id: 1, seed_key: room, status: 'live', gameNumber: 7604, gamePin: '615243' },
      homeTeam: { id: 1, name: 'VBC Musterdorf' },
      awayTeam: { id: 2, name: 'Volley Beispiel' },
      homePlayers: [],
      awayPlayers: [],
      sets: [],
      events: [],
      _timestamp: Date.now()
    })
    await scorer.waitFor((m) => m.type === 'display-presence', 5000, 'display-presence')
    scorer.send({ type: 'display-code-set', matchId: room, code: 'QRST4567', issuedAt: Date.now() })
    await scorer.waitFor((m) => m.type === 'display-code-state' && m.active, 5000, 'display-code-state')
    scorer.send({
      type: 'live-state-update',
      matchId: room,
      liveState: {
        team_a_name: 'VBC Musterdorf', team_b_name: 'Volley Beispiel', current_set: 2, points_a: 12, points_b: 9, sets_won_a: 1, sets_won_b: 0,
        serving_team: 'left', side_a: 'left', timeouts_a: 1, timeouts_b: 0, subs_count_a: 2, subs_count_b: 1, match_status: 'live',
        set_results: [{ set: 1, home: 25, away: 21, a: 25, b: 21 }], lineup_a: [{ number: 7 }]
      }
    })
    await new Promise((r) => setTimeout(r, 200))
  })
  after(async () => {
    try { scorer?.ws.terminate() } catch { /* gone */ }
    await srv?.stop()
  })

  it('Node, WebSocket', async () => {
    const r = await run(process.execPath, ['scoreboard-client.mjs', '--code', 'qrst-4567', '--server', srv.base, '--ws', srv.wsUrl, '--once'])
    assert.equal(r.code, 0, r.err)
    assert.equal(r.out.trim(), LINE)
  })

  it('Node, HTTP polling', async () => {
    const r = await run(process.execPath, ['scoreboard-client.mjs', '--code', 'QRST4567', '--server', srv.base, '--poll', '--once'])
    assert.equal(r.code, 0, r.err)
    assert.equal(r.out.trim(), LINE)
  })

  it('Node: a wrong code exits 3, no code 2', async () => {
    assert.equal((await run(process.execPath, ['scoreboard-client.mjs', '--code', 'ZZZZZZZZ', '--server', srv.base, '--ws', srv.wsUrl])).code, 3)
    assert.equal((await run(process.execPath, ['scoreboard-client.mjs', '--code', 'ZZZZZZZZ', '--server', srv.base, '--poll'])).code, 3)
    assert.equal((await run(process.execPath, ['scoreboard-client.mjs'])).code, 2)
  })

  it('Python, HTTP polling', { skip: !hasPython && 'no python3' }, async () => {
    const r = await run('python3', ['-I', 'scoreboard_client.py', '--code', 'QRST-4567', '--server', srv.base, '--once'])
    assert.equal(r.code, 0, r.err)
    assert.equal(r.out.trim(), LINE)
    assert.equal((await run('python3', ['-I', 'scoreboard_client.py', '--code', 'ZZZZZZZZ', '--server', srv.base])).code, 3)
  })
})

// audit 20.12: both clients printed "set 5" for a best-of-3 decider
describe('scoreboard reference clients: the set people see', () => {
  const decider = { current_set: 5, best_of: 3, match_status: 'live', points_a: 3, points_b: 1 }
  it('Node: set 3 in best of 3, set 5 in best of 5', async () => {
    const { scoreLine } = await import(new URL('../../tools/scoreboard-client/scoreboard-client.mjs', import.meta.url))
    assert.match(scoreLine(decider), / · set 3 · /)
    assert.match(scoreLine({ ...decider, best_of: 5 }), / · set 5 · /)
  })
  it('Python: the same', { skip: !hasPython && 'no python3' }, () => {
    const py = 'import sys; sys.path.insert(0, "."); from scoreboard_client import score_line; ' +
      'print(score_line({"current_set": 5, "best_of": 3, "match_status": "live"})); print(score_line({"current_set": 5, "best_of": 5, "match_status": "live"}))'
    const r = spawnSync('python3', ['-I', '-c', py], { cwd: TOOLS, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    const [three, five] = r.stdout.trim().split('\n')
    assert.match(three, / · set 3 · /)
    assert.match(five, / · set 5 · /)
  })
})

describe('Node reference client: asks again after a refusal (audit 20.12)', () => {
  it('rate-limited: the same subscribe after retryAfter, then the score', async () => {
    const { WebSocketServer } = await import('ws')
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise((r) => wss.once('listening', r))
    let asked = 0
    wss.on('connection', (ws) => ws.on('message', (raw) => {
      const m = JSON.parse(String(raw))
      if (m.type !== 'subscribe-match') return
      asked++
      if (asked === 1) return ws.send(JSON.stringify({ type: 'display-code', ok: false, reason: 'rate-limited', retryAfter: 1 }))
      ws.send(JSON.stringify({ type: 'display-code', ok: true, matchId: 'r1' }))
      ws.send(JSON.stringify({ type: 'live-state-update', matchId: 'r1', liveState: { current_set: 1, points_a: 2, points_b: 0, match_status: 'live' } }))
    }))
    try {
      const url = `ws://127.0.0.1:${wss.address().port}`
      const r = await run(process.execPath, ['scoreboard-client.mjs', '--code', 'QRST4567', '--server', 'http://127.0.0.1:9', '--ws', url, '--once'])
      assert.equal(r.code, 0, r.err)
      assert.equal(asked, 2)
      assert.match(r.out, /2 : 0/)
    } finally {
      wss.close()
    }
  })
})
