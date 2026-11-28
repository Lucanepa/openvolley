/**
 * Offline cache of the rosters teams sent ahead for their games (db/023,
 * docs/team-managers-spec.md section 4). Offline first: the scoring tablet
 * downloads them whenever it is online (GET /api/game-rosters) and Match Setup
 * only ever reads this table, so a hall without internet still offers them.
 *
 * The rows hold personal data (names, licence numbers, signatures made
 * ahead; never a date of birth: withoutDob, owner 2026-11-19): they are only for the account that loaded them (row.userId) and are
 * cleared on sign-out and account switch (AuthContext), like the saved teams.
 *
 * Accepted in Match Setup (owner 2026-11-08: deleted as soon as it is used):
 * the row is marked `usedPending` at once, and the server is told
 * (POST /api/game-rosters/used) now or as soon as the tablet is online again;
 * then the device copy goes too.
 */

import { db } from './db'
import { fetchGameRosters, markGameRosterUsed } from '../lib/accountApi'
import { accessFromRoles } from '../lib/access'
import { licenceOf } from '../domain/idMode'
import { currentUserId } from './savedTeams'
import { isLocalOnly } from '../domain/matchKind'
import { sentRosterFingerprint, uploadIsNewVersion, uploadState } from '../domain/rosterVersions'

export const GAME_ROSTERS_CHANGED_EVENT = 'ov-game-rosters-changed'
// The background refresh while the app is open (AuthContext)
export const GAME_ROSTERS_REFRESH_MS = 15 * 60 * 1000
const MIN_GAP_MS = 60 * 1000

const rowKey = (gameNumber, side) => `${String(gameNumber).trim()}|${side}`
let lastFetch = 0

function notify() {
  try { window.dispatchEvent(new Event(GAME_ROSTERS_CHANGED_EVENT)) } catch { /* no window */ }
}

function isOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

function currentAccess() {
  try {
    const raw = localStorage.getItem('cachedProfile')
    return accessFromRoles(raw ? JSON.parse(raw)?.roles ?? [] : [])
  } catch {
    return accessFromRoles([])
  }
}

// A person of a sent roster without its date of birth (an older server sent one)
const withoutDob = (list) => (Array.isArray(list) ? list : []).map((p) => {
  if (!p || typeof p !== 'object' || !('dob' in p)) return p
  const { dob: _dob, ...rest } = p
  return rest
})

/** An API roster → the cache row (no date of birth is kept). */
export function rosterToRow(r, userId) {
  return {
    key: rowKey(r.game_number, r.side),
    gameNumber: String(r.game_number),
    season: r.season ?? null,
    side: r.side,
    teamName: r.team_name || '',
    kickoff: r.kickoff || null,
    players: withoutDob(r.players),
    staff: withoutDob(r.staff),
    coachSignature: r.coach_signature || null,
    captainSignature: r.captain_signature || null,
    // db/035: the account that sent the signatures made ahead (Accept shows it)
    signedByName: r.coach_signed_by_name || r.captain_signed_by_name || null,
    updatedAt: r.updated_at || null,
    updatedByName: r.updated_by_name || null,
    userId
  }
}

/**
 * A cached (or API) roster → MatchSetup's pending-roster shape, the one an
 * uploaded roster has: { players: [{ number, firstName, lastName, dob (the
 * value beside the name: the licence number, domain/idMode), libero:
 * ''|'libero1'|'libero2', isCaptain, isLfp }], bench: [{ role, firstName,
 * lastName, dob }] } plus where it came from. A date of birth never comes in.
 */
