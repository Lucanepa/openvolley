/**
 * "Prepare for offline" (owner 28.11.2026): one tap while there is internet,
 * then a checklist says whether this device is "Ready for offline".
 *
 * Ready for offline (owner 28.11.2026, redefined the same day) = everything
 * needed to START AND SCORE A NEW MATCH with no connection is on the device:
 * the app's code, the PDF import (pdf.js and its worker), the photo
 * reading's files (Tesseract, the handwriting reader) and the match-end
 * scoresheet PDF. Rosters are not part of it: a scorer can still take a photo
 * of the list or type the match in. Only these tools (PREP_TOOLS) make the
 * verdict and "N things missing". In the Android, iOS and desktop apps they
 * are part of the app; on a venue's local server its own.
 *
 * The same tap also refreshes, as extras (PREP_EXTRAS, never counted, never a
 * "missing"): today's games (lib/todayGamesCache.js), the rosters teams sent
 * ahead for them (db/gameRosters.js) and, for a game already set up on this
 * device, the roster a team uploaded with the upload PIN (the match's pending
 * roster, as Match setup's Remote check stores it), the saved teams
 * (db/savedTeams.js), the clubs' licence lists (db/clubPlayers.js) and the
 * guides in the app's language, with the help videos when their switch is on
 * (lib/helpFiles.js, owner 28./29.11.2026). What it found is kept for the day
 * (lib/offlinePrep.js), without personal data.
 *
 * Light: the tools are checked in the cache first and loaded only when they
 * are not on the device (the photo reading's ~40 MB once per version); today's
 * games and the rosters are small answers and asked every time; the saved
 * teams and licence lists only when the device's copy is older than
 * PREP_FRESH_MS. Cancel (`signal`) stops between and inside the downloads;
 * what came before stays.
 */

import { fetchTodayGames, refreshSponsorRegions } from './accountApi'
import { apiFrom } from './apiClient'
import { cacheTodayGames, readCachedTodayGames } from './todayGamesCache'
import { writeOfflinePrep, zurichToday } from './offlinePrep'
import { db, requestPersistentStorage } from '../db/db'
import { offeredSentRosters, refreshGameRosters, rosterSearchOutcome } from '../db/gameRosters'
import { getSavedTeams, getSavedTeamsMeta, refreshSavedTeams } from '../db/savedTeams'
import { refreshClubPlayers } from '../db/clubPlayers'
import { fetchPendingRoster } from '../utils/remoteRoster'
import { warmUpBlocker, warmUpOcrFiles } from '../utils/rosterPhoto/ocrWarmup'
import { loadPdfReader } from '../utils/parseRosterPdf'
import { isNativeApp, isServedFromLocalServer } from '../utils/backendConfig'
import { isDesktopApp } from '../diagnostics/popupForward'
import { matchGameNumber } from '../utils/deviceMatches'
import { isLocalOnly } from '../domain/matchKind'
import { syncHelpFiles } from './helpFiles'

/** What a new match needs with no connection: the verdict ("Ready for offline", "N things missing"). */
export const PREP_TOOLS = ['app', 'scoresheet', 'pdfImport', 'photo']
/** Refreshed by the same tap, shown as "Also prepared": never counted, never missing. */
export const PREP_EXTRAS = ['games', 'rosters', 'savedTeams', 'clubLists', 'helpFiles']
/** The checklist's items, in the order they run. */
export const PREP_ITEMS = [...PREP_TOOLS, ...PREP_EXTRAS]

// The record's owner for a guest (no account): the device's tools are the same for everyone
export const GUEST_PREP_ID = 'guest'
// The saved teams and licence lists are not asked again while the device's copy is this fresh
export const PREP_FRESH_MS = 10 * 60 * 1000
// A service worker installing (the app's on a first visit, the scoresheet's): how long its files may take to arrive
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

/** A bundled app (Android, iOS, desktop): the app's code and every tool's files come with it. */
export function isBundledApp(win = typeof window !== 'undefined' ? window : undefined) {
  if (!win) return false
  return isNativeApp() || isDesktopApp(win) || !!win.electronAPI || !!win.__TAURI_INTERNALS__
}

const BASE = (() => { try { return import.meta.env?.BASE_URL || '/' } catch { return '/' } })()
const pageUrl = (win, path) => new URL(`${BASE}${path}`, win?.location?.href || 'http://localhost/').href

