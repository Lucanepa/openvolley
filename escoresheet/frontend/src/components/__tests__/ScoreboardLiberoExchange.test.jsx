// Libero exchange by drag, the completed-rally rule and the Exchange libero
// item, on the real scoring screen (harness of ScoreboardLiberoDialogs2511)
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
import { scorerRelay } from '../../utils/relayPublisher'

class OfflineSocket {
  constructor() { this.readyState = 3 }
  send() {}
  close() {}
  addEventListener() {}
  removeEventListener() {}
}

// As in ScoreboardInterruptionFlows.test.jsx: under jsdom + fake-indexeddb a
// scorer action can lose Dexie's transaction zone part-way and end with
// PrematureCommitError (not in Chrome). Only that error is let through.
const isEnvPrematureCommit = (reason) => reason?.name === 'PrematureCommitError'
let rejectionListeners = []
const filterRejections = (reason, promise) => {
  if (isEnvPrematureCommit(reason)) return
  for (const listener of rejectionListeners) listener(reason, promise)
}

let saved
beforeAll(() => {
  rejectionListeners = process.listeners('unhandledRejection')
  process.removeAllListeners('unhandledRejection')
  process.on('unhandledRejection', filterRejections)
  saved = { WebSocket: globalThis.WebSocket, fetch: globalThis.fetch, act: globalThis.IS_REACT_ACT_ENVIRONMENT, width: window.innerWidth, height: window.innerHeight, elementFromPoint: document.elementFromPoint }
  globalThis.WebSocket = OfflineSocket
  globalThis.fetch = vi.fn(() => Promise.reject(new TypeError('offline (test)')))
  globalThis.IS_REACT_ACT_ENVIRONMENT = false
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(scorerRelay, 'listen').mockImplementation(() => () => {})
  vi.spyOn(scorerRelay, 'send').mockImplementation(() => true)
  window.innerWidth = 1280
  window.innerHeight = 800
})
beforeEach(async () => {
  cleanup()
  localStorage.removeItem('displayMode')
  document.elementFromPoint = saved.elementFromPoint
  await Promise.all(db.tables.map(t => t.clear()))
})
afterAll(() => {
  cleanup()
  window.innerWidth = saved.width
  window.innerHeight = saved.height
  document.elementFromPoint = saved.elementFromPoint
  process.removeListener('unhandledRejection', filterRejections)
  for (const listener of rejectionListeners) process.on('unhandledRejection', listener)
  globalThis.WebSocket = saved.WebSocket
  globalThis.fetch = saved.fetch
  globalThis.IS_REACT_ACT_ENVIRONMENT = saved.act
  vi.restoreAllMocks()
})

const wait = (ms) => new Promise(r => setTimeout(r, ms))
const settle = () => wait(GHOST_CLICK_MS + 150)
const buttons = (root = document) => [...root.querySelectorAll('button')].filter(b => !b.disabled)
const button = (text, root = document) => buttons(root).find(b => b.textContent.trim() === text)
const ofType = async (type) => (await db.events.toArray()).filter(e => e.type === type).sort((a, b) => a.seq - b.seq)
const court = (n, team = 'home') => document.querySelector(`.court-player[data-team="${team}"][data-player-number="${n}"]`)
const benchLibero = (n, team = 'home') => document.querySelector(`[data-bench-player="${n}"][data-team="${team}"][data-is-libero="true"]`)
const playerMenu = () => document.querySelector('[data-player-action-menu]')
const liberoMenu = () => document.querySelector('[data-libero-bench-action-menu]')
const dialog = (re) => [...document.querySelectorAll('[role="dialog"]')].find(d => re.test(d.textContent))
const tap = async (el) => { expect(el).toBeTruthy(); await settle(); fireEvent.click(el) }

// Set 1 under way, home serving and winning every rally, line-ups 1-6.
// `home`: the home team's numbers, `liberos`: their libero marks.
// `before(add)` adds events after the first rally.
async function setUp({ home = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], liberos = { 11: 'libero1', 12: 'libero2' }, awayLiberos = {}, before = () => {} } = {}) {
  const homeId = await db.teams.add({ name: 'Home VC', shortName: 'HOM' })
  const awayId = await db.teams.add({ name: 'Away VC', shortName: 'AWY' })
  const rows = []
  for (const [teamId, numbers] of [[homeId, home], [awayId, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]]]) {
    for (const n of numbers) rows.push({ teamId, number: n, name: `P${n}`, lastName: `P${n}`, firstName: 'X', ...((teamId === homeId ? liberos : awayLiberos)[n] ? { libero: (teamId === homeId ? liberos : awayLiberos)[n] } : {}), ...(n === 1 ? { isCaptain: true } : {}) })
  }
  await db.players.bulkAdd(rows)
  const matchId = await db.matches.add({
    homeTeamId: homeId, awayTeamId: awayId, status: 'live', test: false, bestOf: 5,
    firstServe: 'home', coinTossTeamA: 'home', coinTossTeamB: 'away', coinTossConfirmed: true
  })
  const t = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  let seq = 1
  const ev = []
  const lineup = { I: '1', II: '2', III: '3', IV: '4', V: '5', VI: '6' }
  const add = {
    rally() {
      ev.push({ matchId, setIndex: 1, type: 'rally_start', payload: {}, seq: seq++, ts: t })
      ev.push({ matchId, setIndex: 1, type: 'point', payload: { team: 'home' }, seq: seq++, ts: t })
    },
    event(type, payload) { ev.push({ matchId, setIndex: 1, type, payload, seq: seq++, ts: t }) },
    // the libero in for the player at V, as writeLiberoEntry records it
    liberoIn(liberoIn, liberoType, position = 'V') {
      const s = seq++
      ev.push({ matchId, setIndex: 1, type: 'libero_entry', payload: { team: 'home', position, playerOut: Number(lineup[position]), liberoIn, liberoType }, seq: s, ts: t })
      ev.push({ matchId, setIndex: 1, type: 'lineup', payload: { team: 'home', lineup: { ...lineup, [position]: String(liberoIn) }, liberoSubstitution: { position, liberoNumber: liberoIn, playerNumber: Number(lineup[position]), liberoType } }, seq: s + 0.1, ts: t })
    }
  }
  ev.push({ matchId, setIndex: 1, type: 'coin_toss', payload: {}, seq: seq++, ts: t })
  await db.sets.add({ matchId, index: 1, homePoints: 0, awayPoints: 0, finished: false, startTime: t })
  for (const team of ['home', 'away']) ev.push({ matchId, setIndex: 1, type: 'lineup', payload: { team, lineup, isInitial: true }, seq: seq++, ts: t })
  ev.push({ matchId, setIndex: 1, type: 'set_start', payload: {}, seq: seq++, ts: t })
  add.rally()
  before(add)
  await db.events.bulkAdd(ev)
  const points = ev.filter(e => e.type === 'point').length
  await db.sets.where({ matchId, index: 1 }).modify({ homePoints: points, awayPoints: 0 })
  return { matchId, homeId }
}

