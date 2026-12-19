// "Prepare for offline" (owner 28.11.2026): "Ready for offline" = the tools a
// new match needs with no connection are on the device (the app, the
// scoresheet PDF, the PDF import, the photo reading); today's games, rosters,
// saved teams and licence lists are refreshed by the same run as extras,
// never counted. Against the real app database (Dexie 4 on fake-indexeddb);
// the server and the caches are mocked. Made-up clubs, teams and people.
import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest'

vi.mock('../accountApi', async (orig) => ({
  ...(await orig()),
  fetchTodayGames: vi.fn(),
  refreshSponsorRegions: vi.fn(async () => ({ data: { yes: ['SVRI'] }, error: null, status: 200 })),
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
import { fetchClubLicences, fetchGameRosters, fetchTodayGames, refreshSponsorRegions, savedTeamsApi } from '../accountApi'
import { fetchPendingRoster } from '../../utils/remoteRoster'
import { warmUpBlocker, warmUpOcrFiles } from '../../utils/rosterPhoto/ocrWarmup'
import { accessFromRoles } from '../access'
import { cacheTodayGames, TODAY_GAMES_CACHE_KEY } from '../todayGamesCache'
import { OFFLINE_PREP_KEY, preparedGame, readOfflinePrep } from '../offlinePrep'
import { resetClubPlayersThrottle } from '../../db/clubPlayers'
import { GUEST_PREP_ID, PREP_EXTRAS, PREP_ITEMS, PREP_TOOLS, appCacheState, filesOfHtml, gamesToPrepare, htmlFilesCached, pdfImportState, photoFilesState, prepareForOffline, scoresheetState, waitForInstalled } from '../prepareOffline'

const scorer = accessFromRoles(['scorer'])
// the app, the scoresheet and the PDF import on the device (their own tests below); the photo files through ocrWarmup (mocked)
const toolOk = vi.fn(async () => ({ state: 'ok' }))
const TOOLS = { app: toolOk, scoresheet: toolOk, pdfImport: toolOk }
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
  it('one tap: the tools first (app, scoresheet, PDF import, photo files), then today\'s games, their rosters (sent and uploaded), saved teams, licence lists: Ready for offline', async () => {
    await deviceMatch940003()
    fetchPendingRoster.mockImplementation(async (_from, seedKey, side) => ({ roster: seedKey === 'match_940003' && side === 'away' ? UPLOAD : null, error: null }))
    const seen = []
    const { cancelled, record } = await prepareForOffline({ userId: 'u1', access: scorer, now, onProgress: (p) => seen.push(p), tools: TOOLS })

    expect(cancelled).toBe(false)
    expect(record.ready).toBe(true)
    expect(record.items.games).toMatchObject({ state: 'ok', count: 3, clubs: 1 })
    expect(record.items.rosters).toMatchObject({ state: 'ok', have: 4, expected: 4, sent: 3, uploads: 1, newUploads: 1, missing: [] })
    expect(record.items.savedTeams).toMatchObject({ state: 'ok', count: 4 })
    expect(record.items.clubLists).toMatchObject({ state: 'ok', clubs: 1, people: 2 })
    expect(record.items.app).toEqual({ state: 'ok' })
    expect(record.items.scoresheet).toEqual({ state: 'ok' })
    expect(record.items.pdfImport).toEqual({ state: 'ok' })
    expect(record.items.photo).toEqual({ state: 'ok' })
    expect(toolOk).toHaveBeenCalledTimes(3)
    // the games another account started are not asked for
    expect(fetchGameRosters).toHaveBeenCalledWith(expect.objectContaining({ games: ['940001', '940003'] }))
    expect(record.games).toEqual(['940001', '940003'])
    // each item reported as it started and as it ended, in order (the tools first), with the photo files counted
    expect(PREP_ITEMS).toEqual([...PREP_TOOLS, ...PREP_EXTRAS])
    expect(PREP_TOOLS).toEqual(['app', 'scoresheet', 'pdfImport', 'photo'])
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

  it('a roster not sent yet is named ("Away roster of game 940003"), as information: still Ready for offline', async () => {
    await deviceMatch940003()
    const { record } = await prepareForOffline({ userId: 'u1', access: scorer, now, tools: TOOLS })
    expect(record.ready).toBe(true)
    expect(record.items.rosters).toMatchObject({ state: 'ok', have: 3, expected: 4 })
    expect(record.items.rosters.missing).toEqual([{ game: '940003', side: 'away', team: 'VC Nirgendwo H2' }])
  })

  it('a guest (no account) prepares the tools only: the account extras are not asked for', async () => {
    const asked = vi.fn(async () => ({ data: { games: [] } }))
    fetchTodayGames.mockImplementation(asked)
    const { cancelled, record } = await prepareForOffline({ userId: null, access: null, now, tools: TOOLS })
    expect(cancelled).toBe(false)
    expect(asked).not.toHaveBeenCalled()
    expect(record.userId).toBe(GUEST_PREP_ID)
    expect(record.ready).toBe(true)
    for (const item of ['games', 'rosters', 'savedTeams', 'clubLists']) expect(record.items[item]?.state).toBe('na')
    expect(readOfflinePrep(GUEST_PREP_ID, DAY)?.ready).toBe(true)
    // db/069: the regions asking "Sponsors on clothing" (public, no account), kept for offline
    expect(refreshSponsorRegions).toHaveBeenCalled()
  })

  it('a tool not on the device: not ready, whatever the extras say', async () => {
    const { record } = await prepareForOffline({ userId: 'u1', access: scorer, now, tools: { ...TOOLS, scoresheet: async () => ({ state: 'failed', reason: 'notReady' }) } })
    expect(record.ready).toBe(false)
    expect(record.items.scoresheet).toEqual({ state: 'failed', reason: 'notReady' })
    expect(record.items.games.state).toBe('ok')
    // a tool that throws counts as failed, the run goes on
    const thrown = await prepareForOffline({ userId: 'u1', access: scorer, now, tools: { ...TOOLS, pdfImport: async () => { throw new Error('boom') } } })
    expect(thrown.record.items.pdfImport).toEqual({ state: 'failed', reason: 'failed' })
    expect(thrown.record.ready).toBe(false)
    expect(thrown.record.items.clubLists.state).toBe('ok')
  })

  it('the guides (and videos when switched on) last, in the app\'s language, their files counted; never in the verdict', async () => {
    const seen = []
    const helpFiles = vi.fn(async ({ onProgress }) => {
      onProgress?.(1, 5)
      onProgress?.(5, 5)
      return { state: 'ok', guides: 5, videos: 0, bytes: 2600000, videosOn: false }
    })
    const { record } = await prepareForOffline({ userId: 'u1', access: scorer, now, lang: 'fr', onProgress: (p) => seen.push(p), tools: { ...TOOLS, helpFiles } })
    expect(helpFiles).toHaveBeenCalledWith(expect.objectContaining({ lang: 'fr' }))
    expect(PREP_EXTRAS[PREP_EXTRAS.length - 1]).toBe('helpFiles')
    expect(seen.filter((p) => !p.result && !p.files).map((p) => p.item).slice(-2)).toEqual(['clubLists', 'helpFiles'])
    expect(seen.filter((p) => p.item === 'helpFiles' && p.files).map((p) => p.files)).toEqual([{ done: 1, total: 5 }, { done: 5, total: 5 }])
    expect(record.items.helpFiles).toMatchObject({ state: 'ok', guides: 5 })
    expect(record.ready).toBe(true)
    // not saved, or thrown: an extra, still ready
    for (const fn of [async () => ({ state: 'failed', reason: 'offline', guides: 0, videos: 0, bytes: 0 }), async () => { throw new Error('boom') }]) {
      const r = await prepareForOffline({ userId: 'u1', access: scorer, now, tools: { ...TOOLS, helpFiles: fn } })
      expect(r.record.items.helpFiles.state).toBe('failed')
      expect(r.record.ready).toBe(true)
    }
    // without Cache Storage (jsdom): the real step says so, nothing asked
    const plain = await prepareForOffline({ userId: 'u1', access: scorer, now, tools: TOOLS })
    expect(plain.record.items.helpFiles).toMatchObject({ state: 'na', reason: 'noStore' })
  })

  it('a side the match on this device already has players for counts as there', async () => {
    const id = await deviceMatch940003()
    const match = await db.matches.get(id)
    await db.players.add({ teamId: match.awayTeamId, number: 5, name: 'Player', createdAt: '2026-11-28T09:00:00Z' })
    const { record } = await prepareForOffline({ userId: 'u1', access: scorer, now, tools: TOOLS })
    expect(record.items.rosters).toMatchObject({ state: 'ok', have: 4, filled: 1, missing: [] })
  })

  it('a second tap asks for today\'s games and rosters again, the fresh saved teams and licence lists not', async () => {
    // (the saved teams' own freshness reads the clock)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    await prepareForOffline({ userId: 'u1', access: scorer, now, tools: TOOLS })
    vi.setSystemTime(new Date(NOW.getTime() + 5 * 60 * 1000))
    const later = () => new Date(NOW.getTime() + 5 * 60 * 1000)
    const { record } = await prepareForOffline({ userId: 'u1', access: scorer, now: later, tools: TOOLS })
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
      tools: TOOLS,
      onProgress: ({ item, result }) => { if (item === 'savedTeams' && !result) controller.abort() }
    })
    expect(res.cancelled).toBe(true)
    expect(res.record).toBeNull()
    expect(res.results.savedTeams.state).toBe('cancelled')
    expect(readOfflinePrep('u1', DAY)).toBeNull()
    // what came before stays: the tools, today's games and the rosters
    expect(res.results.photo.state).toBe('ok')
    expect(localStorage.getItem(TODAY_GAMES_CACHE_KEY)).toContain('940001')
    expect(await db.game_rosters.count()).toBe(3)
    // what was cancelled is not stored, the rest not asked
    expect(await db.saved_teams.count()).toBe(0)
    expect(fetchClubLicences).not.toHaveBeenCalled()
  })

  it('Cancel during a tool: the extras are not asked', async () => {
    const controller = new AbortController()
    const res = await prepareForOffline({
      userId: 'u1',
      access: scorer,
      now,
      signal: controller.signal,
      tools: { ...TOOLS, scoresheet: async () => { controller.abort(); return { state: 'cancelled' } } }
    })
    expect(res.cancelled).toBe(true)
    expect(res.results.app.state).toBe('ok')
    expect(res.results.scoresheet.state).toBe('cancelled')
    expect(fetchTodayGames).not.toHaveBeenCalled()
    expect(warmUpOcrFiles).not.toHaveBeenCalled()
    expect(readOfflinePrep('u1', DAY)).toBeNull()
  })

  it('the server not reached: the list from earlier today, rosters not loaded; the tools on the device: still "Ready"', async () => {
    cacheTodayGames('u1', TODAY)
    fetchTodayGames.mockResolvedValue(offline())
    fetchGameRosters.mockResolvedValue(offline())
    savedTeamsApi.fetchBundle.mockResolvedValue(offline())
    fetchClubLicences.mockResolvedValue(offline())
    const { record } = await prepareForOffline({ userId: 'u1', access: scorer, now, tools: TOOLS })
    expect(record.ready).toBe(true)
    expect(record.items.games).toMatchObject({ state: 'failed', reason: 'offline', fromCopy: true, count: 3 })
    expect(record.items.rosters).toMatchObject({ state: 'failed', reason: 'offline' })
    expect(record.items.savedTeams).toMatchObject({ state: 'failed', reason: 'offline' })
    expect(record.items.clubLists).toMatchObject({ state: 'failed', reason: 'offline' })
    // Match setup does not say "from the copy prepared at" for rosters it never got
    expect(record.games).toEqual([])
  })

  it('no game today: nothing to ask for the rosters, still ready', async () => {
    fetchTodayGames.mockResolvedValue(ok({ day: DAY, clubs: ['VBC Musterdorf'], games: [] }))
    const { record } = await prepareForOffline({ userId: 'u1', access: scorer, now, tools: TOOLS })
    expect(fetchGameRosters).not.toHaveBeenCalled()
    expect(record.items.rosters).toMatchObject({ state: 'ok', expected: 0 })
    expect(record.ready).toBe(true)
  })

  it('only for an account that scores: a pending one asks nothing', async () => {
    const res = await prepareForOffline({ userId: 'u1', access: accessFromRoles([]), now, tools: TOOLS })
    expect(res.record).toBeNull()
    expect(fetchTodayGames).not.toHaveBeenCalled()
    expect(toolOk).not.toHaveBeenCalled()
    expect(localStorage.getItem(OFFLINE_PREP_KEY)).toBeNull()
  })
})

describe('the items on their own', () => {
  it('the games to prepare: not closed, not another account\'s, with a game number', () => {
    const list = { games: [game('1', 'A', 'B'), game('2', 'A', 'B', { claim: { mine: true, closed: true } }), game('3', 'A', 'B', { claim: { mine: false, closed: false } }), game('x', 'A', 'B'), game('4', 'A', 'B', { claim: { mine: true, closed: false } })] }
    expect(gamesToPrepare(list).map((g) => g.game_number)).toEqual(['1', '4'])
    expect(gamesToPrepare(null)).toEqual([])
  })

  // a page of the build with its files, and the device's caches (what the service workers hold)
  const ORIGIN = 'https://app.example.org'
  const WIN = { location: { href: `${ORIGIN}/` } }
  const page = (dir) => `<!doctype html><html><head>
    <link rel="manifest" href="${dir}manifest.webmanifest"><link rel="icon" href="${dir}favicon.svg">
    <script type="module" crossorigin src="${dir}assets/index-abc.js"></script>
    <link rel="modulepreload" crossorigin href="${dir}assets/react-vendor-def.js">
    <link rel="stylesheet" crossorigin href="${dir}assets/index-ghi.css">
    <script id="vite-plugin-pwa:register-sw" src="${dir}registerSW.js"></script>
    <script src="https://cdn.example.net/other.js"></script></head><body></body></html>`
  const filesOf = (dir) => [`${dir}index.html`, `${dir}assets/index-abc.js`, `${dir}assets/react-vendor-def.js`, `${dir}assets/index-ghi.css`, `${dir}registerSW.js`]
  const fakeCaches = (paths = []) => {
    const held = new Set(paths.map((p) => `${ORIGIN}${p}`))
    return {
      held,
      add: (ps) => ps.forEach((p) => held.add(`${ORIGIN}${p}`)),
      match: vi.fn(async (url, opts) => {
        const key = opts?.ignoreSearch ? String(url).replace(/[?#].*$/, '') : String(url)
        if (!held.has(key)) return undefined
        return { text: async () => page(key.endsWith('/scoresheet/index.html') ? '/scoresheet/' : '/') }
      })
    }
  }
  const sw = (controller, extra = {}) => ({ controller, addEventListener: vi.fn(), removeEventListener: vi.fn(), ...extra })

  it('the files a page loads: its scripts, module preloads and stylesheets, from its own origin', () => {
    expect(filesOfHtml(page('/'), `${ORIGIN}/index.html`)).toEqual([
      `${ORIGIN}/assets/index-abc.js`, `${ORIGIN}/registerSW.js`, `${ORIGIN}/assets/react-vendor-def.js`, `${ORIGIN}/assets/index-ghi.css`
    ])
    expect(filesOfHtml('', `${ORIGIN}/index.html`)).toEqual([])
  })

  it('a page with its files in the cache, or what is missing (read from the cache only)', async () => {
    expect(await htmlFilesCached(`${ORIGIN}/index.html`, { cachesApi: fakeCaches(filesOf('/')) })).toEqual({ ok: true, total: 5, missing: [] })
    const partly = fakeCaches(filesOf('/').filter((f) => !f.endsWith('.css')))
    expect(await htmlFilesCached(`${ORIGIN}/index.html`, { cachesApi: partly })).toEqual({ ok: false, total: 5, missing: [`${ORIGIN}/assets/index-ghi.css`] })
    expect(await htmlFilesCached(`${ORIGIN}/index.html`, { cachesApi: fakeCaches([]) })).toMatchObject({ ok: false, missing: [`${ORIGIN}/index.html`] })
    expect(await htmlFilesCached(`${ORIGIN}/index.html`, { cachesApi: null })).toMatchObject({ ok: false })
  })

  it('the app: part of a native app, served by the hall\'s server, kept by the service worker with its files, or not', async () => {
    const all = fakeCaches(filesOf('/'))
    const web = { win: WIN, localServer: () => false, persist: null }
    expect(await appCacheState({ win: { __TAURI_INTERNALS__: { invoke () {} } }, nav: { serviceWorker: sw({}) } })).toEqual({ state: 'na', reason: 'native' })
    expect(await appCacheState({ win: WIN, nav: { serviceWorker: sw({}) }, cachesApi: all, localServer: () => true })).toEqual({ state: 'na', reason: 'local' })
    expect(await appCacheState({ ...web, nav: {}, cachesApi: all })).toEqual({ state: 'failed', reason: 'noWorker' })
    expect(await appCacheState({ ...web, nav: { serviceWorker: sw({}) }, cachesApi: null })).toEqual({ state: 'failed', reason: 'noWorker' })
    expect(await appCacheState({ ...web, nav: { serviceWorker: sw({}) }, cachesApi: all })).toEqual({ state: 'ok', files: 5 })
    // a worker in charge whose cache lost the page's files: not ready
    expect(await appCacheState({ ...web, nav: { serviceWorker: sw({}) }, cachesApi: fakeCaches(['/index.html']) })).toEqual({ state: 'failed', reason: 'notReady' })
    // a first visit: the worker installs and takes over (or does not in time)
    const first = sw(null)
    first.addEventListener.mockImplementation((ev, fn) => { if (ev === 'controllerchange') setTimeout(() => { first.controller = {}; fn() }, 5) })
    expect(await appCacheState({ ...web, nav: { serviceWorker: first }, cachesApi: all, timeoutMs: 1000 })).toEqual({ state: 'ok', files: 5 })
    expect(await appCacheState({ ...web, nav: { serviceWorker: sw(null) }, cachesApi: all, timeoutMs: 10 })).toEqual({ state: 'failed', reason: 'notReady' })
  })

  describe('the scoresheet PDF (the page /scoresheet/ makes it at the match end)', () => {
    const SCOPE = `${ORIGIN}/scoresheet/`
    // a registration whose worker installs (its precache arrives) after a moment
    const installingReg = (cachesApi, { fail = false } = {}) => {
      const reg = { scope: SCOPE, installing: {}, waiting: null, active: null, update: vi.fn(async () => {}) }
      setTimeout(() => {
        reg.installing = null
        if (!fail) { cachesApi.add(filesOf('/scoresheet/')); reg.active = {} }
      }, 20)
      return reg
    }
    const web = { win: WIN, localServer: () => false }

    it('part of a native app or the hall\'s server; no service worker: not possible', async () => {
      expect(await scoresheetState({ win: { electronAPI: {} }, nav: {} })).toEqual({ state: 'na', reason: 'native' })
      expect(await scoresheetState({ win: WIN, nav: {}, localServer: () => true })).toEqual({ state: 'na', reason: 'local' })
      expect(await scoresheetState({ ...web, nav: {}, cachesApi: fakeCaches() })).toEqual({ state: 'failed', reason: 'noWorker' })
    })

    it('one build for every page: in the app\'s own precache already, nothing installed', async () => {
      const cachesApi = fakeCaches([...filesOf('/'), ...filesOf('/scoresheet/')])
      const register = vi.fn()
      const rootReg = { scope: `${ORIGIN}/`, installing: null, active: {}, update: vi.fn() }
      const res = await scoresheetState({ ...web, cachesApi, nav: { serviceWorker: sw({}, { register, getRegistration: vi.fn(async () => rootReg) }) } })
      expect(res).toEqual({ state: 'ok' })
      expect(register).not.toHaveBeenCalled()
      expect(rootReg.update).not.toHaveBeenCalled()
    })

    it('app.openvolley.app (its own build and worker), never opened online: its worker is installed and waited for', async () => {
      const cachesApi = fakeCaches(filesOf('/'))
      const register = vi.fn(async () => installingReg(cachesApi))
      const res = await scoresheetState({ ...web, cachesApi, nav: { serviceWorker: sw({}, { register, getRegistration: vi.fn(async () => ({ scope: `${ORIGIN}/` })) }) } })
      expect(register).toHaveBeenCalledWith(`${SCOPE}sw.js`, { scope: SCOPE })
      expect(res).toEqual({ state: 'ok' })
      expect(cachesApi.held.has(`${SCOPE}index.html`)).toBe(true)
    })

    it('its worker there already: brought to today\'s release (update), then checked', async () => {
      const cachesApi = fakeCaches([...filesOf('/'), ...filesOf('/scoresheet/')])
      const own = { scope: SCOPE, installing: null, waiting: null, active: {}, update: vi.fn(async () => {}) }
      const register = vi.fn()
      expect(await scoresheetState({ ...web, cachesApi, nav: { serviceWorker: sw({}, { register, getRegistration: vi.fn(async () => own) }) } })).toEqual({ state: 'ok' })
      expect(own.update).toHaveBeenCalled()
      expect(register).not.toHaveBeenCalled()
      // not reached (offline): the installed one stays and counts, marked stale (Match setup's warm-up tries again)
      own.update.mockRejectedValue(new Error('offline'))
      expect(await scoresheetState({ ...web, cachesApi, nav: { serviceWorker: sw({}, { register, getRegistration: vi.fn(async () => own) }) } })).toEqual({ state: 'ok', stale: true })
    })

    it('the install fails, or the worker cannot be registered: not ready', async () => {
      const cachesApi = fakeCaches(filesOf('/'))
      const failing = vi.fn(async () => installingReg(cachesApi, { fail: true }))
      expect(await scoresheetState({ ...web, cachesApi, timeoutMs: 5000, nav: { serviceWorker: sw({}, { register: failing, getRegistration: vi.fn(async () => null) }) } })).toEqual({ state: 'failed', reason: 'notReady' })
      const refused = vi.fn(async () => { throw new Error('404') })
      expect(await scoresheetState({ ...web, cachesApi, nav: { serviceWorker: sw({}, { register: refused, getRegistration: vi.fn(async () => null) }) } })).toEqual({ state: 'failed', reason: 'notReady' })
    })

    it('Cancel while its worker installs', async () => {
      const cachesApi = fakeCaches(filesOf('/'))
      const controller = new AbortController()
      const register = vi.fn(async () => { setTimeout(() => controller.abort(), 5); return { scope: SCOPE, installing: {}, active: null, waiting: null } })
      expect(await scoresheetState({ ...web, cachesApi, signal: controller.signal, nav: { serviceWorker: sw({}, { register, getRegistration: vi.fn(async () => null) }) } })).toEqual({ state: 'cancelled' })
    })

    it('waiting for an install: done, failed, or out of time', async () => {
      expect(await waitForInstalled({ installing: null, active: {} }, 1000)).toBe(true)
      expect(await waitForInstalled({ installing: null, waiting: {}, active: null }, 1000)).toBe(true)
      expect(await waitForInstalled({ installing: {}, active: null }, 30, undefined, 5)).toBe(false)
    })
  })

  describe('the PDF import', () => {
    const WORKER = '/assets/pdf.worker.min-abc.mjs'
    const web = { win: WIN, localServer: () => false, load: async () => ({ workerUrl: WORKER }) }

    it('part of a native app or the hall\'s server; no service worker in charge: not possible', async () => {
      expect(await pdfImportState({ win: { __TAURI_INTERNALS__: {} }, nav: {} })).toEqual({ state: 'na', reason: 'native' })
      expect(await pdfImportState({ ...web, localServer: () => true, nav: {} })).toEqual({ state: 'na', reason: 'local' })
      expect(await pdfImportState({ ...web, nav: { serviceWorker: sw(null) }, cachesApi: fakeCaches() })).toEqual({ state: 'failed', reason: 'noWorker' })
    })

    it('the reader loaded and its worker in the cache: ready, nothing fetched', async () => {
      const load = vi.fn(async () => ({ workerUrl: WORKER }))
      const fetchFn = vi.fn()
      expect(await pdfImportState({ ...web, load, fetchFn, nav: { serviceWorker: sw({}) }, cachesApi: fakeCaches([WORKER]) })).toEqual({ state: 'ok' })
      expect(load).toHaveBeenCalled()
      expect(fetchFn).not.toHaveBeenCalled()
    })

    it('its worker not in the cache: fetched through the service worker, which keeps it', async () => {
      const cachesApi = fakeCaches()
      const fetchFn = vi.fn(async () => { cachesApi.add([WORKER]); return { ok: true, blob: async () => new Blob(['x']) } })
      expect(await pdfImportState({ ...web, fetchFn, nav: { serviceWorker: sw({}) }, cachesApi })).toEqual({ state: 'ok' })
      expect(fetchFn).toHaveBeenCalledWith(`${ORIGIN}${WORKER}`, expect.objectContaining({ credentials: 'same-origin' }))
    })

    it('the reader not loading, or its worker not arriving: not ready', async () => {
      expect(await pdfImportState({ ...web, load: async () => { throw new Error('chunk') }, nav: { serviceWorker: sw({}) }, cachesApi: fakeCaches() })).toEqual({ state: 'failed', reason: 'failed' })
      expect(await pdfImportState({ ...web, fetchFn: async () => ({ ok: false, status: 404 }), nav: { serviceWorker: sw({}) }, cachesApi: fakeCaches() })).toEqual({ state: 'failed', reason: 'failed' })
      // fetched but not kept (no worker route): not ready either
      expect(await pdfImportState({ ...web, fetchFn: async () => ({ ok: true, blob: async () => new Blob(['x']) }), nav: { serviceWorker: sw({}) }, cachesApi: fakeCaches() })).toEqual({ state: 'failed', reason: 'failed' })
    })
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
