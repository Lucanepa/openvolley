/**
 * "Prepare for offline" (owner 28.11.2026): one tap while there is internet
 * fetches what today's matches need in a hall without it, then says per item
 * what the device now holds ("Ready for offline" or what is missing).
 *
 * Every item goes where the app keeps it anyway, so the screens that read it
 * offline need nothing new: today's games (lib/todayGamesCache.js), the
 * rosters teams sent ahead for those games (db/gameRosters.js) and, for a
 * game already set up on this device, the roster a team uploaded with the
 * upload PIN (the match's pending roster, as Match setup's Remote check
 * stores it), the saved teams (db/savedTeams.js), the clubs' licence lists
 * (db/clubPlayers.js), on the web the app itself (the service worker's
 * precache) and the photo reading's files (utils/rosterPhoto/ocrWarmup.js).
 * What it found is kept for the day (lib/offlinePrep.js), without personal
 * data.
 *
 * Light: today's games and the rosters are small answers and asked every
 * time (a team may send its roster minutes before); the saved teams and
 * licence lists only when the device's copy is older than
 * PREP_FRESH_MS; the photo reading's ~40 MB and the app's files only when
 * they are not on the device yet. Cancel (`signal`) stops between and inside
 * the downloads; what came before stays.
 */

import { fetchTodayGames } from './accountApi'
import { apiFrom } from './apiClient'
import { cacheTodayGames, readCachedTodayGames } from './todayGamesCache'
import { writeOfflinePrep, zurichToday } from './offlinePrep'
import { db, requestPersistentStorage } from '../db/db'
import { offeredSentRosters, refreshGameRosters, rosterSearchOutcome } from '../db/gameRosters'
import { getSavedTeams, getSavedTeamsMeta, refreshSavedTeams } from '../db/savedTeams'
import { refreshClubPlayers } from '../db/clubPlayers'
import { fetchPendingRoster } from '../utils/remoteRoster'
import { warmUpBlocker, warmUpOcrFiles } from '../utils/rosterPhoto/ocrWarmup'
import { isNativeApp, isServedFromLocalServer } from '../utils/backendConfig'
import { isDesktopApp } from '../diagnostics/popupForward'
import { matchGameNumber } from '../utils/deviceMatches'
import { isLocalOnly } from '../domain/matchKind'

/** The checklist's items, in the order they run. */
export const PREP_ITEMS = ['games', 'rosters', 'savedTeams', 'clubLists', 'app', 'photo']
// The saved teams and licence lists are not asked again while the device's copy is this fresh
export const PREP_FRESH_MS = 10 * 60 * 1000
// The first visit's service worker: how long the app's files may take to arrive
export const APP_CACHE_WAIT_MS = 30 * 1000
// GET /api/game-rosters?games= takes at most this many (backend MAX_GAMES_PER_READ)
const MAX_GAMES = 50
const SIDES = ['home', 'away']
const PENDING_FIELD = { home: 'pendingHomeRoster', away: 'pendingAwayRoster' }
const TEAM_FIELD = { home: 'homeTeamId', away: 'awayTeamId' }
const GAME_RE = /^[0-9]{1,12}$/

// Match setup's isSetupLocked, and a match closed on the server: its roster no longer takes an upload
const rosterLocked = (m) => m.coinTossConfirmed === true || m.approved === true ||
  ['live', 'ended', 'final', 'approved', 'closed'].includes(m.status)

const aborted = (signal) => !!signal?.aborted

/** The day's games this account may still set up: not closed, not taken by another account. */
export function gamesToPrepare(list) {
  return (Array.isArray(list?.games) ? list.games : [])
    .filter((g) => g && GAME_RE.test(String(g.game_number ?? '').trim()))
    .filter((g) => !(g.claim && (g.claim.closed || !g.claim.mine)))
    .slice(0, MAX_GAMES)
}

/**
 * The official matches on this device for these game numbers (the newest
 * copy of each), as Map(gameNumber -> match). Test, Easy, guest and Global
 * matches and finished ones are left out.
 */
