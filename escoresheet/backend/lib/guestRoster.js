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
 *   POST /api/guest/roster/check { seedKey | gameNumber, team, pin } the PIN proved: the team names (nothing before)
 *   POST /api/guest/roster/take  { seedKey, scorerKey, team }   the scorer reads the pending roster
 *   POST /api/guest/roster/clear { seedKey, scorerKey, team }   the scorer accepted or rejected it
 *   POST /api/guest/roster/drop  { seedKey, scorerKey }         the match is closed
 *
 * scorerKey is the match's Global key (globalKey, 128 random bits kept on the
 * scorer's device and already the capability of its backup in the Global
 * store): the registration keeps it, and only its holder reads, clears or
 * drops. Stored as an HMAC with a per-process secret, so a memory dump holds
 * no usable PIN or key.
 *
 * Who registers (chaos test 2026-12-18, A3 F4/F8): server.js lets a caller
 * register only once it proved the game PIN of the guest room the relay holds
 * under that seedKey, so the first caller no longer owns a key (a squatter
 * did), and a proven caller always takes the registration over. The rooms a
 * network registered count against its share (perAddress, perNet: one global
 * cap let ten /64s fill the store for 6 hours), and a room without an upload
 * expires after emptyTtlMs.
 *
 * Guesses: a wrong upload PIN is counted by server.js in the brute-force
 * budget of every PIN check (the guessing address ranges are locked, not the
 * room and team for everyone: a stranger's ten guesses locked the coach out).
 *
 * Pure: no database, no clock except the injected `now`. Node built-ins and
 * lib/uploadedRoster.js (the rules a roster must pass) only.
 */
import crypto from 'node:crypto'
import { checkUploadedRoster } from './uploadedRoster.js'

export const ROSTER_TTL_MS = 6 * 60 * 60 * 1000
// a room nobody uploaded to yet (the scorer's next Match setup registers again)
export const EMPTY_ROOM_TTL_MS = 2 * 60 * 60 * 1000
export const GUEST_ROOMS_MAX = 500
// rooms per registering address bucket (IPv6 /64, IPv4 address: a hall behind one NAT
// with a busy day of guest matches) and per wide network (IPv6 /48, IPv4 /24).
// 48 per address: a tournament hall with no accounts runs a match about every
// 15 minutes on 3 courts, ~12 an hour, and a room lives up to 6 h (2 h while empty);
// the 25th match of the old limit (24) was refused in R3 (18.12.2026). The network
// share is twice that, the total of 500 stays.
export const GUEST_ROOMS_PER_ADDRESS = 48
export const GUEST_ROOMS_PER_NET = 96
// Retry-After of a refused registration: until the share's oldest room expires
export const BUSY_RETRY_MIN_S = 60
export const BUSY_RETRY_MAX_S = 3600
// a team name kept for the coach's page (shown only once the upload PIN is proved)
const TEAM_NAME_MAX = 60
const SEED_KEY_RE = /^[A-Za-z0-9_-]{4,128}$/
const KEY_RE = /^[A-Za-z0-9_-]{22,64}$/
const PIN_RE = /^\d{6}$/
const TEAMS = ['home', 'away']

export function createGuestRosterStore({
  now = Date.now,
  ttlMs = ROSTER_TTL_MS,
  emptyTtlMs = EMPTY_ROOM_TTL_MS,
  maxRooms = GUEST_ROOMS_MAX,
  perAddress = GUEST_ROOMS_PER_ADDRESS,
  perNet = GUEST_ROOMS_PER_NET,
  secret = crypto.randomBytes(32)
} = {}) {
  const rooms = new Map() // seedKey -> { scorer, pins: { home, away }, rosters: { home, away }, expires, uploaded, address, net }

  const mac = (kind, value) => crypto.createHmac('sha256', secret).update(`${kind}:${value}`, 'utf8').digest('base64url')
  const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
    crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))

  function sweep() {
    const t = now()
    for (const [k, room] of rooms) if (room.expires <= t) rooms.delete(k)
  }
  const countOf = (field, value) => {
    let n = 0
    for (const room of rooms.values()) if (room[field] === value) n++
    return n
  }
  // seconds until the first room of this share expires, within the retry limits
  const retryAfterOf = (field, value) => {
    let first = Infinity
    for (const room of rooms.values()) if (room[field] === value && room.expires < first) first = room.expires
    return Math.min(BUSY_RETRY_MAX_S, Math.max(BUSY_RETRY_MIN_S, Math.ceil((first - now()) / 1000)))
  }
  const teamName = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, TEAM_NAME_MAX) : null)

  /** The room of `seedKey` when it is live and its scorer holds `scorerKey`; else a reason. */
  function roomFor(seedKey, scorerKey) {
    sweep()
    const room = rooms.get(seedKey)
    if (!room) return { reason: 'no-room' }
    if (scorerKey !== undefined && !same(room.scorer, mac('scorer', scorerKey))) return { reason: 'forbidden' }
    return { room }
  }

  return {
    /**
     * The scorer's device registers (or refreshes) the upload PINs of its guest
     * match. The caller proved it scores the match (server.js: the relay room's
     * game PIN), so its key takes the room over. `address` / `net`: the
     * caller's address bucket and wide network, for their shares (null: none).
     * `teams` ({ home, away }): the names the coach's page shows after the PIN is proved.
     * @returns {{ ok: true } | { ok: false, reason: 'invalid'|'full'|'busy', retryAfterSec?: number }}
     */
    register(seedKey, scorerKey, pins, { address = null, net = null, number = null, teams = null } = {}) {
      if (typeof seedKey !== 'string' || !SEED_KEY_RE.test(seedKey) || typeof scorerKey !== 'string' || !KEY_RE.test(scorerKey)) return { ok: false, reason: 'invalid' }
      if (!pins || typeof pins !== 'object' || !PIN_RE.test(String(pins.upload_home ?? '')) || !PIN_RE.test(String(pins.upload_away ?? ''))) return { ok: false, reason: 'invalid' }
      sweep()
      const t = now()
      let room = rooms.get(seedKey)
      if (!room) {
        if (address != null && countOf('address', address) >= perAddress) return { ok: false, reason: 'busy', retryAfterSec: retryAfterOf('address', address) }
        if (net != null && countOf('net', net) >= perNet) return { ok: false, reason: 'busy', retryAfterSec: retryAfterOf('net', net) }
        if (rooms.size >= maxRooms) return { ok: false, reason: 'full' }
        room = { scorer: null, pins: {}, rosters: { home: null, away: null }, expires: 0, uploaded: false, address, net }
        rooms.set(seedKey, room)
      }
      room.scorer = mac('scorer', scorerKey)
      // the match number a coach types (owner 18.12.2026, D2): never the internal code
      room.number = typeof number === 'string' && number.trim() ? number.trim().slice(0, 32) : null
      room.teams = { home: teamName(teams?.home), away: teamName(teams?.away) }
      room.pins = { home: mac('upload_home', String(pins.upload_home)), away: mac('upload_away', String(pins.upload_away)) }
      room.expires = t + (room.uploaded ? ttlMs : emptyTtlMs)
      return { ok: true }
    },

    /**
     * A coach's upload with the team's PIN. `checked` is the roster after the
     * shared rules (lib/uploadedRoster checkUploadedRoster): a roster that
     * fails them is refused and nothing is kept.
     * A wrong PIN is not counted here: server.js counts it in the PIN budget.
     * @returns {{ ok: true } | { ok: false, reason: 'no-room'|'wrong-pin'|'invalid', problems?: string[] }}
     */
    submit(seedKey, team, pin, roster) {
      if (!TEAMS.includes(team) || !PIN_RE.test(String(pin ?? '').trim())) return { ok: false, reason: 'invalid' }
      const found = roomFor(seedKey)
      if (found.reason) return { ok: false, reason: found.reason }
      const { room } = found
      if (!same(room.pins[team], mac(`upload_${team}`, String(pin).trim()))) return { ok: false, reason: 'wrong-pin' }
      const checked = checkUploadedRoster({ ...(roster || {}), coachSignature: null, captainSignature: null })
      if (!checked.ok) return { ok: false, reason: 'invalid', problems: checked.problems }
      const t = now()
      room.rosters[team] = { roster: checked.roster, at: new Date(t).toISOString() }
      // a room with an upload lives the whole TTL
      if (!room.uploaded) { room.uploaded = true; room.expires = t + ttlMs }
      return { ok: true }
    },

    /**
     * The PIN of a team proved (the coach's page, before the upload): the team
     * names, and nothing about the match before it. By seedKey, or by MATCH
     * NUMBER as submitByNumber (the newest of the rooms whose PIN it is).
     * @returns {{ ok: true, seedKey: string, teams: { home: string|null, away: string|null } } | { ok: false, reason: 'no-room'|'wrong-pin'|'invalid' }}
     */
    prove(seedKey, team, pin) {
      if (!TEAMS.includes(team) || !PIN_RE.test(String(pin ?? '').trim())) return { ok: false, reason: 'invalid' }
      const found = roomFor(seedKey)
      if (found.reason) return { ok: false, reason: found.reason }
      if (!same(found.room.pins[team], mac(`upload_${team}`, String(pin).trim()))) return { ok: false, reason: 'wrong-pin' }
      return { ok: true, seedKey, teams: found.room.teams || { home: null, away: null } }
    },
    proveByNumber(number, team, pin) {
      const want = typeof number === 'string' || typeof number === 'number' ? String(number).trim() : ''
      if (!want || want.length > 32 || !TEAMS.includes(team) || !PIN_RE.test(String(pin ?? '').trim())) return { ok: false, reason: 'invalid' }
      sweep()
      const typed = mac(`upload_${team}`, String(pin).trim())
      let hit = null
      for (const [k, room] of rooms) if (room.number === want && same(room.pins[team], typed) && (!hit || room.expires > hit[1].expires)) hit = [k, room]
      return hit ? this.prove(hit[0], team, pin) : { ok: false, reason: 'wrong-pin' }
    },

    /**
     * A coach's upload by MATCH NUMBER and the team's upload PIN: of the rooms
     * with that number, the one whose PIN it is (the newest when several
     * share it). An unknown number answers as a wrong PIN does.
     * @returns {{ ok: true, seedKey: string } | { ok: false, reason: 'wrong-pin'|'invalid', problems?: string[] }}
     */
    submitByNumber(number, team, pin, roster) {
      const want = typeof number === 'string' || typeof number === 'number' ? String(number).trim() : ''
      if (!want || want.length > 32 || !TEAMS.includes(team) || !PIN_RE.test(String(pin ?? '').trim())) return { ok: false, reason: 'invalid' }
      sweep()
      const typed = mac(`upload_${team}`, String(pin).trim())
      let hit = null
      for (const [k, room] of rooms) if (room.number === want && same(room.pins[team], typed) && (!hit || room.expires > hit[1].expires)) hit = [k, room]
      if (!hit) return { ok: false, reason: 'wrong-pin' }
      const r = this.submit(hit[0], team, pin, roster)
      return r.ok ? { ok: true, seedKey: hit[0] } : r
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
