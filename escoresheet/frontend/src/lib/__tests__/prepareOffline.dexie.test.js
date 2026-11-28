// "Prepare for offline" (owner 28.11.2026): one run fetches what today's
// matches need into the device's own copies, and says what is there. Against
// the real app database (Dexie 4 on fake-indexeddb); the server is mocked.
// Made-up clubs, teams and people.
import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest'

vi.mock('../accountApi', async (orig) => ({
  ...(await orig()),
  fetchTodayGames: vi.fn(),
  fetchGameRosters: vi.fn(),
  fetchClubLicences: vi.fn(),
  markGameRosterUsed: vi.fn(async () => ({ data: { used: true }, error: null, status: 200 })),
  savedTeamsApi: { fetchBundle: vi.fn() }
}))
vi.mock('../../utils/remoteRoster', async (orig) => ({ ...(await orig()), fetchPendingRoster: vi.fn() }))
vi.mock('../../utils/rosterPhoto/ocrWarmup', () => ({
  warmUpBlocker: vi.fn(() => null),
  warmUpOcrFiles: vi.fn(async ({ onProgress } = {}) => { onProgress?.(1, 2); onProgress?.(2, 2); return 'loaded' })
}))

import { db } from '../../db/db'
import { fetchClubLicences, fetchGameRosters, fetchTodayGames, savedTeamsApi } from '../accountApi'
import { fetchPendingRoster } from '../../utils/remoteRoster'
import { warmUpBlocker, warmUpOcrFiles } from '../../utils/rosterPhoto/ocrWarmup'
import { accessFromRoles } from '../access'
import { cacheTodayGames, TODAY_GAMES_CACHE_KEY } from '../todayGamesCache'
import { OFFLINE_PREP_KEY, preparedGame, readOfflinePrep } from '../offlinePrep'
import { resetClubPlayersThrottle } from '../../db/clubPlayers'
import { PREP_ITEMS, appCacheState, gamesToPrepare, photoFilesState, prepareForOffline } from '../prepareOffline'

const scorer = accessFromRoles(['scorer'])
const NOW = new Date('2026-11-28T13:05:00.000Z') // 14:05 in Zürich
const now = () => NOW
const DAY = '2026-11-28'
const ok = (data) => ({ data, error: null, status: 200 })
const offline = () => ({ data: null, error: { message: 'Failed to fetch', network: true, status: 0 }, status: 0 })

const game = (n, home, away, over = {}) => ({
  game_number: n, datetime: `${DAY}T18:00:00`, team_home: home, team_away: away, league: '3L', hall: 'Halle Musterdorf',
  referee_1_first_name: 'Rita', referee_1_last_name: 'Pfiff', referee_1_dob: '2009-04-05', club: 'VBC Musterdorf', claim: null, ...over
})
const TODAY = {
  day: DAY,
  clubs: ['VBC Musterdorf'],
  games: [
    game('940001', 'VBC Musterdorf H1', 'VBC Beispiel H1'),
    // started on another account: not this scorer's to prepare
    game('940002', 'VBC Musterdorf D2', 'TV Irgendwo D1', { claim: { mine: false, closed: false } }),
    // set up on this device already
    game('940003', 'VBC Musterdorf H2', 'VC Nirgendwo H2', { claim: { mine: true, closed: false } })
  ]
}
const roster = (n, side, team) => ({
  game_number: n, season: 2026, side, team_name: team, kickoff: `${DAY}T18:00:00`,
  players: [{ number: 4, first_name: 'Anna', last_name: 'Muster', license_number: '900004', is_captain: true }],
  staff: [{ role: 'Coach', first_name: 'Chris', last_name: 'Trainer', license_number: '900099' }],
  updated_at: '2026-11-28T10:00:00.000Z', updated_by_name: 'Team Manager'
})
const ROSTERS = {
  games: [{ game_number: '940001' }, { game_number: '940003' }],
  rosters: [roster('940001', 'home', 'VBC Musterdorf H1'), roster('940001', 'away', 'VBC Beispiel H1'), roster('940003', 'home', 'VBC Musterdorf H2')]
}
const UPLOAD = {
  players: [{ number: 7, firstName: 'Bea', lastName: 'Upload', dob: '900007', libero: '', isCaptain: true, isLfp: false }],
  bench: [{ role: 'Coach', firstName: 'Dora', lastName: 'Upload', dob: '' }],
  coachSignature: null,
  captainSignature: null,
  timestamp: '2026-11-28T11:00:00.000Z'
}
const BUNDLE = {
  version: '3',
  fetched_at: '2026-11-28T13:05:00.000Z',
  competitions: [{ id: 'c1', name: '3. Liga', season: '2026/27', sport: 'indoor' }],
  teams: ['VBC Musterdorf H1', 'VBC Musterdorf H2', 'VBC Musterdorf D2', 'VBC Musterdorf D3'].map((name, i) => ({
    id: `t${i}`, competition_id: 'c1', name, club: 'VBC Musterdorf', players: [{ number: 1, first_name: 'Anna', last_name: 'Muster', license_number: '900001' }], staff: []
  }))
}
const LICENCES = {
  fetched_at: '2026-11-28T13:05:00.000Z',
  clubs: [{ club_id: 'k1', club_name: 'VBC Musterdorf', team_names: ['VBC Musterdorf H1'], people: [
    { sv_number: '900001', last_name: 'Muster', first_name: 'Anna', lists: ['players'] },
    { sv_number: '900099', last_name: 'Trainer', first_name: 'Chris', lists: ['coaches'] }
  ] }]
}