const mount = (matchId) => render(<ScaleProvider><AlertProvider><LoggingProvider><Scoreboard matchId={matchId} /></LoggingProvider></AlertProvider></ScaleProvider>)

async function openScreen(matchId, onCourt = 5) {
  mount(matchId)
  await waitFor(() => expect(court(onCourt)).toBeTruthy(), { timeout: 10000 })
  await waitFor(() => expect(button('Start rally')).toBeTruthy(), { timeout: 10000 })
  await settle()
}

async function openCourtMenu(n) {
  fireEvent.click(court(n))
  await waitFor(() => expect(playerMenu()).toBeTruthy(), { timeout: 3000 })
}
const testIdText = (id) => document.querySelector(`[data-testid="${id}"]`)?.textContent.trim()
const mkDt = () => { const store = {}; return { setData: (k, v) => { store[k] = v }, getData: (k) => store[k], setDragImage: () => {}, effectAllowed: 'all', dropEffect: 'none', types: [] } }
const menuButton = (text) => [...playerMenu().querySelectorAll('button')].find(b => b.textContent.trim() === text)

describe('court libero dragged onto the other libero on the bench', () => {
  it('confirmed, the liberos are exchanged', async () => {
    // L1 #11 in for #5 at V, then one rally
    const { matchId } = await setUp({ before: (add) => { add.liberoIn(11, 'libero1'); add.rally() } })
    await openScreen(matchId, 11)
    const dt = mkDt()
    fireEvent.dragStart(court(11), { dataTransfer: dt })
    await wait(200)
    fireEvent.dragOver(benchLibero(12), { dataTransfer: dt })
    fireEvent.drop(benchLibero(12), { dataTransfer: dt })
    await waitFor(() => expect(testIdText('libero-confirm-title')).toBe('Exchange libero'), { timeout: 3000 })
    await tap(button('Confirm'))
    await waitFor(async () => expect(await ofType('libero_exchange')).toHaveLength(1), { timeout: 5000 })
    expect(document.body.textContent).not.toContain('Liberos cannot be replaced by other liberos')
    await waitFor(() => expect(court(12)).toBeTruthy(), { timeout: 5000 })
  }, 30000)
})

describe('the bench libero made unable', () => {
  it('does not lift the completed-rally rule for the libero on court', async () => {
    const { matchId } = await setUp({ before: (add) => { add.liberoIn(12, 'libero2') } })
    await openScreen(matchId, 12)
    // L1 #11 on the bench: Unable to play, Injury / illness, Confirm
    await tap(benchLibero(11))
    await waitFor(() => expect(liberoMenu()).toBeTruthy(), { timeout: 3000 })
    await tap(buttons(liberoMenu()).find(b => b.textContent.trim() === 'Unable to play'))
    await waitFor(() => expect(buttons(liberoMenu()).find(b => b.textContent.trim() === 'Injury / illness')).toBeTruthy())
    await tap(buttons(liberoMenu()).find(b => b.textContent.trim() === 'Injury / illness'))
    await waitFor(() => expect(button('Confirm')).toBeTruthy(), { timeout: 3000 })
    await tap(button('Confirm'))
    await waitFor(async () => expect(await ofType('libero_unable')).toHaveLength(1), { timeout: 5000 })
    await settle()
    // L2 (#12) on court, no rally since its entry: Libero out still waits
    await openCourtMenu(12)
    expect(menuButton('Libero out')?.disabled).toBe(true)
  }, 40000)
})

describe('one libero, replaced by a re-designation', () => {
  it('offers no "Exchange libero"', async () => {
    // #11 was the only libero, injured and replaced by #9 (marks: 11 'unable', 9 'redesignated')
    const { matchId } = await setUp({
      liberos: { 11: 'unable', 9: 'redesignated' },
      before: (add) => {
        add.event('libero_unable', { team: 'home', liberoNumber: 11, liberoType: 'libero1', reason: 'injury' })
        add.event('libero_redesignation', { team: 'home', unableLiberoNumber: 11, newLiberoNumber: 9, reason: 'injury' })
        add.liberoIn(9, 'redesignated')
        add.rally()
      }
    })
    await openScreen(matchId, 9)
    await openCourtMenu(9)
    expect(menuButton('Libero out')).toBeTruthy()
    expect(menuButton('Exchange libero')).toBeFalsy()
  }, 30000)
})