export function rowToPendingRoster(row) {
  let liberos = 0
  const players = (row?.players || []).map((p) => {
    let libero = ''
    if (p.is_libero && liberos < 2) libero = ++liberos === 1 ? 'libero1' : 'libero2'
    return {
      number: Number.isInteger(p.number) ? p.number : (p.number == null || p.number === '' ? null : Number(p.number)),
      firstName: p.first_name || '',
      lastName: p.last_name || '',
      dob: licenceOf(p.license_number) || '',
      libero,
      isCaptain: !!p.is_captain,
      isLfp: false
    }
  })
  const bench = (row?.staff || []).map((s) => ({
    role: s.role,
    firstName: s.first_name || '',
    lastName: s.last_name || '',
    dob: licenceOf(s.license_number) || ''
  }))
  return {
    players,
    bench,
    coachSignature: row?.coachSignature || null,
    captainSignature: row?.captainSignature || null,
    source: 'team',
    teamName: row?.teamName || '',
    sentAt: row?.updatedAt || null,
    sentBy: row?.updatedByName || null
  }
}

// A match past these has its roster locked (coin toss done, or over)
const ROSTER_LOCKED_STATUSES = new Set(['live', 'ended', 'approved', 'final', 'closed'])

/**
 * The sent rosters Match Setup offers for `match`: { home, away } (a cached
 * row or null). None for a test match, or once the match has started; a
 * version already used or put aside ("Not now") is not offered again, nor a
 * newer version with the content used here (the team sent the same again,
 * 21.11.2026: nothing would change).
 */
export function offeredSentRosters(rows, match, userId) {
  const out = { home: null, away: null }
  if (!match || isLocalOnly(match) || ROSTER_LOCKED_STATUSES.has(match.status)) return out
  for (const r of rows || []) {
    if (!r || r.usedPending || (r.side !== 'home' && r.side !== 'away') || (userId && r.userId !== userId)) continue
    const version = r.updatedAt || 'sent'
    if (match.sentRosterUsed?.[r.side] === version || match.sentRosterDismissed?.[r.side] === version) continue
    if (match.sentRosterUsedFp?.[r.side] && match.sentRosterUsedFp[r.side] === sentRosterFingerprint(r)) continue
    out[r.side] = r
  }
  return out
}

/**
 * The sent rosters of `rows` that are newer versions of the one used here
 * with the same content (the team sent it again unchanged): not offered
 * (offeredSentRosters); Match Setup records them as used, so the team sees
 * "Accepted" and the server stops sending them.
 */
export function sentRostersSameAsUsed(rows, match, userId) {
  if (!match || isLocalOnly(match) || ROSTER_LOCKED_STATUSES.has(match.status)) return []
  return (rows || []).filter((r) => r && !r.usedPending && (r.side === 'home' || r.side === 'away') && (!userId || r.userId === userId) &&
    !!match.sentRosterUsedFp?.[r.side] && match.sentRosterUsed?.[r.side] !== (r.updatedAt || 'sent') &&
    match.sentRosterUsedFp[r.side] === sentRosterFingerprint(r))
}

/**
 * What a check of the server ("Check server for rosters", or the Remote
 * panel's own check every 30 s) found for `side`. It looks in both places a
 * team's roster can come from: the upload made with the upload PIN
 * (`remote`, from the match's server row; `remoteFailed` when that could not
 * be asked) and the roster sent from the manager site (`sentRows`: the
 * device's rows for the game, after asking the server when online;
 * `sentChecked` false when this account cannot see sent rosters).
 * - { kind: 'remote', changed, newVersion, sent }: the upload, shown as its
 *   card; `changed` false when the card shows it already (nothing to
 *   store); `newVersion` when an earlier upload was accepted here. A version
 *   accepted or rejected here, or the content accepted here uploaded again,
 *   is not offered (domain/rosterVersions uploadState).
 * - { kind: 'sent', row, restore, newVersion }: a sent roster, shown as its
 *   card; `restore` when it had been put aside ("Not now"): asking for it is
 *   asking for it, so it comes back (never in a `silent` check: the panel's
 *   own check keeps "Not now"). A used one never does. `newVersion` when an
 *   earlier version was used here.
 * - { kind: 'error' }: the upload could not be asked and nothing was sent
 * - { kind: 'none', sentChecked, upToDate }: neither has a roster to offer;
 *   `upToDate` when this side took one from the server before (the latest)
 * `sent` (on 'remote'): the sent roster offered beside the upload, or null.
 */
