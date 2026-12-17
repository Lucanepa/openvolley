/**
 * guestRoster — the Upload Roster for a guest match (owner 17.12.2026). A
 * guest match has no database row (frontend domain/matchKind isLocalOnly), so
 * the pending roster a coach uploads with the team's upload PIN is kept here,
 * in this process's memory, under the match's relay key (seedKey) and nowhere
 * else: never a file, never a log line, gone after ROSTER_TTL_MS, when the
 * scorer takes or clears it, or when the match is dropped.
 *
 *   POST /api/guest/roster-pins  { seedKey, scorerKey, pins }  the scorer's device registers the upload PINs
 *   POST /api/guest/roster       { seedKey, team, pin, roster } the coach's upload (the PIN of that team)
 *   POST /api/guest/roster/take  { seedKey, scorerKey, team }   the scorer reads the pending roster
 *   POST /api/guest/roster/clear { seedKey, scorerKey, team }   the scorer accepted or rejected it
 *   POST /api/guest/roster/drop  { seedKey, scorerKey }         the match is closed
 *
 * scorerKey is the match's Global key (globalKey, 128 random bits kept on the
 * scorer's device and already the capability of its backup in the Global
 * store): the first registration of a seedKey keeps it, and only its holder
 * reads, clears or drops. Stored as an HMAC with a per-process secret, so a
 * memory dump holds no usable PIN or key.
 *
 * Guesses: a wrong upload PIN counts per room and team (GUEST_PIN_FAILURES);
 * the room answers 429 until the window passes. The route also keeps the
 * per-address budget of the other PIN checks (server.js).
 *
 * Pure: no database, no clock except the injected `now`. Node built-ins and
 * lib/uploadedRoster.js (the rules a roster must pass) only.
 */
import crypto from 'node:crypto'
import { checkUploadedRoster } from './uploadedRoster.js'

export const ROSTER_TTL_MS = 6 * 60 * 60 * 1000
export const GUEST_ROOMS_MAX = 500
export const GUEST_PIN_FAILURES = Object.freeze({ max: 10, windowMs: 10 * 60 * 1000 })
const SEED_KEY_RE = /^[A-Za-z0-9_-]{4,128}$/
const KEY_RE = /^[A-Za-z0-9_-]{22,64}$/
const PIN_RE = /^\d{6}$/
const TEAMS = ['home', 'away']

export function createGuestRosterStore({
  now = Date.now,
  ttlMs = ROSTER_TTL_MS,
  maxRooms = GUEST_ROOMS_MAX,
  failures = GUEST_PIN_FAILURES,
  secret = crypto.randomBytes(32)
} = {}) {
  const rooms = new Map() // seedKey -> { scorer, pins: { home, away }, rosters: { home, away }, expires }
  const fails = new Map() // seedKey|team -> { count, start }

  const mac = (kind, value) => crypto.createHmac('sha256', secret).update(`${kind}:${value}`, 'utf8').digest('base64url')
  const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
    crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))

  function sweep() {
    const t = now()
    for (const [k, room] of rooms) if (room.expires <= t) rooms.delete(k)
    for (const [k, f] of fails) if (t - f.start > failures.windowMs) fails.delete(k)
  }

  /** The room of `seedKey` when it is live and its scorer holds `scorerKey`; else a reason. */
  function roomFor(seedKey, scorerKey) {
    sweep()
    const room = rooms.get(seedKey)
    if (!room) return { reason: 'no-room' }
    if (scorerKey !== undefined && !same(room.scorer, mac('scorer', scorerKey))) return { reason: 'forbidden' }
    return { room }
  }

  return {
    /** The scorer's device registers (or refreshes) the upload PINs of its guest match. */
    register(seedKey, scorerKey, pins) {
      if (typeof seedKey !== 'string' || !SEED_KEY_RE.test(seedKey) || typeof scorerKey !== 'string' || !KEY_RE.test(scorerKey)) return { ok: false, reason: 'invalid' }
      if (!pins || typeof pins !== 'object' || !PIN_RE.test(String(pins.upload_home ?? '')) || !PIN_RE.test(String(pins.upload_away ?? ''))) return { ok: false, reason: 'invalid' }
      sweep()
      const t = now()
      let room = rooms.get(seedKey)
      if (room && !same(room.scorer, mac('scorer', scorerKey))) return { ok: false, reason: 'forbidden' }
      if (!room) {
        if (rooms.size >= maxRooms) return { ok: false, reason: 'full' }
        room = { scorer: mac('scorer', scorerKey), pins: {}, rosters: { home: null, away: null }, expires: 0 }
        rooms.set(seedKey, room)
      }
      room.pins = { home: mac('upload_home', String(pins.upload_home)), away: mac('upload_away', String(pins.upload_away)) }
      room.expires = t + ttlMs
      return { ok: true }
    },

    /**
     * A coach's upload with the team's PIN. `checked` is the roster after the
     * shared rules (lib/uploadedRoster checkUploadedRoster): a roster that
     * fails them is refused and nothing is kept.
     * @returns {{ ok: true } | { ok: false, reason: 'no-room'|'locked'|'wrong-pin'|'invalid', problems?: string[] }}
     */
    submit(seedKey, team, pin, roster) {
      if (!TEAMS.includes(team) || !PIN_RE.test(String(pin ?? '').trim())) return { ok: false, reason: 'invalid' }
      const found = roomFor(seedKey)
      if (found.reason) return { ok: false, reason: found.reason }
      const { room } = found
      const fkey = `${seedKey}|${team}`
      const f = fails.get(fkey)
      if (f && f.count >= failures.max) return { ok: false, reason: 'locked' }
      if (!same(room.pins[team], mac(`upload_${team}`, String(pin).trim()))) {
        const cur = fails.get(fkey)
        if (!cur) fails.set(fkey, { count: 1, start: now() })
        else cur.count++
        return { ok: false, reason: 'wrong-pin' }
      }
      fails.delete(fkey)
      const checked = checkUploadedRoster({ ...(roster || {}), coachSignature: null, captainSignature: null })
      if (!checked.ok) return { ok: false, reason: 'invalid', problems: checked.problems }
      room.rosters[team] = { roster: checked.roster, at: new Date(now()).toISOString() }
      return { ok: true }
    },

    /** The pending roster of `team`, read by the scorer (its key): { roster, at } or null. */
    take(seedKey, scorerKey, team) {
      if (!TEAMS.includes(team)) return { ok: false, reason: 'invalid' }
      const found = roomFor(seedKey, scorerKey)
      if (found.reason) return { ok: false, reason: found.reason }
      return { ok: true, pending: found.room.rosters[team] }
    },

    /** The scorer accepted or rejected the pending roster of `team`. */
    clear(seedKey, scorerKey, team) {
      if (!TEAMS.includes(team)) return { ok: false, reason: 'invalid' }
      const found = roomFor(seedKey, scorerKey)
      if (found.reason) return { ok: false, reason: found.reason }
      found.room.rosters[team] = null
      return { ok: true }
    },

    /** The match is closed: its room and its rosters are gone. */
    drop(seedKey, scorerKey) {
      const found = roomFor(seedKey, scorerKey)
      if (found.reason) return { ok: false, reason: found.reason }
      rooms.delete(seedKey)
      return { ok: true }
    },

    /** Rooms held now (tests, the operator's view: no keys, no rosters). */
    get size() { sweep(); return rooms.size }
  }
}
