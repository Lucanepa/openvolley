// A player penalty confirmed within the "Point awarded very quickly" window
// after Start rally (Start rally -> Replay rally -> player -> Sanction ->
// Penalty -> Confirm): its point is given at once, never asked.
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest'
import { render, fireEvent, waitFor, cleanup } from '@testing-library/react'
import '../../i18n'
import { AlertProvider } from '../../contexts/AlertContext'
import { ScaleProvider } from '../../contexts/ScaleContext'
import { LoggingProvider } from '../../contexts/LoggingContext'
import { db } from '../../db/db'
import Scoreboard from '../../components/Scoreboard'
import { GHOST_CLICK_MS } from '../../hooks/useConfirmAction'

class OfflineSocket { constructor() { this.readyState = 3 } send() {} close() {} addEventListener() {} removeEventListener() {} }
let rejectionListeners = []
const onRejection = (reason, promise) => { if (reason?.name === 'PrematureCommitError') return; for (const l of rejectionListeners) l(reason, promise) }
let saved
beforeAll(() => {
  rejectionListeners = process.listeners('unhandledRejection')
  process.removeAllListeners('unhandledRejection')
  process.on('unhandledRejection', onRejection)
  saved = { WebSocket: globalThis.WebSocket, fetch: globalThis.fetch, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.WebSocket = OfflineSocket
  globalThis.fetch = vi.fn(() => Promise.reject(new TypeError('offline (test)')))
  globalThis.IS_REACT_ACT_ENVIRONMENT = false
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
})
beforeEach(async () => {
  cleanup()
  localStorage.removeItem('displayMode')
  await Promise.all(db.tables.map(t => t.clear()))
})
afterEach(() => {
  localStorage.setItem('checkAccidentalPointAward', 'false')
  localStorage.removeItem('accidentalPointAwardDuration')
})
afterAll(() => {
  cleanup()
  process.removeListener('unhandledRejection', onRejection)
  for (const l of rejectionListeners) process.on('unhandledRejection', l)
  globalThis.WebSocket = saved.WebSocket
  globalThis.fetch = saved.fetch
  globalThis.IS_REACT_ACT_ENVIRONMENT = saved.act
  vi.restoreAllMocks()
})

const wait = (ms) => new Promise(r => setTimeout(r, ms))
const button = (text, root = document) => [...root.querySelectorAll('button')].find(b => b.textContent.trim() === text && !b.disabled)
const dialog = (re) => [...document.querySelectorAll('[role="dialog"]')].find(d => re.test(d.textContent))
const LINEUP = { I: '1', II: '2', III: '3', IV: '4', V: '5', VI: '6' }
const pointAsk = () => document.body.textContent.includes('Point awarded very quickly')

async function setUpMatch() {
  const home = await db.teams.add({ name: 'Home VC', shortName: 'HOM' })
  const away = await db.teams.add({ name: 'Away VC', shortName: 'AWY' })
  const players = []
  for (const teamId of [home, away]) for (let n = 1; n <= 8; n++) players.push({ teamId, number: n, name: `P${n}`, firstName: 'X' })
  await db.players.bulkAdd(players)
  const matchId = await db.matches.add({ homeTeamId: home, awayTeamId: away, status: 'live', test: true, bestOf: 5, firstServe: 'home', coinTossTeamA: 'home', coinTossTeamB: 'away' })
  const t = new Date(Date.now() - 30 * 60 * 1000).toISOString()
  await db.sets.add({ matchId, index: 1, homePoints: 1, awayPoints: 1, finished: false, startTime: t })
  let seq = 1
  await db.events.add({ matchId, setIndex: 1, type: 'coin_toss', payload: {}, seq: seq++, ts: t })
  for (const team of ['home', 'away']) await db.events.add({ matchId, setIndex: 1, type: 'lineup', payload: { team, lineup: LINEUP, isInitial: true }, seq: seq++, ts: t })
  await db.events.add({ matchId, setIndex: 1, type: 'set_start', payload: {}, seq: seq++, ts: t })
  for (const [i, team] of ['home', 'away'].entries()) {
    const ts = new Date(Date.parse(t) + (i + 1) * 5000).toISOString()
    await db.events.add({ matchId, setIndex: 1, type: 'rally_start', payload: {}, seq: seq++, ts })
    await db.events.add({ matchId, setIndex: 1, type: 'point', payload: { team }, seq: seq++, ts })
  }
  return matchId
}
const mount = (matchId) => render(<ScaleProvider><AlertProvider><LoggingProvider><Scoreboard matchId={matchId} /></LoggingProvider></AlertProvider></ScaleProvider>)
const all = async () => (await db.events.toArray()).sort((a, b) => a.seq - b.seq)

// Start rally, Replay rally (confirmed), then a red card for away #2
async function startReplayPenalty() {
  const player = () => document.querySelector('.court-player[data-team="away"][data-player-number="2"]')
  await waitFor(() => expect(player() && button('Start rally')).toBeTruthy(), { timeout: 15000 })
  await wait(GHOST_CLICK_MS + 150)
  fireEvent.click(button('Start rally'))
  await waitFor(() => expect(button('Replay rally')).toBeTruthy(), { timeout: 5000 })
  await wait(GHOST_CLICK_MS + 150)
  fireEvent.click(button('Replay rally'))
  await waitFor(() => expect(dialog(/Replay rally\?/)).toBeTruthy(), { timeout: 5000 })
  await wait(GHOST_CLICK_MS + 150)
  fireEvent.click([...dialog(/Replay rally\?/).querySelectorAll('button')].find(b => b.textContent.trim() === 'Replay rally'))
  await waitFor(async () => expect((await all()).at(-1).type).toBe('replay'), { timeout: 5000 })
  await waitFor(() => expect(button('Start rally')).toBeTruthy(), { timeout: 5000 })
  fireEvent.click(player())
  await waitFor(() => expect(button('Sanction')).toBeTruthy(), { timeout: 3000 })
  fireEvent.click(button('Sanction'))
  await waitFor(() => expect(button('Penalty')).toBeTruthy(), { timeout: 3000 })
  fireEvent.click(button('Penalty'))
  await waitFor(() => expect(dialog(/Confirm/) && button('Confirm', dialog(/Confirm/))).toBeTruthy(), { timeout: 5000 })
  await wait(GHOST_CLICK_MS)
  fireEvent.click(button('Confirm', dialog(/Confirm/)))
  await waitFor(async () => expect((await all()).some(e => e.type === 'sanction' && e.payload.type === 'penalty')).toBe(true), { timeout: 5000 })
}

describe('penalty point and the "Point awarded very quickly" check', () => {
  it('check on (10 s): the penalty point goes to the other team at once, not asked', async () => {
    localStorage.setItem('checkAccidentalPointAward', 'true')
    localStorage.setItem('accidentalPointAwardDuration', '10')
    mount(await setUpMatch())
    await startReplayPenalty()
    await waitFor(async () => expect((await all()).filter(e => e.type === 'point')).toHaveLength(3), { timeout: 5000 })
    const last = (await all()).filter(e => e.type === 'point').at(-1)
    expect(last.payload.team).toBe('home')
    expect(last.payload.penaltySeq).not.toBeNull()
    expect(pointAsk()).toBe(false)
    const set = (await db.sets.toArray())[0]
    expect([set.homePoints, set.awayPoints]).toEqual([2, 1])
  }, 90000)
})