export function rosterSearchOutcome({ side, remote, remoteFailed = false, sentRows = [], match, userId, sentChecked = true, silent = false }) {
  const pending = side === 'home' ? match?.pendingHomeRoster : match?.pendingAwayRoster
  const upload = uploadState({ remote, pending, taken: match?.uploadedRosterTaken?.[side] })
  let sent = null
  const offered = offeredSentRosters(sentRows, match, userId)[side]
  if (offered) sent = { row: offered, restore: false }
  else if (!silent && match?.sentRosterDismissed?.[side]) {
    const asked = { ...match, sentRosterDismissed: { ...match.sentRosterDismissed, [side]: null } }
    const row = offeredSentRosters(sentRows, asked, userId)[side]
    if (row) sent = { row, restore: true }
  }
  const sentNewVersion = !!match?.sentRosterUsed?.[side]
  if (upload === 'new' || upload === 'same') {
    return { kind: 'remote', changed: upload === 'new', newVersion: uploadIsNewVersion(match, side), sent: sent ? { ...sent, newVersion: sentNewVersion } : null }
  }
  if (sent) return { kind: 'sent', ...sent, newVersion: sentNewVersion }
  if (remoteFailed) return { kind: 'error' }
  return { kind: 'none', sentChecked, upToDate: uploadIsNewVersion(match, side) || sentNewVersion }
}

/**
 * Store an answer of GET /api/game-rosters: the rosters it has, and for every
 * game it covers (answer.games) drop a cached side it no longer has (the team
 * deleted it). Other games' rows stay (another download covered them).
 */
export async function storeGameRosters(answer, userId) {
  const covered = new Set((answer?.games || []).map((g) => String(g.game_number)))
  for (const r of answer?.rosters || []) covered.add(String(r.game_number))
  const rows = (answer?.rosters || []).filter((r) => r && r.game_number && (r.side === 'home' || r.side === 'away')).map((r) => rosterToRow(r, userId))
  const keep = new Set(rows.map((r) => r.key))
  await db.transaction('rw', db.game_rosters, async () => {
    // rows of another account never stay next to this one's
    await db.game_rosters.filter((r) => r.userId !== userId).delete()
    // an accepted version waiting to tell the server is never brought back
    // by a download made before that (a newer version replaces it)
    const pending = new Map((await db.game_rosters.filter((r) => !!r.usedPending).toArray()).map((r) => [r.key, r.updatedAt]))
    if (covered.size) {
      await db.game_rosters.where('gameNumber').anyOf([...covered]).filter((r) => !keep.has(r.key) && !r.usedPending).delete()
    }
    const fresh = rows.filter((r) => !(pending.has(r.key) && pending.get(r.key) === r.updatedAt))
    if (fresh.length) await db.game_rosters.bulkPut(fresh)
  })
  notify()
  return rows
}

/** Drop rows of games more than a day ago (the match holds the roster by then). */
export async function pruneGameRosters(now = new Date()) {
  const cutoff = new Date(now.getTime() - 36 * 60 * 60 * 1000).toISOString().slice(0, 10)
  try {
    await db.game_rosters.filter((r) => typeof r.kickoff === 'string' && r.kickoff.slice(0, 10) < cutoff).delete()
  } catch (e) {
    console.warn('[gameRosters] prune failed:', e?.message)
  }
}

/** Drop the rows; `keepUserId`: all but that account's (an account change, or the start of the app). */
export async function clearGameRosters({ keepUserId = null } = {}) {
  try {
    if (!keepUserId) await db.game_rosters.clear()
    else if (!(await db.game_rosters.filter((r) => r.userId !== keepUserId).delete())) return
    notify()
  } catch (e) {
    console.warn('[gameRosters] clear failed:', e?.message)
  }
}

/**
 * The cached roster a team sent for `gameNumber` / `side`, for the signed-in
 * account, or null. Never touches the network.
 */
export async function getGameRoster(gameNumber, side, { userId } = {}) {
  if (gameNumber == null || gameNumber === '' || (side !== 'home' && side !== 'away')) return null
  const uid = userId === undefined ? currentUserId() : userId
  if (!uid) return null
  try {
    const row = await db.game_rosters.get(rowKey(gameNumber, side))
    return row && row.userId === uid ? row : null
  } catch {
    return null
  }
}

