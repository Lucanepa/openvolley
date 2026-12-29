// Undo of a decision change that took back a time-out recorded after the
// point (interruption-request row 19): the point goes back to its team and the
// time-out comes back. Real scoring screen at phone width, fake IndexedDB.
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest'
import { render, fireEvent, waitFor, cleanup, screen, within } from '@testing-library/react'
import '../../i18n'
import { AlertProvider } from '../../contexts/AlertContext'
import { ScaleProvider } from '../../contexts/ScaleContext'
import { LoggingProvider } from '../../contexts/LoggingContext'
import { db } from '../../db/db'
import Scoreboard from '../../components/Scoreboard'
import { GHOST_CLICK_MS } from '../../hooks/useConfirmAction'

class OfflineSocket {
  constructor() { this.readyState = 3 }
  send() {}
  close() {}
  addEventListener() {}
  removeEventListener() {}
}

// As in ScoreboardSet5CourtSwitch.test.jsx: under jsdom + fake-indexeddb a
// scorer action can lose Dexie's transaction zone part-way and end with
// PrematureCommitError (not in Chrome). Only that error is let through.
const isEnvPrematureCommit = (reason) => reason?.name === 'PrematureCommitError'
let rejectionListeners = []
const filterRejections = (reason, promise) => {
  if (isEnvPrematureCommit(reason)) return
  for (const listener of rejectionListeners) listener(reason, promise)
}

let saved
const setViewport = (width, height) => {
  window.innerWidth = width
  window.innerHeight = height
}
beforeAll(() => {
  rejectionListeners = process.listeners('unhandledRejection')
  process.removeAllListeners('unhandledRejection')
  process.on('unhandledRejection', filterRejections)
  saved = { WebSocket: globalThis.WebSocket, fetch: globalThis.fetch, act: globalThis.IS_REACT_ACT_ENVIRONMENT, width: window.innerWidth, height: window.innerHeight }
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
  setViewport(saved.width, saved.height)
})
afterAll(() => {
  cleanup()
  process.removeListener('unhandledRejection', filterRejections)
  for (const listener of rejectionListeners) process.on('unhandledRejection', listener)
  globalThis.WebSocket = saved.WebSocket
  globalThis.fetch = saved.fetch
  globalThis.IS_REACT_ACT_ENVIRONMENT = saved.act
  vi.restoreAllMocks()
})

const settle = () => new Promise(r => setTimeout(r, GHOST_CLICK_MS + 150))
const button = (text) => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === text && !b.disabled)
const events = async () => (await db.events.toArray()).sort((a, b) => a.seq - b.seq)
const ofType = async (type) => (await events()).filter(e => e.type === type)
const phone = () => screen.queryByTestId('phone-scoreboard')
// A time-out / substitution counter's number (its last line)
const setScore = async () => { const x = (await db.sets.toArray()).find(r => r.index === 1); return [x.homePoints, x.awayPoints] }
const count = (testId) => screen.getByTestId(testId).lastChild.textContent

// Set 1 under way at 1:1, team A (home) on the left, both line-ups entered,
// the home team with players 1-8 on its roster and the away team too
async function setUpMatch() {
  const home = await db.teams.add({ name: 'Home VC', shortName: 'HOM', color: '#dc2626' })
  const away = await db.teams.add({ name: 'Away VC', shortName: 'AWY', color: '#2563eb' })
  const players = []
  for (const teamId of [home, away]) for (let n = 1; n <= 9; n++) players.push({ teamId, number: n, name: `P${n}`, firstName: 'X' })
  await db.players.bulkAdd(players)
  const matchId = await db.matches.add({
    homeTeamId: home, awayTeamId: away, status: 'live', test: false, bestOf: 5,
    firstServe: 'home', coinTossTeamA: 'home', coinTossTeamB: 'away'
  })
  const t = new Date(Date.now() - 30 * 60 * 1000).toISOString()
  await db.sets.add({ matchId, index: 1, homePoints: 1, awayPoints: 1, finished: false, startTime: t })
  let seq = 1
  await db.events.add({ matchId, setIndex: 1, type: 'coin_toss', payload: {}, seq: seq++, ts: t })
  const lineup = { I: '1', II: '2', III: '3', IV: '4', V: '5', VI: '6' }
  for (const team of ['home', 'away']) {
    await db.events.add({ matchId, setIndex: 1, type: 'lineup', payload: { team, lineup, isInitial: true }, seq: seq++, ts: t })
  }
  await db.events.add({ matchId, setIndex: 1, type: 'set_start', payload: {}, seq: seq++, ts: t })
  const at = (i) => new Date(Date.parse(t) + (i + 1) * 5000).toISOString()
  for (const [i, team] of ['home', 'away'].entries()) {
    await db.events.add({ matchId, setIndex: 1, type: 'rally_start', payload: {}, seq: seq++, ts: at(i) })
    await db.events.add({ matchId, setIndex: 1, type: 'point', payload: { team }, seq: seq++, ts: at(i) })
  }
  return matchId
}

const mount = (matchId) => render(<ScaleProvider><AlertProvider><LoggingProvider><Scoreboard matchId={matchId} /></LoggingProvider></AlertProvider></ScaleProvider>)

// Set 1 at 1:1, last point B; time-out A; the Decision change dialog open
async function startAt1to1() {
  setViewport(390, 844)
  const matchId = await setUpMatch() // 1:1, last point B (away)
  mount(matchId)
  await waitFor(() => expect(phone()).toBeTruthy(), { timeout: 10000 })
  const view = within(phone())
  await waitFor(() => expect(view.getByTestId('phone-score-right').textContent).toBe('1'))
  await settle()
  // time-out A
  fireEvent.click(view.getByTestId('phone-timeout-left'))
  await waitFor(() => expect(button('Confirm')).toBeTruthy())
  await settle()
  fireEvent.click(button('Confirm'))
  await waitFor(async () => expect((await ofType('timeout')).length).toBe(1))
  await waitFor(() => expect(view.getByRole('button', { name: 'Stop time-out' })).toBeTruthy())
  await settle()
  fireEvent.click(view.getByRole('button', { name: 'Stop time-out' }))
  await waitFor(() => expect(view.queryByTestId('phone-countdown')).toBeNull())
  await settle()
  expect(count('phone-timeout-left')).toBe('1')
  // Decision change: the dialog lists the time-out it takes back
  await waitFor(() => expect(view.getByTestId('phone-action-decision').disabled).toBe(false))
  fireEvent.click(view.getByTestId('phone-action-decision'))
  const takeBack = await waitFor(() => screen.getByTestId('decision-take-back'))
  expect(takeBack.textContent).toMatch(/Time-out/i)
  await settle()
  return { matchId, view }
}
describe('Undo of a decision change that took a time-out back', () => {
  it('gives the point back and brings the time-out back', async () => {
    const { view } = await startAt1to1()
    fireEvent.click(button('Confirm'))
    await waitFor(async () => expect((await ofType('decision_change')).length).toBe(1))
    await settle()
    expect(await setScore()).toEqual([2, 0])
    expect(await ofType('timeout')).toHaveLength(0)
    fireEvent.click(view.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(button('Yes')).toBeTruthy())
    await settle()
    fireEvent.click(button('Yes'))
    await waitFor(async () => expect(await ofType('decision_change')).toHaveLength(0))
    await settle()
    expect(await setScore()).toEqual([1, 1])
    expect((await ofType('point')).at(-1).payload.team).toBe('away')
    expect(await ofType('timeout')).toHaveLength(1)
    await waitFor(() => expect(count('phone-timeout-left')).toBe('1'))
    cleanup()
  }, 90000)
})