async function deviceMatch940003(extra = {}) {
  const homeTeamId = await db.teams.add({ name: 'VBC Musterdorf H2', createdAt: '2026-11-28T09:00:00Z' })
  const awayTeamId = await db.teams.add({ name: 'VC Nirgendwo H2', createdAt: '2026-11-28T09:00:00Z' })
  return db.matches.add({ game_n: 940003, seed_key: 'match_940003', status: 'scheduled', homeTeamId, awayTeamId, createdAt: '2026-11-28T09:00:00Z', ...extra })
}

let serviceWorker
beforeAll(() => {
  serviceWorker = Object.getOwnPropertyDescriptor(window.navigator, 'serviceWorker')
  Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: { controller: {}, addEventListener () {}, removeEventListener () {} } })
})
afterAll(() => {
  if (serviceWorker) Object.defineProperty(window.navigator, 'serviceWorker', serviceWorker)
  else delete window.navigator.serviceWorker
})

beforeEach(async () => {
  vi.useRealTimers()
  await db.open()
  await Promise.all([db.matches.clear(), db.teams.clear(), db.players.clear(), db.game_rosters.clear(), db.saved_teams.clear(), db.saved_teams_meta.clear(), db.club_players.clear()])
  localStorage.clear()
  vi.clearAllMocks()
  resetClubPlayersThrottle()
  fetchTodayGames.mockResolvedValue(ok(TODAY))
  fetchGameRosters.mockResolvedValue(ok(ROSTERS))
  savedTeamsApi.fetchBundle.mockResolvedValue(ok(BUNDLE))
  fetchClubLicences.mockResolvedValue(ok(LICENCES))
  fetchPendingRoster.mockResolvedValue({ roster: null, error: null })
  warmUpBlocker.mockReturnValue(null)
})