export async function deviceMatchesFor(numbers) {
  const wanted = new Set(numbers.map(String))
  const out = new Map()
  if (!wanted.size) return out
  let rows = []
  try { rows = await db.matches.toArray() } catch { return out }
  for (const m of rows.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))) {
    const n = matchGameNumber(m)
    if (!n || !wanted.has(n) || isLocalOnly(m) || m.status === 'final') continue
    out.set(n, m)
  }
  return out
}

/**
 * For each game already set up on this device: the roster a team uploaded
 * with the upload PIN (the match's server row), stored on the match as
 * Match setup's Remote check does, so its card shows offline. A version
 * accepted or rejected here, or the one shown already, is left alone
 * (rosterSearchOutcome). Resolves the number of uploads stored.
 */
export async function keepUploadedRosters(matches, userId, { signal, fetchUpload = (seedKey, side) => fetchPendingRoster(apiFrom, seedKey, side) } = {}) {
  let stored = 0
  for (const m of matches.values()) {
    if (!m?.seed_key || rosterLocked(m)) continue
    for (const side of SIDES) {
      if (aborted(signal)) return stored
      let res = null
      try { res = await fetchUpload(m.seed_key, side) } catch { res = null }
      const remote = res && !res.error ? res.roster : null
      if (!remote) continue
      const current = (await db.matches.get(m.id).catch(() => null)) || m
      const outcome = rosterSearchOutcome({ side, remote, sentRows: [], match: current, userId, silent: true })
      if (outcome.kind === 'remote' && outcome.changed) {
        await db.matches.update(m.id, { [PENDING_FIELD[side]]: remote })
        stored++
      }
    }
  }
  return stored
}

/**
 * Which sides of `games` the device holds a roster for, offline: a roster
 * the team sent (db.game_rosters, this account's, not used here yet), an
 * upload waiting on the match, or the match's own roster already filled.
 * @returns {Promise<{ have: number, expected: number, sent: number, uploads: number, filled: number,
 *   missing: { game: string, side: 'home'|'away', team: string }[] }>}
 */
export async function rosterCoverage(games, userId, matches = new Map()) {
  const out = { have: 0, expected: 0, sent: 0, uploads: 0, filled: 0, missing: [] }
  for (const g of games) {
    const n = String(g.game_number).trim()
    const m = matches.get(n) || null
    let rows = []
    try { rows = (await db.game_rosters.where('gameNumber').equals(n).toArray()).filter((r) => r.userId === userId && !r.usedPending) } catch { rows = [] }
    const offered = m ? offeredSentRosters(rows, m, userId) : { home: rows.find((r) => r.side === 'home') || null, away: rows.find((r) => r.side === 'away') || null }
    for (const side of SIDES) {
      out.expected++
      if (offered[side]) { out.have++; out.sent++; continue }
      if (m?.[PENDING_FIELD[side]]) { out.have++; out.uploads++; continue }
      let players = 0
      if (m?.[TEAM_FIELD[side]] != null) {
        try { players = await db.players.where('teamId').equals(m[TEAM_FIELD[side]]).count() } catch { players = 0 }
      }
      if (players > 0) { out.have++; out.filled++; continue }
      out.missing.push({ game: n, side, team: (side === 'home' ? g.team_home : g.team_away) || '' })
    }
  }
  return out
}

/** A bundled app (Android, iOS, desktop): the app's and the photo reading's files come with it. */
export function isBundledApp(win = typeof window !== 'undefined' ? window : undefined) {
  if (!win) return false
  return isNativeApp() || isDesktopApp(win) || !!win.electronAPI || !!win.__TAURI_INTERNALS__
}

function waitForController(sw, timeoutMs, signal) {
  if (sw.controller) return Promise.resolve(true)
  return new Promise((resolve) => {
    const done = (v) => {
      clearTimeout(timer)
      sw.removeEventListener?.('controllerchange', onChange)
      signal?.removeEventListener?.('abort', onAbort)
      resolve(v)
    }
    const onChange = () => { if (sw.controller) done(true) }
    const onAbort = () => done(false)
    const timer = setTimeout(() => done(!!sw.controller), timeoutMs)
    sw.addEventListener?.('controllerchange', onChange)
    signal?.addEventListener?.('abort', onAbort)
  })
}

