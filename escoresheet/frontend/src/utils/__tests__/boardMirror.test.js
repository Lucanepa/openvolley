// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:net'
import WebSocket from 'ws'
import { createLanRelay } from '../../../lanRelayCore.js'
import displayCore from '../../../electron/displayCodeCore.cjs'
import { BOARD_OMIT, boardRelayUrl, createBoardMirror } from '../boardMirror'
import { createScorerRelay } from '../relayPublisher'

const live = (seq, extra = {}) => ({ points_a: seq, points_b: 0, _seq: seq, _session: 's', ...extra })

function setup({ gateway = '172.24.1.1', enabled = true } = {}) {
  const sent = []
  let user = null
  let open = true
  const urls = []
  const detach = vi.fn()
  const relay = {
    isOpen: () => open && !!user,
    send: (m) => { if (!open || !user) return false; sent.push(m); return true },
    attach: (url, u) => { urls.push(url); user = u; return detach }
  }
  const timers = []
  const state = { gateway }
  const mirror = createBoardMirror({ isEnabled: () => enabled, findGateway: async () => state.gateway, relay, setTimer: (fn) => timers.push(fn) })
  return { mirror, sent, urls, detach, timers, state, connect: () => user.onOpen(), setOpen: (v) => { open = v } }
}
const settle = () => new Promise((r) => setTimeout(r, 0))

describe('boardMirror', () => {
  it('omits the columns a board never gets', () => {
    expect([...BOARD_OMIT].sort()).toEqual([...displayCore.LIVE_STATE_PRIVATE_COLUMNS].sort())
  })

  it('only takes an address on the local network', () => {
    expect(boardRelayUrl('172.24.1.1')).toBe('ws://172.24.1.1:8080')
    expect(boardRelayUrl('8.8.8.8')).toBeNull()
    expect(boardRelayUrl(null)).toBeNull()
  })

  it('does nothing outside the Android app or without a match key', async () => {
    const off = setup({ enabled: false })
    off.mirror.publish({ key: 'k', liveState: live(1) })
    const noKey = setup()
    noKey.mirror.publish({ key: null, liveState: live(1) })
    await settle()
    expect(off.urls).toEqual([])
    expect(noKey.urls).toEqual([])
  })

  it('stays away from the board the scorer publishes to already', async () => {
    const t = setup()
    t.mirror.publish({ key: 'k', liveState: live(1), relayUrl: 'ws://172.24.1.1:8080' })
    await settle()
    expect(t.urls).toEqual([])
  })

  it('a failing lookup is tried again, and a board switched on later gets the last score', async () => {
    const t = setup({ gateway: null })
    t.mirror.publish({ key: 'k', liveState: live(1) })
    await settle()
    t.mirror.publish({ key: 'k', liveState: live(2) })
    expect(t.urls).toEqual([])
    t.state.gateway = '172.24.1.1'
    await t.timers.shift()()
    t.connect()
    expect(t.sent.at(-1).liveState.points_a).toBe(2)
  })

  it('never sends an older state after a newer one, and clears the previous match', async () => {
    const t = setup()
    t.mirror.publish({ key: 'a', liveState: live(2) })
    await settle()
    t.connect()
    t.sent.length = 0
    t.mirror.publish({ key: 'a', liveState: live(1) })
    expect(t.sent).toEqual([])
    t.mirror.publish({ key: 'b', liveState: live(3) })
    expect(t.sent.map((m) => [m.type, m.matchId])).toEqual([['delete-match', 'a'], ['sync-match-data', 'b'], ['live-state-update', 'b']])
  })
})

describe('boardMirror against the real LAN relay', () => {
  let relay, port, scorer, stop
  beforeEach(async () => {
    port = await new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)) }) })
  })
  afterEach(async () => { stop?.(); await relay?.close?.() })

  it('lists the match as live and hands a board the score, without private columns', async () => {
    const { WebSocketServer } = await import('ws')
    relay = createLanRelay({})
    const wss = new WebSocketServer({ port, host: '127.0.0.1' })
    wss.on('connection', (ws) => {
      relay.addClient(ws, { ip: '172.24.1.50' })
      ws.on('message', (m) => relay.handleMessage(ws, m))
      ws.on('close', () => relay.removeClient(ws))
    })
    const inner = createScorerRelay({ publish: null, createSocket: () => new WebSocket(`ws://127.0.0.1:${port}`), events: null, doc: null })
    let detach
    scorer = createBoardMirror({
      isEnabled: () => true,
      findGateway: async () => '172.24.1.1',
      relay: { ...inner, isOpen: inner.isOpen, send: inner.send, attach: (u, x) => (detach = inner.attach(u, x)) },
      setTimer: () => 0
    })
    stop = () => { detach?.(); for (const c of wss.clients) c.terminate(); wss.close() }
    scorer.publish({ key: 'seed-1', status: 'live', liveState: live(5, { lineup_a: { I: 9 } }) })

    await vi.waitFor(() => expect(relay.listMatches().body.matches.map((m) => [m.id, m.status])).toEqual([['seed-1', 'live']]))
    const board = new WebSocket(`ws://127.0.0.1:${port}`)
    const got = []
    board.on('message', (d) => got.push(JSON.parse(d)))
    await new Promise((r) => board.on('open', r))
    board.send(JSON.stringify({ type: 'subscribe-match', matchId: 'seed-1' }))
    await vi.waitFor(() => expect(got.find((m) => m.type === 'match-full-data')?.data?.liveState?.points_a).toBe(5))
    scorer.publish({ key: 'seed-1', status: 'live', liveState: live(6) })
    await vi.waitFor(() => expect(got.some((m) => m.type === 'live-state-update' && m.liveState.points_a === 6)).toBe(true))
    expect(JSON.stringify(got)).not.toContain('lineup_a')

    scorer.publish({ key: 'seed-1', status: 'ended', liveState: live(7) })
    await vi.waitFor(() => expect(relay.listMatches().body.matches).toEqual([]))
  })
})