describe('Prepare for offline', () => {
  it('one tap: today\'s games, their rosters (sent and uploaded), saved teams, licence lists, app and photo files: Ready for offline', async () => {
    await deviceMatch940003()
    fetchPendingRoster.mockImplementation(async (_from, seedKey, side) => ({ roster: seedKey === 'match_940003' && side === 'away' ? UPLOAD : null, error: null }))
    const seen = []
    const { cancelled, record } = await prepareForOffline({ userId: 'u1', access: scorer, now, onProgress: (p) => seen.push(p) })

    expect(cancelled).toBe(false)
    expect(record.ready).toBe(true)
    expect(record.items.games).toMatchObject({ state: 'ok', count: 3, clubs: 1 })
    expect(record.items.rosters).toMatchObject({ state: 'ok', have: 4, expected: 4, sent: 3, uploads: 1, newUploads: 1, missing: [] })
    expect(record.items.savedTeams).toMatchObject({ state: 'ok', count: 4 })
    expect(record.items.clubLists).toMatchObject({ state: 'ok', clubs: 1, people: 2 })
    expect(record.items.app).toEqual({ state: 'ok' })
    expect(record.items.photo).toEqual({ state: 'ok' })
    // the games another account started are not asked for
    expect(fetchGameRosters).toHaveBeenCalledWith(expect.objectContaining({ games: ['940001', '940003'] }))
    expect(record.games).toEqual(['940001', '940003'])
    // each item reported as it started and as it ended, in order, with the photo files counted
    expect(seen.filter((p) => !p.result && !p.files).map((p) => p.item)).toEqual(PREP_ITEMS)
    expect(seen.filter((p) => p.files).map((p) => p.files)).toEqual([{ done: 1, total: 2 }, { done: 2, total: 2 }])

    // where it went: today's games without the referees' dates of birth, the
    // sent rosters (this account's), the upload on the match, the teams and lists
    const todayCache = localStorage.getItem(TODAY_GAMES_CACHE_KEY)
    expect(todayCache).toContain('940003')
    expect(todayCache).not.toContain('dob')
    expect((await db.game_rosters.toArray()).map((r) => [r.key, r.userId]).sort()).toEqual([['940001|away', 'u1'], ['940001|home', 'u1'], ['940003|home', 'u1']])
    expect((await db.matches.toArray())[0].pendingAwayRoster).toEqual(UPLOAD)
    expect(await db.saved_teams.count()).toBe(4)
    expect(await db.club_players.count()).toBe(1)

    // the record of the day: kept for this account, no personal data in it
    expect(readOfflinePrep('u1', DAY)).toEqual(record)
    expect(preparedGame(readOfflinePrep('u1', DAY), '940003')).toBe(true)
    const raw = localStorage.getItem(OFFLINE_PREP_KEY)
    for (const personal of ['Anna', 'Muster', 'Chris', 'Bea', 'Rita', '9000']) expect(raw).not.toContain(personal)
  })

  it('names a roster not sent yet ("Away roster of game 940003"): not ready', async () => {
    await deviceMatch940003()
    const { record } = await prepareForOffline({ userId: 'u1', access: scorer, now })
    expect(record.ready).toBe(false)
    expect(record.items.rosters).toMatchObject({ state: 'missing', have: 3, expected: 4 })
    expect(record.items.rosters.missing).toEqual([{ game: '940003', side: 'away', team: 'VC Nirgendwo H2' }])
  })

  it('a side the match on this device already has players for counts as there', async () => {
    const id = await deviceMatch940003()
    const match = await db.matches.get(id)
    await db.players.add({ teamId: match.awayTeamId, number: 5, name: 'Player', createdAt: '2026-11-28T09:00:00Z' })
    const { record } = await prepareForOffline({ userId: 'u1', access: scorer, now })
    expect(record.items.rosters).toMatchObject({ state: 'ok', have: 4, filled: 1, missing: [] })
  })

  it('a second tap asks for today\'s games and rosters again, the fresh saved teams and licence lists not', async () => {
    // (the saved teams' own freshness reads the clock)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    await prepareForOffline({ userId: 'u1', access: scorer, now })
    vi.setSystemTime(new Date(NOW.getTime() + 5 * 60 * 1000))
    const later = () => new Date(NOW.getTime() + 5 * 60 * 1000)
    const { record } = await prepareForOffline({ userId: 'u1', access: scorer, now: later })
    vi.useRealTimers()
    expect(fetchTodayGames).toHaveBeenCalledTimes(2)
    expect(fetchGameRosters).toHaveBeenCalledTimes(2)
    expect(savedTeamsApi.fetchBundle).toHaveBeenCalledTimes(1)
    expect(fetchClubLicences).toHaveBeenCalledTimes(1)
    expect(record.items.savedTeams).toMatchObject({ state: 'ok', count: 4 })
    expect(record.items.clubLists).toMatchObject({ state: 'ok', people: 2 })
  })

  it('Cancel: stops at once, keeps what came before, writes no record', async () => {
    const controller = new AbortController()
    const res = await prepareForOffline({
      userId: 'u1',
      access: scorer,
      now,
      signal: controller.signal,
      onProgress: ({ item, result }) => { if (item === 'savedTeams' && !result) controller.abort() }
    })
    expect(res.cancelled).toBe(true)
    expect(res.record).toBeNull()
    expect(res.results.savedTeams.state).toBe('cancelled')
    expect(readOfflinePrep('u1', DAY)).toBeNull()
    // what came before stays: today's games and the rosters
    expect(localStorage.getItem(TODAY_GAMES_CACHE_KEY)).toContain('940001')
    expect(await db.game_rosters.count()).toBe(3)
    // what was cancelled is not stored, the rest not asked
    expect(await db.saved_teams.count()).toBe(0)
    expect(fetchClubLicences).not.toHaveBeenCalled()
    expect(warmUpOcrFiles).not.toHaveBeenCalled()
  })

  it('the server not reached: the list from earlier today, rosters not loaded, never "Ready"', async () => {
    cacheTodayGames('u1', TODAY)
    fetchTodayGames.mockResolvedValue(offline())
    fetchGameRosters.mockResolvedValue(offline())
    savedTeamsApi.fetchBundle.mockResolvedValue(offline())
    fetchClubLicences.mockResolvedValue(offline())
    const { record } = await prepareForOffline({ userId: 'u1', access: scorer, now })
    expect(record.ready).toBe(false)
    expect(record.items.games).toMatchObject({ state: 'failed', reason: 'offline', fromCopy: true, count: 3 })
    expect(record.items.rosters).toMatchObject({ state: 'failed', reason: 'offline' })
    expect(record.items.savedTeams).toMatchObject({ state: 'failed', reason: 'offline' })
    expect(record.items.clubLists).toMatchObject({ state: 'failed', reason: 'offline' })
    // Match setup does not say "from the copy prepared at" for rosters it never got
    expect(record.games).toEqual([])
  })

  it('no game today: nothing to ask for the rosters, still ready', async () => {
    fetchTodayGames.mockResolvedValue(ok({ day: DAY, clubs: ['VBC Musterdorf'], games: [] }))
    const { record } = await prepareForOffline({ userId: 'u1', access: scorer, now })
    expect(fetchGameRosters).not.toHaveBeenCalled()
    expect(record.items.rosters).toMatchObject({ state: 'ok', expected: 0 })
    expect(record.ready).toBe(true)
  })

  it('only for an account that scores: a pending one asks nothing', async () => {
    const res = await prepareForOffline({ userId: 'u1', access: accessFromRoles([]), now })
    expect(res.record).toBeNull()
    expect(fetchTodayGames).not.toHaveBeenCalled()
    expect(localStorage.getItem(OFFLINE_PREP_KEY)).toBeNull()
  })
})