/**
 * Accepted in Match Setup: mark the row at once (never offered again) and
 * tell the server now when online (flushUsedGameRosters), else later.
 */
export async function markGameRosterAccepted(row) {
  if (!row?.key) return
  try {
    // only the version accepted: a newer one downloaded meanwhile (the team
    // sent it again while the scorer answered) stays offered, and the
    // server is never told it was used (21.11.2026)
    const marked = await db.transaction('rw', db.game_rosters, async () => {
      const stored = await db.game_rosters.get(row.key)
      if (!stored || (stored.updatedAt || null) !== (row.updatedAt || null)) return false
      await db.game_rosters.update(row.key, { usedPending: true, usedAt: new Date().toISOString() })
      return true
    })
    if (marked) notify()
  } catch (e) {
    console.warn('[gameRosters] mark accepted failed:', e?.message)
  }
  flushUsedGameRosters().catch(() => {})
}

/**
 * Tell the server about every accepted roster still waiting; a row goes once
 * the server answered (deleted, or a newer version is there: that one comes
 * with the next download). Offline or a failed request: kept for next time.
 * @returns {Promise<number>} rows sent
 */
export async function flushUsedGameRosters({ online } = {}) {
  if (!(online ?? isOnline())) return 0
  let sent = 0
  let rows = []
  try {
    rows = await db.game_rosters.filter((r) => !!r.usedPending).toArray()
  } catch {
    return 0
  }
  for (const r of rows) {
    try {
      const res = await markGameRosterUsed({ game_number: r.gameNumber, side: r.side, season: r.season ?? undefined, updated_at: r.updatedAt })
      if (res?.error) {
        // a refusal that will not change (bad request, no right): drop it; a
        // network or server error, or a session to renew (401): try again later
        if (res.status >= 400 && res.status < 500 && ![401, 408, 429].includes(res.status)) await db.game_rosters.delete(r.key)
        continue
      }
      await db.game_rosters.delete(r.key)
      sent++
    } catch (e) {
      console.warn('[gameRosters] telling the server failed:', e?.message)
    }
  }
  if (sent) notify()
  return sent
}

/**
 * Download the sent rosters into the cache: the upcoming home games of the
 * account's clubs, or `games` (game numbers). Never throws; offline or
 * without the scoring role it leaves the cache as it is. `signal`: the
 * caller's cancel (Prepare for offline): 'cancelled', nothing stored.
 * @returns {Promise<'refreshed'|'skipped'|'offline'|'forbidden'|'error'|'cancelled'>}
 */
export async function refreshGameRosters({ access, userId, online, games, force = false, timeoutMs = 8000, signal } = {}) {
  const uid = userId === undefined ? currentUserId() : userId
  const acc = access || currentAccess()
  if (!uid || !acc.canReadTeams || acc.isPending) return 'skipped'
  if (!(online ?? isOnline())) return 'offline'
  // accepted rosters first, every time (also when the download itself is
  // skipped below), so the server deletes them as soon as there is a connection
  await flushUsedGameRosters({ online: true })
  const list = Array.isArray(games) ? games.map((g) => String(g).trim()).filter((g) => /^[0-9]{1,12}$/.test(g)) : null
  if (!list && !force && Date.now() - lastFetch < MIN_GAP_MS) return 'skipped'
  if (!list) lastFetch = Date.now()
  try {
    const { data, error, status } = await fetchGameRosters({ games: list || undefined, timeoutMs, ...(signal ? { signal } : {}) })
    if (signal?.aborted) return 'cancelled'
    if (error) {
      if (status === 403 || status === 401) return 'forbidden'
      return error.network || status === 0 ? 'offline' : 'error'
    }
    await storeGameRosters(data, uid)
    if (!list) await pruneGameRosters()
    return 'refreshed'
  } catch (e) {
    console.warn('[gameRosters] refresh failed:', e?.message)
    return 'error'
  }
}
