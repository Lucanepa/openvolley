// A penalty on the match point closes the match (FIVB 16.2.3, 21.3.1: a
// penalty gives the opponent a point and the serve; Swiss exam Q227: a red
// card gives the opponent a point). Set 4 at 24:17 for home, who lead 2:1
// in sets: a red card (or a delay penalty) for away gives home 25:17, the
// set and the match, as the point button would.
//
// On the real scoring screen over the app's real Dexie database (fake
// IndexedDB), driven with clicks.
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { render, fireEvent, waitFor, cleanup } from '@testing-library/react'
import '../../i18n'
import { AlertProvider } from '../../contexts/AlertContext'
import { ScaleProvider } from '../../contexts/ScaleContext'
import { LoggingProvider } from '../../contexts/LoggingContext'
import { db } from '../../db/db'
import Scoreboard from '../Scoreboard'
import { GHOST_CLICK_MS } from '../../hooks/useConfirmAction'

class OfflineSocket {
  constructor() { this.readyState = 3 }
  send() {}
  close() {}
  addEventListener() {}
  removeEventListener() {}
}

let rejectionListeners = []
const onRejection = (reason, promise) => {
  if (reason?.name === 'PrematureCommitError') return
  for (const listener of rejectionListeners) listener(reason, promise)
}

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
afterAll(() => {
  cleanup()
  process.removeListener('unhandledRejection', onRejection)
  for (const listener of rejectionListeners) process.on('unhandledRejection', listener)
  globalThis.WebSocket = saved.WebSocket
  globalThis.fetch = saved.fetch
  globalThis.IS_REACT_ACT_ENVIRONMENT = saved.act
  vi.restoreAllMocks()
})

const wait = (ms) => new Promise(r => setTimeout(r, ms))
const button = (text, root = document) => [...root.querySelectorAll('button')].find(b => (text instanceof RegExp ? text.test(b.textContent.trim()) : b.textContent.trim() === text) && !b.disabled)
const dialog = (re) => [...document.querySelectorAll('[role="dialog"]')].find(d => re.test(d.textContent))
const LINEUP = { I: '1', II: '2', III: '3', IV: '4', V: '5', VI: '6' }

// Home (team A) won sets 1 and 3, away set 2; set 4 at 24:17, home serving
async function setUpMatch({ matchFields = {} } = {}) {
  const home = await db.teams.add({ name: 'Home VC', shortName: 'HOM' })
  const away = await db.teams.add({ name: 'Away VC', shortName: 'AWY' })
  const players = []
  for (const teamId of [home, away]) for (let n = 1; n <= 8; n++) players.push({ teamId, number: n, name: `P${n}`, firstName: 'X' })
  await db.players.bulkAdd(players)
  const matchId = await db.matches.add({
    homeTeamId: home, awayTeamId: away, status: 'live', test: true, bestOf: 5,
    firstServe: 'home', coinTossTeamA: 'home', coinTossTeamB: 'away', ...matchFields
  })
  const t = new Date(Date.now() - 90 * 60 * 1000).toISOString()
  for (const [i, w] of ['home', 'away', 'home'].entries()) {
    await db.sets.add({ matchId, index: i + 1, homePoints: w === 'home' ? 25 : 20, awayPoints: w === 'home' ? 20 : 25, finished: true, startTime: t, endTime: t })
  }
  const setId = await db.sets.add({ matchId, index: 4, homePoints: 0, awayPoints: 0, finished: false, startTime: t })
  let seq = 1
  await db.events.add({ matchId, setIndex: 1, type: 'coin_toss', payload: {}, seq: seq++, ts: t })
  for (const team of ['home', 'away']) {
    await db.events.add({ matchId, setIndex: 4, type: 'lineup', payload: { team, lineup: LINEUP, isInitial: true }, seq: seq++, ts: t })
  }
  await db.events.add({ matchId, setIndex: 4, type: 'set_start', payload: {}, seq: seq++, ts: t })
  if (matchFields.sanctions?.delayWarningAway) {
    await db.events.add({ matchId, setIndex: 4, type: 'sanction', payload: { team: 'away', type: 'delay_warning' }, seq: seq++, ts: t })
  }
  let h = 0, a = 0, k = 0
  for (const team of [...Array(17).fill('away'), ...Array(24).fill('home')]) {
    if (team === 'home') h++; else a++
    const ts = new Date(Date.parse(t) + (++k) * 5000).toISOString()
    await db.events.add({ matchId, setIndex: 4, type: 'rally_start', payload: {}, seq: seq++, ts })
    await db.events.add({ matchId, setIndex: 4, type: 'point', payload: { team, score: { home: h, away: a } }, seq: seq++, ts })
  }
  await db.sets.update(setId, { homePoints: h, awayPoints: a })
  return matchId
}

