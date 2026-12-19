/**
 * The pending roster of a guest match (backend lib/guestRoster.js): no
 * database row, so the coach's upload and the scorer's read go to the
 * /api/guest/* routes, memory only on the server. The scorer proves it is the
 * match's scorer with the match's Global key (globalKey); the coach with the
 * team's upload PIN and the match code (the match's relay key, seedKey).
 *
 * Every call returns a plain result and never throws: a server that cannot
 * answer is `{ error }`, the screens say so and keep the roster on the device.
 */
import { getCloudApiUrl } from './backendConfig'

const offline = () => {
  try { return typeof navigator !== 'undefined' && navigator.onLine === false } catch { return false }
}

async function post(path, body, { fetchImpl = fetch } = {}) {
  const url = getCloudApiUrl(path)
  if (!url) return { ok: false, status: 0, error: { code: 'no-backend', message: 'Backend not available' } }
  if (offline()) return { ok: false, status: 0, error: { code: 'offline', message: 'Offline' } }
  try {
    const res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    let json = null
    try { json = await res.json() } catch { /* not JSON */ }
    if (!res.ok || !json?.success) {
      return { ok: false, status: res.status, error: { code: 'refused', reason: typeof json?.code === 'string' ? json.code : null, message: json?.error || `HTTP ${res.status}` } }
    }
    return { ok: true, status: res.status, data: json }
  } catch (err) {
    return { ok: false, status: 0, error: { code: 'network', message: err?.message || 'network' } }
  }
}

/**
 * The scorer's device registers the upload PINs of its guest match (after they
 * are shown). `pins`: { upload_home, upload_away, gamePin }. The server takes
 * them only while the relay holds the match and the game PIN proves it is
 * the match's scorer (a refusal's `error.reason`: 'no-relay-room' while the
 * match is not on the relay yet, else 'wrong-game-pin', 'busy', 'full', ...).
 * @returns {Promise<{ok: boolean, status?: number, error?: object}>}
 */
export const registerGuestRosterPins = (seedKey, scorerKey, pins, options) =>
  post('/api/guest/roster-pins', { seedKey, scorerKey, gamePin: pins?.gamePin, ...(pins?.gameNumber != null && pins.gameNumber !== '' ? { gameNumber: String(pins.gameNumber) } : {}), pins: { upload_home: pins?.upload_home, upload_away: pins?.upload_away } }, options)

/**
 * Register the upload PINs and keep trying in the background while the
 * server says the match is not on the relay yet ('no-relay-room', or no
 * answer): every 5 s for a minute, also after Match setup closed (a scorer who
 * moves on to the coin toss within seconds must not lose the coach's upload).
 * A newer call for the same match replaces the pending one. `onState(null |
 * { kind: 'not-on-server' } | { kind: 'refused', reason })` follows it while
 * its caller listens; the returned function stops listening (not trying).
 */
const pendingRegistrations = new Map() // seedKey -> { timer, listener }
export function ensureGuestRosterPins(seedKey, scorerKey, pins, onState = () => {}, { tries = 12, everyMs = 5000, register = registerGuestRosterPins } = {}) {
  const prev = pendingRegistrations.get(seedKey)
  if (prev) clearTimeout(prev.timer)
  const job = { timer: null, listener: onState }
  pendingRegistrations.set(seedKey, job)
  const tell = (st) => { try { job.listener?.(st) } catch { /* unmounted */ } }
  const attempt = async (n) => {
    const r = await register(seedKey, scorerKey, pins)
    if (pendingRegistrations.get(seedKey) !== job) return
    if (r.ok) { pendingRegistrations.delete(seedKey); tell(null); return }
    const notYet = r.error?.reason === 'no-relay-room' || r.status === 0
    tell(notYet ? { kind: 'not-on-server' } : { kind: 'refused', reason: r.error?.reason || r.error?.code || `HTTP ${r.status}` })
    if (notYet && n < tries) job.timer = setTimeout(() => attempt(n + 1), everyMs)
    else pendingRegistrations.delete(seedKey)
  }
  attempt(1)
  return () => { job.listener = null }
}

/**
 * A coach's upload to a guest match, with the team's upload PIN.
 * @param {'home'|'away'} team
 * @returns {Promise<{ok: boolean, status?: number, error?: object}>}
 */
export const uploadGuestRoster = (seedKey, team, pin, roster, options) =>
  post('/api/guest/roster', { seedKey, team, pin: String(pin ?? '').trim(), roster }, options)

/**
 * A coach's upload by MATCH NUMBER and the team's upload PIN (owner
 * 18.12.2026, D2: the coach never sees the internal code). Several guest
 * matches may share a number: the server lets the PIN decide.
 */
export const uploadGuestRosterByNumber = (gameNumber, team, pin, roster, options) =>
  post('/api/guest/roster', { gameNumber: String(gameNumber).trim(), team, pin: String(pin ?? '').trim(), roster }, options)

/**
 * The team's upload PIN checked before the upload (by number, else by code):
 * the server answers the team names only when the PIN is right.
 * @returns {Promise<{ok: boolean, data?: { teams: { home: string|null, away: string|null } }, error?: object}>}
 */
export const checkGuestRosterPin = ({ gameNumber = null, seedKey = null }, team, pin, options) =>
  post('/api/guest/roster/check', { ...(gameNumber ? { gameNumber: String(gameNumber).trim() } : { seedKey }), team, pin: String(pin ?? '').trim() }, options)

/** A typed match number as the server takes it, else null. */
export function guestNumberOf(raw) {
  const s = typeof raw === 'string' ? raw.trim() : ''
  return /^[0-9A-Za-z._-]{1,20}$/.test(s) ? s : null
}

/**
 * The pending roster of `team` (the scorer's read): { roster, at } or null.
 * Same shape as fetchPendingRoster: `{ roster, error }`.
 */
export async function takeGuestRoster(seedKey, scorerKey, team, options) {
  const r = await post('/api/guest/roster/take', { seedKey, scorerKey, team }, options)
  if (!r.ok) return { roster: null, error: r.error }
  const roster = r.data?.pending?.roster
  return { roster: roster && typeof roster === 'object' && !Array.isArray(roster) ? roster : null, error: null }
}

/** The scorer accepted or rejected the pending roster of `team`. */
export const clearGuestRoster = (seedKey, scorerKey, team, options) =>
  post('/api/guest/roster/clear', { seedKey, scorerKey, team }, options)

/** The guest match is closed: its pending rosters and room are dropped on the server. */
export const dropGuestRoster = (seedKey, scorerKey, options) =>
  post('/api/guest/roster/drop', { seedKey, scorerKey }, options)

/** A match code of a guest match (its relay key): `test-match-default-…`. */
export const isGuestRosterCode = (code) => typeof code === 'string' && code.startsWith('test-match-default-') && code.length >= 24

const nameOf = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)

/**
 * A match list row (the relay's GET /api/match/list or a cloud row) as the
 * roster page reads it: the team names under homeTeamName / awayTeamName
 * (the relay sends homeTeam / awayTeam), and a guest room (the relay's
 * guest: true) with its match code as the key the guest upload goes to.
 */
export function rosterPickerRow (m) {
  if (!m || typeof m !== 'object') return m
  const row = { ...m, homeTeamName: m.homeTeamName || nameOf(m.homeTeam), awayTeamName: m.awayTeamName || nameOf(m.awayTeam) }
  if (m.guest !== true) return row
  return { ...row, guest: true, external_id: m.id, relayMatchId: m.id }
}
