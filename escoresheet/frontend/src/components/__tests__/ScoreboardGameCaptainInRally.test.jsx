// The game captain designated from the chip while a rally is in play
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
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
  saved = { WebSocket: globalThis.WebSocket, fetch: globalThis.fetch, act: globalThis.IS_REACT_ACT_ENVIRONMENT, width: window.innerWidth, height: window.innerHeight }
  globalThis.WebSocket = OfflineSocket
  globalThis.fetch = vi.fn(() => Promise.reject(new TypeError('offline (test)')))
  globalThis.IS_REACT_ACT_ENVIRONMENT = false
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  window.innerWidth = 1280
  window.innerHeight = 800
})
beforeEach(async () => {
  cleanup()
  localStorage.removeItem('displayMode')
  localStorage.setItem('checkAccidentalRallyStart', 'false')
  await Promise.all(db.tables.map(t => t.clear()))
})
afterAll(() => {
  cleanup()
  localStorage.removeItem('checkAccidentalRallyStart')
  window.innerWidth = saved.width
  window.innerHeight = saved.height
  process.removeListener('unhandledRejection', onRejection)
  for (const l of rejectionListeners) process.on('unhandledRejection', l)
  globalThis.WebSocket = saved.WebSocket
  globalThis.fetch = saved.fetch
  globalThis.IS_REACT_ACT_ENVIRONMENT = saved.act
  vi.restoreAllMocks()
})

const settle = () => new Promise(r => setTimeout(r, GHOST_CLICK_MS + 150))
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const button = (text, root = document) => [...root.querySelectorAll('button')].find(b => b.textContent.trim() === text && !b.disabled)
const all = async () => (await db.events.toArray()).sort((a, b) => a.seq - b.seq)
const ofType = async (type) => (await all()).filter(e => e.type === type)
const court = (team, n) => document.querySelector(`.court-player[data-team="${team}"][data-player-number="${n}"]`)
const captainDialog = () => [...document.querySelectorAll('[role=dialog]')].find(d => d.querySelector('[data-testid="game-captain-keep"]')) || null
const chip = () => document.querySelector('[data-game-captain-chip]')
const LINEUP = { I: '1', II: '2', III: '3', IV: '4', V: '5', VI: '6' }

async function setUp() {
  const home = await db.teams.add({ name: 'Home VC', shortName: 'HOM' })
  const away = await db.teams.add({ name: 'Away VC', shortName: 'AWY' })
  const players = []
  for (const [teamId, captain] of [[home, 12], [away, 1]]) {
    for (let n = 1; n <= 12; n++) players.push({ teamId, number: n, name: `P${n}`, firstName: 'X', ...(n === 12 ? { libero: 'libero1' } : {}), ...(n === captain ? { isCaptain: true } : {}) })
  }
  await db.players.bulkAdd(players)
  const matchId = await db.matches.add({ homeTeamId: home, awayTeamId: away, status: 'live', test: false, bestOf: 5, firstServe: 'away', coinTossTeamA: 'home', coinTossTeamB: 'away', coinTossConfirmed: true, homeCourtCaptain: null })
  const t = new Date(Date.now() - 30 * 60 * 1000).toISOString()
  await db.sets.add({ matchId, index: 1, homePoints: 0, awayPoints: 1, finished: false, startTime: t })
  let seq = 1
  const ev = [{ matchId, setIndex: 1, type: 'coin_toss', payload: {}, seq: seq++, ts: t }]
  for (const team of ['home', 'away']) ev.push({ matchId, setIndex: 1, type: 'lineup', payload: { team, lineup: LINEUP, isInitial: true }, seq: seq++, ts: t })
  ev.push({ matchId, setIndex: 1, type: 'set_start', payload: {}, seq: seq++, ts: t })
  ev.push({ matchId, setIndex: 1, type: 'rally_start', payload: {}, seq: seq++, ts: t })
  ev.push({ matchId, setIndex: 1, type: 'point', payload: { team: 'away' }, seq: seq++, ts: t })
  const at = seq++
  ev.push({ matchId, setIndex: 1, type: 'libero_entry', payload: { team: 'home', position: 'V', playerOut: 5, liberoIn: 12, liberoType: 'libero1' }, seq: at, ts: t })
  ev.push({ matchId, setIndex: 1, type: 'lineup', payload: { team: 'home', lineup: { ...LINEUP, V: '12' }, liberoSubstitution: { position: 'V', liberoNumber: 12, playerNumber: 5, liberoType: 'libero1' } }, seq: at + 0.1, ts: t })
  await db.events.bulkAdd(ev)
  return matchId
}

describe('game captain chosen during a rally', () => {
  it('keeps the rally in play: Point A stays, one rally start', async () => {
    const matchId = await setUp()
    render(<ScaleProvider><AlertProvider><LoggingProvider><Scoreboard matchId={matchId} /></LoggingProvider></AlertProvider></ScaleProvider>)
    await waitFor(() => expect(court('home', 12) && button('Start rally')).toBeTruthy(), { timeout: 10000 })
    await settle()
    // home wins a rally: side-out, the libero captain rotates to IV and leaves
    fireEvent.click(button('Start rally'))
    await waitFor(() => expect(button('Point A')).toBeTruthy(), { timeout: 5000 })
    await settle()
    fireEvent.click(button('Point A'))
    await waitFor(async () => expect(await ofType('libero_exit')).toHaveLength(1), { timeout: 5000 })
    // the dialog asks; the scorer closes it: the chip says a game captain is needed
    await waitFor(() => expect(captainDialog()).toBeTruthy(), { timeout: 5000 })
    await settle()
    const close = [...captainDialog().querySelectorAll('button')].find(b => /^(Close|Cancel|Later|Not now)$/i.test(b.textContent.trim()))
    expect(close, 'a close button in the game captain dialog: ' + [...captainDialog().querySelectorAll('button')].map(b => b.textContent.trim()).join('|')).toBeTruthy()
    fireEvent.click(close)
    await waitFor(() => expect(captainDialog()).toBeNull())
    await waitFor(() => expect(chip()?.dataset.gameCaptainChip).toBe('needed'))
    // next rally: Start rally, then the chip while the ball is in play
    await settle()
    fireEvent.click(button('Start rally'))
    await waitFor(() => expect(button('Point A')).toBeTruthy(), { timeout: 5000 })
    await settle()
    expect(chip()).toBeTruthy()
    fireEvent.click(chip())
    await waitFor(() => expect(captainDialog()).toBeTruthy(), { timeout: 5000 })
    await settle()
    const pick = [...captainDialog().querySelectorAll('button')].find(b => /^3/.test(b.textContent.trim()))
    expect(pick, [...captainDialog().querySelectorAll('button')].map(b => b.textContent.trim()).join('|')).toBeTruthy()
    fireEvent.click(pick)
    await waitFor(async () => expect(await ofType('court_captain_designation')).toHaveLength(1), { timeout: 5000 })
    await sleep(800)
    // the designation goes before the rally start: the rally stays in play
    const tail = (await all()).slice(-2).map(e => e.type)
    expect(tail).toEqual(['court_captain_designation', 'rally_start'])
    expect(button('Point A')).toBeTruthy()
    const startsBefore = (await ofType('rally_start')).length
    fireEvent.click(button('Point A'))
    await waitFor(async () => expect((await ofType('point')).length).toBe(3), { timeout: 5000 })
    expect((await ofType('rally_start')).length).toBe(startsBefore)
  }, 90000)
})