/**
 * The app itself for offline use. Bundled apps carry it ('na', 'native'); a
 * page from a venue's local server needs no internet ('na', 'local'). On the
 * web the service worker in charge of the page has every file of the build
 * (Workbox installs only once the whole precache is in): on a first visit it
 * is waited for (APP_CACHE_WAIT_MS). Also asks the browser to keep the
 * device's data (persistent storage).
 * @returns {Promise<{ state: 'ok'|'na'|'failed'|'cancelled', reason?: string }>}
 */
export async function appCacheState({
  win = typeof window !== 'undefined' ? window : undefined,
  nav = typeof navigator !== 'undefined' ? navigator : undefined,
  localServer = isServedFromLocalServer,
  persist = requestPersistentStorage,
  timeoutMs = APP_CACHE_WAIT_MS,
  signal
} = {}) {
  if (isBundledApp(win)) return { state: 'na', reason: 'native' }
  if (localServer()) return { state: 'na', reason: 'local' }
  const sw = nav?.serviceWorker
  if (!sw) return { state: 'failed', reason: 'noWorker' }
  try { await persist?.() } catch { /* the app still works */ }
  if (sw.controller) return { state: 'ok' }
  const ok = await waitForController(sw, timeoutMs, signal)
  if (aborted(signal)) return { state: 'cancelled' }
  return ok ? { state: 'ok' } : { state: 'failed', reason: 'notReady' }
}

/**
 * The photo reading's files (Match setup › Roster import › Photo) on the
 * web: loaded unless they are in the cache already. Bundled apps carry them.
 * @returns {Promise<{ state: 'ok'|'na'|'failed'|'cancelled', reason?: string }>}
 */
export async function photoFilesState({ signal, onProgress, blocker = warmUpBlocker, warmUp = warmUpOcrFiles } = {}) {
  const why = blocker()
  if (why === 'native') return { state: 'na', reason: 'native' }
  if (why === 'no-service-worker') return { state: 'failed', reason: 'noWorker' }
  if (why === 'offline') return { state: 'failed', reason: 'offline' }
  // asked for: also with Data Saver on or the page in the background, and checked again when "done"
  const r = await warmUp({ signal, onProgress })
  if (r === 'cached' || r === 'loaded') return { state: 'ok' }
  if (r === 'cancelled') return { state: 'cancelled' }
  return { state: 'failed', reason: 'failed' }
}

const cachedCount = async (userId) => (await getSavedTeams({ userId })).filter((t) => !t.competition?.archived).length

async function clubListsOnDevice(userId) {
  try {
    const rows = await db.club_players.where('userId').equals(userId).toArray()
    const newest = rows.reduce((max, r) => Math.max(max, Date.parse(r.fetchedAt || '') || 0), 0)
    return { clubs: rows.length, people: rows.reduce((n, r) => n + (r.people?.length || 0), 0), newest }
  } catch {
    return { clubs: 0, people: 0, newest: 0 }
  }
}

/**
 * Run every item and keep the record of the day. Never throws.
 * `onProgress({ item, result? , files? })`: an item starts (no result), a
 * photo file came (files: { done, total }), an item is done (result).
 * @param {{ userId: string, access: object, signal?: AbortSignal, onProgress?: Function, now?: () => Date }} opts
 * @returns {Promise<{ cancelled: boolean, record: object|null, results: object }>}
 */