const mount = (matchId) => render(<ScaleProvider><AlertProvider><LoggingProvider><Scoreboard matchId={matchId} /></LoggingProvider></AlertProvider></ScaleProvider>)

async function expectMatchClosed(matchId) {
  await waitFor(() => expect(document.body.textContent).toMatch(/won the match/), { timeout: 15000 })
  const set4 = (await db.sets.toArray()).find(s => s.index === 4)
  expect([set4.homePoints, set4.awayPoints]).toEqual([25, 17])
  await wait(GHOST_CLICK_MS + 150)
  fireEvent.click(button('Confirm'))
  await waitFor(async () => expect((await db.matches.get(matchId)).status).toBe('ended'), { timeout: 15000 })
  const ends = (await db.events.toArray()).filter(e => e.type === 'set_end' && e.setIndex === 4)
  expect(ends).toHaveLength(1)
  expect(ends[0].payload.team).toBe('home')
  expect((await db.sets.toArray()).filter(s => s.index === 5)).toHaveLength(0)
}

describe('Scoreboard: a penalty on the match point', () => {
  it('a red card for the trailing team gives the point, the set and the match', async () => {
    const matchId = await setUpMatch()
    mount(matchId)
    const player = () => document.querySelector('.court-player[data-team="away"][data-player-number="2"]')
    await waitFor(() => expect(player() && button('Start rally')).toBeTruthy(), { timeout: 15000 })
    fireEvent.click(player())
    await waitFor(() => expect(button('Sanction')).toBeTruthy(), { timeout: 3000 })
    fireEvent.click(button('Sanction'))
    await waitFor(() => expect(button('Penalty')).toBeTruthy(), { timeout: 3000 })
    fireEvent.click(button('Penalty'))
    await waitFor(() => expect(dialog(/Confirm/) && button('Confirm', dialog(/Confirm/))).toBeTruthy(), { timeout: 5000 })
    await wait(GHOST_CLICK_MS)
    fireEvent.click(button('Confirm', dialog(/Confirm/)))
    await expectMatchClosed(matchId)
    const pen = (await db.events.toArray()).find(e => e.type === 'sanction' && e.payload.type === 'penalty')
    const last = (await db.events.toArray()).filter(e => e.type === 'point' && e.setIndex === 4).sort((x, y) => x.seq - y.seq).at(-1)
    expect(last.payload.team).toBe('home')
    expect(Number(last.payload.penaltySeq)).toBe(Number(pen.seq))
  }, 90000)

  it('a delay penalty for the trailing team gives the point, the set and the match', async () => {
    const matchId = await setUpMatch({ matchFields: { sanctions: { delayWarningAway: true } } })
    mount(matchId)
    await waitFor(() => expect(button('Start rally')).toBeTruthy(), { timeout: 15000 })
    await waitFor(() => expect(button('Delay penalty')).toBeTruthy(), { timeout: 5000 })
    fireEvent.click(button('Delay penalty'))
    await waitFor(() => expect(dialog(/Record a delay penalty/) && button('Record it (only if the referee says so)', dialog(/Record a delay penalty/))).toBeTruthy(), { timeout: 5000 })
    await wait(GHOST_CLICK_MS)
    fireEvent.click(button('Record it (only if the referee says so)', dialog(/Record a delay penalty/)))
    await expectMatchClosed(matchId)
  }, 90000)
})