/**
 * The scripts, module preloads and stylesheets a page loads from its own
 * origin, as absolute addresses (what the service worker must hold for the
 * page to open with no connection).
 */
export function filesOfHtml(html, url) {
  const out = new Set()
  const origin = new URL(url).origin
  const add = (src) => {
    try {
      const abs = new URL(src, url)
      if (abs.origin === origin) out.add(abs.href.replace(/[?#].*$/, ''))
    } catch { /* not an address */ }
  }
  for (const m of String(html || '').matchAll(/<script\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi)) add(m[1])
  for (const m of String(html || '').matchAll(/<link\b[^>]*>/gi)) {
    if (!/\brel\s*=\s*["']?(?:stylesheet|modulepreload)\b/i.test(m[0])) continue
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(m[0])
    if (href) add(href[1])
  }
  return [...out]
}

/**
 * Whether a page and the files it loads are in the device's caches (the
 * service workers' precaches): { ok, total, missing }. Read from the cache
 * only, never from the network.
 */
export async function htmlFilesCached(url, { cachesApi = typeof caches !== 'undefined' ? caches : null } = {}) {
  if (!cachesApi) return { ok: false, total: 0, missing: [url] }
  const match = (u) => Promise.resolve(cachesApi.match(u, { ignoreSearch: true })).catch(() => undefined)
  const page = await match(url)
  if (!page) return { ok: false, total: 1, missing: [url] }
  let html = ''
  try { html = await page.text() } catch { return { ok: false, total: 1, missing: [url] } }
  const files = filesOfHtml(html, url)
  const missing = []
  for (const f of files) if (!(await match(f))) missing.push(f)
  return { ok: missing.length === 0, total: files.length + 1, missing }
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
 * A registration's worker done installing (Workbox installs only once its
 * whole precache is in): true once none installs and one is active or
 * waiting; false when the install failed, on Cancel or after `timeoutMs`.
 */
export function waitForInstalled(reg, timeoutMs, signal, pollMs = 100) {
  const t0 = Date.now()
  return new Promise((resolve) => {
    const check = () => {
      if (aborted(signal)) return resolve(false)
      if (!reg.installing && (reg.active || reg.waiting)) return resolve(true)
      // nothing installing and nothing installed: the install failed
      if (!reg.installing && Date.now() - t0 > 2000) return resolve(false)
      if (Date.now() - t0 > timeoutMs) return resolve(false)
      setTimeout(check, pollMs)
    }
    check()
  })
}

/**
 * The app's code for offline use. Bundled apps carry it ('na', 'native'); a
 * page from a venue's local server needs no internet ('na', 'local'). On the
 * web: the service worker in charge of the page (Workbox installs only once
 * the whole precache is in: every code chunk Match setup, the scoreboard and
 * the match end load later, the fonts, the images), on a first visit waited
 * for (APP_CACHE_WAIT_MS), and the page itself with its scripts and styles
 * checked in the cache. Also asks the browser to keep the device's data
 * (persistent storage).
 * @returns {Promise<{ state: 'ok'|'na'|'failed'|'cancelled', reason?: string }>}
 */
export async function appCacheState({
  win = typeof window !== 'undefined' ? window : undefined,
  nav = typeof navigator !== 'undefined' ? navigator : undefined,
  cachesApi = typeof caches !== 'undefined' ? caches : null,
  localServer = isServedFromLocalServer,
  persist = requestPersistentStorage,
  timeoutMs = APP_CACHE_WAIT_MS,
  signal
} = {}) {
  if (isBundledApp(win)) return { state: 'na', reason: 'native' }
  if (localServer()) return { state: 'na', reason: 'local' }
  const sw = nav?.serviceWorker
  if (!sw || !cachesApi) return { state: 'failed', reason: 'noWorker' }
  try { await persist?.() } catch { /* the app still works */ }
  const ok = sw.controller ? true : await waitForController(sw, timeoutMs, signal)
  if (aborted(signal)) return { state: 'cancelled' }
  if (!ok) return { state: 'failed', reason: 'notReady' }
  const files = await htmlFilesCached(pageUrl(win, 'index.html'), { cachesApi })
  return files.ok ? { state: 'ok', files: files.total } : { state: 'failed', reason: 'notReady' }
}

/**
 * The match-end scoresheet PDF: the scoresheet page (/scoresheet/, opened by
 * the match end, the scoreboard and Match setup) makes it on the device. On
 * app.openvolley.app it is a build of its own with its own service worker
 * (scripts/build-subdomains.js), installed only when the page was opened
 * with internet: so the match end's PDF failed offline on a device that never
 * made one online. Here its worker is installed (or brought to this release)
 * and waited for; a build with one worker for every page has it in the app's
 * precache. Checked in the cache: the page, its scripts and styles.
 * `stale`: its worker could not be brought to the release online (update()
 * not reached); the installed copy still counts.
 * @returns {Promise<{ state: 'ok'|'na'|'failed'|'cancelled', reason?: string, stale?: true }>}
 */
export async function scoresheetState({
  win = typeof window !== 'undefined' ? window : undefined,
  nav = typeof navigator !== 'undefined' ? navigator : undefined,
  cachesApi = typeof caches !== 'undefined' ? caches : null,
  localServer = isServedFromLocalServer,
  timeoutMs = APP_CACHE_WAIT_MS,
  signal
} = {}) {
  if (isBundledApp(win)) return { state: 'na', reason: 'native' }
  if (localServer()) return { state: 'na', reason: 'local' }
  const sw = nav?.serviceWorker
  if (!sw || !cachesApi) return { state: 'failed', reason: 'noWorker' }
  const scope = pageUrl(win, 'scoresheet/')
  const page = `${scope}index.html`
  let reg = null
  let stale = false
  try { reg = (await sw.getRegistration?.(scope)) || null } catch { reg = null }
  if (reg && reg.scope === scope) {
    // its own worker already: the release of today (a newer one installs now)
    try { await reg.update() } catch { stale = true /* not reached: the installed one stays */ }
  } else if (!(await htmlFilesCached(page, { cachesApi })).ok) {
    try {
      reg = await sw.register(`${scope}sw.js`, { scope })
    } catch {
      return aborted(signal) ? { state: 'cancelled' } : { state: 'failed', reason: 'notReady' }
    }
  }
  if (reg && reg.scope === scope) await waitForInstalled(reg, timeoutMs, signal)
  if (aborted(signal)) return { state: 'cancelled' }
  if (!(await htmlFilesCached(page, { cachesApi })).ok) return { state: 'failed', reason: 'notReady' }
  return stale ? { state: 'ok', stale: true } : { state: 'ok' }
}

/**
 * The PDF import (Match setup › Roster import › PDF): the reader this device
 * runs (pdf.js, modern or legacy build) loaded once, so the service worker
 * holds its code, and its worker checked in the cache (fetched into it when
 * not there).
 * @returns {Promise<{ state: 'ok'|'na'|'failed'|'cancelled', reason?: string }>}
 */
export async function pdfImportState({
  win = typeof window !== 'undefined' ? window : undefined,
  nav = typeof navigator !== 'undefined' ? navigator : undefined,
  cachesApi = typeof caches !== 'undefined' ? caches : null,
  localServer = isServedFromLocalServer,
  load = loadPdfReader,
  fetchFn = typeof fetch === 'function' ? fetch : null,
  signal
} = {}) {
  if (isBundledApp(win)) return { state: 'na', reason: 'native' }
  if (localServer()) return { state: 'na', reason: 'local' }
  if (!nav?.serviceWorker?.controller || !cachesApi) return { state: 'failed', reason: 'noWorker' }
  let worker
  try {
    worker = new URL((await load()).workerUrl, win?.location?.href || 'http://localhost/').href
  } catch {
    return aborted(signal) ? { state: 'cancelled' } : { state: 'failed', reason: 'failed' }
  }
  const cached = async () => !!(await Promise.resolve(cachesApi.match(worker, { ignoreSearch: true })).catch(() => undefined))
  if (!(await cached())) {
    try {
      // through the service worker, which keeps it (pwa-workbox.js STATIC_ASSETS_ROUTE)
      const res = await fetchFn(worker, { credentials: 'same-origin', ...(signal ? { signal } : {}) })
      if (!res?.ok) throw new Error(String(res?.status))
      await res.blob()
    } catch {
      return aborted(signal) ? { state: 'cancelled' } : { state: 'failed', reason: 'failed' }
    }
  }
  if (aborted(signal)) return { state: 'cancelled' }
  return (await cached()) ? { state: 'ok' } : { state: 'failed', reason: 'failed' }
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
 * photo file or a guide / video came (files: { done, total }), an item is
 * done (result). The tools first (PREP_TOOLS: the verdict), then the extras
 * (PREP_EXTRAS). `tools`: the tools' checks (and the guides' sync), replaced
 * in tests. `lang`: the guides' language (the app's).
 * @param {{ userId: string, access: object, signal?: AbortSignal, onProgress?: Function, now?: () => Date, tools?: object, lang?: string }} opts
 * @returns {Promise<{ cancelled: boolean, record: object|null, results: object }>}
 */
export async function prepareForOffline({ userId: accountId, access, signal, onProgress, now = () => new Date(), tools = {}, lang } = {}) {
  // a guest (no account) gets the tools only: the extras are the account's data
  const account = !!accountId
  const userId = accountId || GUEST_PREP_ID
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
  if (account && (!access?.canScore || access.isPending)) return { cancelled: false, record: null, results }
  const day = zurichToday(now())
  const check = { app: appCacheState, scoresheet: scoresheetState, pdfImport: pdfImportState, photo: photoFilesState, helpFiles: syncHelpFiles, ...tools }
  // db/069: the regions asking "Sponsors on clothing", kept for a schedule
  // pick with no connection (guests too; quiet: no row of its own)
  await refreshSponsorRegions({ timeoutMs: 4000, signal }).catch(() => {})
  if (aborted(signal)) return cancelled()

  // The tools a new match needs with no connection (web: checked in the
  // cache, loaded when not there; bundled apps carry them)
  // 1. the app's code, 2. the match-end scoresheet PDF, 3. the PDF import
  for (const item of ['app', 'scoresheet', 'pdfImport']) {
    await step(item, () => check[item]({ signal }))
    if (aborted(signal)) return cancelled()
  }
  // 4. the photo reading's files
  await step('photo', () => check.photo({ signal, onProgress: (done, total) => onProgress?.({ item: 'photo', files: { done, total } }) }))
  if (aborted(signal)) return cancelled()

  // The extras: refreshed, never counted ("Also prepared")
  // 5. today's games, into their cache (the device's list of the day when the server is not reached)
  let list = null
  await step('games', async () => {
    if (!account) return { state: 'na' }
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

  // 6. the rosters of those games: sent ahead, and uploaded for a match on
  // this device (what is not there is named, as information only)
  let rostersAsked = false
  await step('rosters', async () => {
    if (!account || !access.canReadTeams) return { state: 'na' }
    let status = 'refreshed'
    if (numbers.length) status = await refreshGameRosters({ access, userId, games: numbers, timeoutMs: 10000, signal })
    if (status === 'cancelled' || aborted(signal)) return { state: 'cancelled' }
    const matches = await deviceMatchesFor(numbers)
    const uploads = status === 'refreshed' ? await keepUploadedRosters(matches, userId, { signal }) : 0
    if (aborted(signal)) return { state: 'cancelled' }
    const cover = await rosterCoverage(games, userId, await deviceMatchesFor(numbers))
    rostersAsked = status === 'refreshed'
    if (!rostersAsked) return { state: 'failed', reason: status === 'forbidden' ? 'forbidden' : status === 'offline' ? 'offline' : 'failed', ...cover, newUploads: 0 }
    return { state: 'ok', ...cover, newUploads: uploads }
  })
  if (aborted(signal)) return cancelled()

  // 7. the saved teams ("Load saved team"), unless the device's copy is fresh
  await step('savedTeams', async () => {
    if (!account || !access.canReadTeams) return { state: 'na' }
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

  // 8. the clubs' licence lists ("Add from club"), unless the device's copy is fresh
  await step('clubLists', async () => {
    if (!account || !access.canReadTeams) return { state: 'na' }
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

  // 9. the guides in the app's language and, when their switch is on, the
  // help videos (the website's files: only the changed ones are downloaded)
  await step('helpFiles', () => check.helpFiles({
    signal,
    ...(lang ? { lang } : {}),
    onProgress: (done, total) => onProgress?.({ item: 'helpFiles', files: { done, total } })
  }))
  if (aborted(signal)) return cancelled()

  // Ready for offline: the tools only (owner 28.11.2026)
  const ready = PREP_TOOLS.every((k) => ['ok', 'na'].includes(results[k]?.state))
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