export async function prepareForOffline({ userId, access, signal, onProgress, now = () => new Date() } = {}) {
  const results = {}
  const step = async (item, run) => {
    onProgress?.({ item })
    let result
    try { result = await run() } catch (e) {
      console.warn(`[prepareOffline] ${item}:`, e?.message || e)
      result = { state: 'failed', reason: 'failed' }
    }
    if (aborted(signal)) result = { ...result, state: 'cancelled' }
    results[item] = result
    onProgress?.({ item, result })
    return result
  }
  const cancelled = () => ({ cancelled: true, record: null, results })
  if (!userId || !access?.canScore || access.isPending) return { cancelled: false, record: null, results }
  const day = zurichToday(now())

  // 1. today's games, into their cache (the device's list of the day when the server is not reached)
  let list = null
  await step('games', async () => {
    const res = await fetchTodayGames({ timeoutMs: 8000, signal })
    if (!res?.error && res?.data) {
      cacheTodayGames(userId, res.data)
      list = res.data
      return { state: 'ok', count: (res.data.games || []).length, clubs: (res.data.clubs || []).length }
    }
    list = readCachedTodayGames(userId, day)
    return { state: 'failed', reason: res?.error?.network || res?.status === 0 ? 'offline' : 'failed', count: list ? (list.games || []).length : 0, fromCopy: !!list }
  })
  if (aborted(signal)) return cancelled()
  const games = gamesToPrepare(list)
  const numbers = games.map((g) => String(g.game_number).trim())

  // 2. the rosters of those games: sent ahead, and uploaded for a match on this device
  let rostersAsked = false
  await step('rosters', async () => {
    if (!access.canReadTeams) return { state: 'na' }
    let status = 'refreshed'
    if (numbers.length) status = await refreshGameRosters({ access, userId, games: numbers, timeoutMs: 10000, signal })
    if (status === 'cancelled' || aborted(signal)) return { state: 'cancelled' }
    const matches = await deviceMatchesFor(numbers)
    const uploads = status === 'refreshed' ? await keepUploadedRosters(matches, userId, { signal }) : 0
    if (aborted(signal)) return { state: 'cancelled' }
    const cover = await rosterCoverage(games, userId, await deviceMatchesFor(numbers))
    rostersAsked = status === 'refreshed'
    if (!rostersAsked) return { state: 'failed', reason: status === 'forbidden' ? 'forbidden' : status === 'offline' ? 'offline' : 'failed', ...cover, newUploads: 0 }
    return { state: cover.missing.length ? 'missing' : 'ok', ...cover, newUploads: uploads }
  })
  if (aborted(signal)) return cancelled()

  // 3. the saved teams ("Load saved team"), unless the device's copy is fresh
  await step('savedTeams', async () => {
    if (!access.canReadTeams) return { state: 'na' }
    const r = await refreshSavedTeams({ access, userId, signal })
    if (r.status === 'cancelled') return { state: 'cancelled' }
    if (r.status === 'forbidden' || r.status === 'skipped') return { state: 'na' }
    const meta = await getSavedTeamsMeta()
    const count = await cachedCount(userId)
    const fetchedAt = meta?.userId === userId ? meta.fetchedAt || null : null
    if (r.status === 'refreshed' || r.status === 'fresh') return { state: 'ok', count, fetchedAt }
    return { state: 'failed', reason: r.status === 'offline' ? 'offline' : 'failed', count, fetchedAt }
  })
  if (aborted(signal)) return cancelled()

  // 4. the clubs' licence lists ("Add from club"), unless the device's copy is fresh
  await step('clubLists', async () => {
    if (!access.canReadTeams) return { state: 'na' }
    const before = await clubListsOnDevice(userId)
    const fresh = before.clubs > 0 && now().getTime() - before.newest < PREP_FRESH_MS
    const r = fresh ? 'fresh' : await refreshClubPlayers({ access, userId, force: true, signal })
    if (r === 'cancelled') return { state: 'cancelled' }
    if (r === 'forbidden' || r === 'skipped') return { state: 'na' }
    const after = await clubListsOnDevice(userId)
    if (r === 'refreshed' || r === 'fresh') return { state: 'ok', clubs: after.clubs, people: after.people }
    return { state: 'failed', reason: r === 'offline' ? 'offline' : 'failed', clubs: after.clubs, people: after.people }
  })
  if (aborted(signal)) return cancelled()

  // 5. the app itself (web), then 6. the photo reading's files (web)
  await step('app', () => appCacheState({ signal }))
  if (aborted(signal)) return cancelled()
  await step('photo', () => photoFilesState({ signal, onProgress: (done, total) => onProgress?.({ item: 'photo', files: { done, total } }) }))
  if (aborted(signal)) return cancelled()

  const ready = PREP_ITEMS.every((k) => ['ok', 'na'].includes(results[k]?.state))
  const record = {
    userId,
    day,
    at: now().toISOString(),
    // the games whose rosters were asked for (Match setup's "from the copy prepared at")
    games: rostersAsked ? numbers : [],
    items: results,
    ready
  }
  writeOfflinePrep(record)
  return { cancelled: false, record, results }
}