describe('the items on their own', () => {
  it('the games to prepare: not closed, not another account\'s, with a game number', () => {
    const list = { games: [game('1', 'A', 'B'), game('2', 'A', 'B', { claim: { mine: true, closed: true } }), game('3', 'A', 'B', { claim: { mine: false, closed: false } }), game('x', 'A', 'B'), game('4', 'A', 'B', { claim: { mine: true, closed: false } })] }
    expect(gamesToPrepare(list).map((g) => g.game_number)).toEqual(['1', '4'])
    expect(gamesToPrepare(null)).toEqual([])
  })

  it('the app: part of a native app, served by the hall\'s server, kept by the service worker, or not', async () => {
    const sw = (controller) => ({ controller, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    expect(await appCacheState({ win: { __TAURI_INTERNALS__: { invoke () {} } }, nav: { serviceWorker: sw({}) } })).toEqual({ state: 'na', reason: 'native' })
    expect(await appCacheState({ win: {}, nav: { serviceWorker: sw({}) }, localServer: () => true })).toEqual({ state: 'na', reason: 'local' })
    expect(await appCacheState({ win: {}, nav: {}, localServer: () => false })).toEqual({ state: 'failed', reason: 'noWorker' })
    expect(await appCacheState({ win: {}, nav: { serviceWorker: sw({}) }, localServer: () => false, persist: null })).toEqual({ state: 'ok' })
    // a first visit: the worker installs and takes over (or does not in time)
    const first = sw(null)
    first.addEventListener.mockImplementation((ev, fn) => { if (ev === 'controllerchange') setTimeout(() => { first.controller = {}; fn() }, 5) })
    expect(await appCacheState({ win: {}, nav: { serviceWorker: first }, localServer: () => false, persist: null, timeoutMs: 1000 })).toEqual({ state: 'ok' })
    expect(await appCacheState({ win: {}, nav: { serviceWorker: sw(null) }, localServer: () => false, persist: null, timeoutMs: 10 })).toEqual({ state: 'failed', reason: 'notReady' })
  })

  it('the photo files: part of a native app; loaded (or found in the cache) on the web; not without a service worker', async () => {
    const warmUp = vi.fn(async () => 'cached')
    expect(await photoFilesState({ blocker: () => 'native', warmUp })).toEqual({ state: 'na', reason: 'native' })
    expect(await photoFilesState({ blocker: () => 'no-service-worker', warmUp })).toEqual({ state: 'failed', reason: 'noWorker' })
    expect(warmUp).not.toHaveBeenCalled()
    // asked for: also once "done" (the cache is checked again) or with Data Saver on
    expect(await photoFilesState({ blocker: () => 'done', warmUp })).toEqual({ state: 'ok' })
    expect(await photoFilesState({ blocker: () => 'save-data', warmUp: async () => 'failed' })).toEqual({ state: 'failed', reason: 'failed' })
    expect(await photoFilesState({ blocker: () => null, warmUp: async () => 'cancelled' })).toEqual({ state: 'cancelled' })
  })
})
