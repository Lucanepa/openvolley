/**
 * Match access after the PIN step (referee, bench, scorer).
 *
 * Before a PIN is proved, the relay and GET /api/match/:id hand out a public
 * summary only (lib/publicColumns.js relaySummaryBundle). Two ways to prove it:
 *
 *   PIN        subscribe-match { matchId, pin } on the relay socket, or the
 *              X-OV-Match-Pin header on GET /api/match/:id. Checked against the
 *              PINs the scoreboard synced to the relay (pinGrantsAccess). Works
 *              the same on every relay (LAN ones included: no setup).
 *   token      what the backend's PIN checks (validate-pin, validate-connection-pin)
 *              answer with: a short-lived HMAC capability for one match,
 *              `v1.<base64url payload>.<base64url sig>`, payload { m: room key /
 *              external_id, r: role, u?: matches.id, exp }. Sent as
 *              subscribe-match { token }, X-OV-Match-Token on GET /api/match/:id
 *              and on anonymous /api/db reads (the referee/bench fallback when
 *              the relay has no copy: rosters of that match only).
 *
 * A token is bound to the role it was issued for (referee, home / away bench)
 * and carries a fingerprint of that role's PIN: it grants a match only while
 * the role's connection is on and (on the relay, which holds the PINs) the PIN
 * is unchanged (stillGrants / stillGrantsRow). A device the scorer disconnects
 * or whose PIN is regenerated loses access at once, not when the token expires.
 *
 * The token secret is OV_MATCH_TOKEN_SECRET (at least 32 characters, else
 * matchTokenSecretFromEnv throws), else one derived from OV_PIN_SECRET, else
 * random per process (tokens then end with a restart; the apps re-check their
 * stored PIN on reload).
 * Pure module: node:crypto only, safe in the LAN / SEA bundle.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

// A PIN is text or a number (older scorers stored numbers); anything else is
// no PIN. A relayed match is any socket's JSON: String() of {"toString":1}
// throws, and in a request handler that throw ended the backend.
const pinText = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '')

export const MATCH_TOKEN_TTL_MS = 6 * 60 * 60 * 1000
export const MIN_TOKEN_SECRET_LENGTH = 32

/**
 * Token roles -> the relay match fields (scorer's Dexie match) and the
 * matches.connections flag that keep the role's access alive.
 * validate-connection-pin issues referee / bench_home / bench_away (indoor)
 * and referee / bench_team1 / bench_team2 (beach), the relay's
 * /api/match/validate-pin referee / homeTeam / awayTeam.
 *
 * `enabled` and `pin` list the relay field names in order of preference: the
 * first `enabled` key the relayed match carries decides, and the role's PIN is
 * the first non-empty `pin` key. Beach (openbeach) names its teams team1 /
 * team2 (team1TeamConnectionEnabled, team1Pin, older builds team1TeamPin);
 * a beach scorer that sends the home/away wire names instead is covered by the
 * home/away fallbacks.
 */
const role = (enabled, pin, dbEnabled, dbPins = []) => Object.freeze({ enabled: Object.freeze(enabled), pin: Object.freeze(pin), dbEnabled, dbPins: Object.freeze(dbPins) })
const TOKEN_ROLES = Object.freeze({
  referee: role(['refereeConnectionEnabled'], ['refereePin'], 'referee_enabled', ['referee']),
  bench_home: role(['homeTeamConnectionEnabled'], ['homeTeamPin'], 'home_bench_enabled', ['bench_home']),
  bench_away: role(['awayTeamConnectionEnabled'], ['awayTeamPin'], 'away_bench_enabled', ['bench_away']),
  homeTeam: role(['homeTeamConnectionEnabled'], ['homeTeamPin'], 'home_bench_enabled'),
  awayTeam: role(['awayTeamConnectionEnabled'], ['awayTeamPin'], 'away_bench_enabled'),
  bench_team1: role(['team1TeamConnectionEnabled', 'homeTeamConnectionEnabled'], ['team1Pin', 'team1TeamPin', 'homeTeamPin'], 'team1_bench_enabled', ['bench_team1', 'team1_data']),
  bench_team2: role(['team2TeamConnectionEnabled', 'awayTeamConnectionEnabled'], ['team2Pin', 'team2TeamPin', 'awayTeamPin'], 'team2_bench_enabled', ['bench_team2', 'team2_data'])
})

const has = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k)
/** The first of `keys` the object carries (own property), else null. */
const firstPresent = (obj, keys) => keys.find((k) => has(obj, k)) ?? null
/** The first non-empty PIN among `keys`, as text ('' when none). */
const firstPin = (obj, keys) => {
  for (const k of keys) {
    const s = pinText(obj[k])
    if (s) return s
  }
  return ''
}
/** May a token be issued for this role (PIN check type)? Upload PINs get none. */
export const isTokenRole = (role) => typeof role === 'string' && Object.prototype.hasOwnProperty.call(TOKEN_ROLES, role)

/**
 * POST /api/match/validate-connection-pin, per sport (matches.sport_type):
 * PIN type -> the matches.connection_pins keys that may hold that PIN (first
 * is the current one; the rest are older client spellings) and the
 * matches.connections flag that must be on (null: no flag gates the type,
 * the roster upload PINs).
 *
 * Beach: openbeach stores the bench PINs as bench_team1 / bench_team2
 * (MatchSetup_beach wrote team1_data / team2_data before) and the flags as
 * team1_bench_enabled / team2_bench_enabled.
 */
const pinType = (pinKeys, enabledKey) => Object.freeze({ pinKeys: Object.freeze(pinKeys), enabledKey })
export const CONNECTION_PIN_TYPES = Object.freeze({
  indoor: Object.freeze({
    referee: pinType(['referee'], 'referee_enabled'),
    bench_home: pinType(['bench_home'], 'home_bench_enabled'),
    bench_away: pinType(['bench_away'], 'away_bench_enabled'),
    upload_home: pinType(['upload_home'], null),
    upload_away: pinType(['upload_away'], null)
  }),
  beach: Object.freeze({
    referee: pinType(['referee'], 'referee_enabled'),
    bench_team1: pinType(['bench_team1', 'team1_data'], 'team1_bench_enabled'),
    bench_team2: pinType(['bench_team2', 'team2_data'], 'team2_bench_enabled'),
    upload_team1: pinType(['upload_team1'], null),
    upload_team2: pinType(['upload_team2'], null)
  })
})

/**
 * OV_PIN_ONLY_LOOKUP: the sports whose referee and bench PIN checks may still
 * name no match (validate-connection-pin without matchExternalId, the relay's
 * validate-pin without matchId or gameNumber). Such a lookup tests one guess
 * against every open match of the sport, and the owner's rule for the PIN
 * locks (lock the guessers only) gives a guesser with many address ranges
 * one share per range (audit 2611 review, SEC06-RESIDUAL-PIN-ONLY). The apps
 * that name their match do not need it; the older ones do:
 *   on     (default, empty) both sports: OpenVolley 3.x and the rare
 *          26.11.x case of two picker rows with one game number send none,
 *          and the current OpenBeach release names no match at all
 *   beach  only OpenBeach's: an indoor lookup must name its match (once the
 *          OpenVolley apps without it are gone from the halls)
 *   off    none (once the OpenBeach release that names its match has
 *          replaced the current one)
 * A refused lookup answers 409 `match-required` (the apps then ask for the
 * game in the list, as for a PIN that two matches share). Case and spaces do
 * not matter; anything else throws, so a typo stops the start.
 * @returns {{ mode: 'on'|'beach'|'off', allows: (sport: string) => boolean }}
 */
export const PIN_ONLY_LOOKUP_MODES = Object.freeze(['on', 'beach', 'off'])
export function pinOnlyLookupFromEnv (env = process.env) {
  const raw = String(env?.OV_PIN_ONLY_LOOKUP ?? '').trim().toLowerCase()
  const mode = raw || 'on'
  if (!PIN_ONLY_LOOKUP_MODES.includes(mode)) {
    throw new TypeError(`OV_PIN_ONLY_LOOKUP must be on, beach or off (got ${JSON.stringify(String(env.OV_PIN_ONLY_LOOKUP).slice(0, 20))})`)
  }
  return Object.freeze({
    mode,
    allows: (sport) => mode === 'on' || (mode === 'beach' && sport === 'beach')
  })
}

/** The validate-connection-pin config of (sport, type), or null for an unknown pair. */
export function connectionPinType (sport, type) {
  if (typeof sport !== 'string' || typeof type !== 'string') return null
  const bySport = has(CONNECTION_PIN_TYPES, sport) ? CONNECTION_PIN_TYPES[sport] : null
  return bySport && has(bySport, type) ? bySport[type] : null
}

/**
 * validate-connection-pin's lookup: the setup / live match of `sport` that
 * holds `pin` under one of cfg.pinKeys with cfg.enabledKey on, newest
 * scheduled first; null when none. `runQuery` is pgQuery's (internal),
 * `pins` the PIN hasher (lib/pinHash.js).
 *
 * The database is asked only for the rows that hold the PIN: one exact
 * filter per key on every stored form the PIN may have (pins.candidates:
 * the HMAC, legacy plaintext). It used to read every setup / live match of
 * the sport with its whole connections JSON, which carries the coach roster
 * uploads with their signatures (about 41 KB per match), as one json_agg
 * datum, and scan it here: at the national peak (404 matches) 16 MB per
 * check, and a few concurrent referee / bench joins OOM-killed Postgres and
 * the backend. A wrong PIN now reads no row at all. The rows found are
 * still checked here, in constant time, as before.
 * `skip(row)`: a match left out (a PIN-only search skips a match whose PIN
 * type is locked by the PIN failure budget: it proves nothing then).
 * @returns {Promise<{ ok: boolean, row?: object|null }>} ok false: the database failed
 */
const OPEN_STATUSES = ['setup', 'live']
const ENDED_STATUSES = ['final', 'ended', 'completed', 'finished', 'approved']
/**
 * `gameNumber`: only matches of that game number (a tablet that typed the
 * number, owner 18.12.2026). `reportClosed`: when no open match takes the PIN
 * but one has it with its connection off or over, `closed` says which
 * ('not-enabled' | 'ended'), so the tablet is told why (A2-F5).
 */
export async function findMatchByConnectionPin ({ runQuery, pins, sport, cfg, pin, matchExternalId = null, gameNumber = null, reportClosed = false, maxRows, skip = null }) {
  const gameN = gameNumber === null ? null : (/^\d{1,9}$/.test(String(gameNumber)) ? Number(gameNumber) : NaN)
  if (Number.isNaN(gameN)) return { ok: true, row: null }
  const isBeach = sport === 'beach'
  const pinStr = pinText(pin)
  const found = new Map()
  for (const key of cfg.pinKeys) {
    const stored = pins.candidates(key, pinStr)
    if (stored.length === 0) continue
    const { status, body: out } = await runQuery({
      table: 'matches',
      action: 'select',
      params: {
        columns: isBeach
          ? 'id, external_id, game_n, status, scheduled_at, team1_data, team2_data, connections, connection_pins'
          : 'id, external_id, game_n, status, scheduled_at, home_team, away_team, connections, connection_pins',
        filters: [
          { type: 'in', column: 'status', value: reportClosed ? [...OPEN_STATUSES, ...ENDED_STATUSES] : OPEN_STATUSES },
          { type: 'eq', column: 'sport_type', value: isBeach ? 'beach' : 'indoor' },
          { type: 'in', column: `connection_pins->>${key}`, value: stored },
          // Optional: the match the caller is about to write to (roster
          // upload). The PIN must then belong to THAT match, not any.
          ...(matchExternalId !== null ? [{ type: 'eq', column: 'external_id', value: matchExternalId }] : []),
          ...(gameN !== null ? [{ type: 'eq', column: 'game_n', value: gameN }] : [])
        ],
        order: [{ column: 'scheduled_at', ascending: false, nullsFirst: false }]
      }
    }, { internal: true, maxRows })
    if (status !== 200) return { ok: false }
    for (const m of out.data || []) if (!found.has(m.id)) found.set(m.id, m)
  }
  // The order of one scan of every key: newest scheduled first, none last
  const at = (m) => {
    const t = m.scheduled_at ? Date.parse(m.scheduled_at) : NaN
    return Number.isNaN(t) ? -Infinity : t
  }
  const data = [...found.values()].sort((a, b) => at(b) - at(a))
  // constant time; the stored PIN may be hashed (lib/pinHash.js, hashed
  // under its connection_pins key): the typed PIN's hash is computed
  // once per key
  const pinMatchers = cfg.pinKeys.map((k) => [k, pins.matcher(k, pinStr)])
  const pinOf = (m) => pinMatchers.some(([k, matches]) => matches((m.connection_pins || {})[k]))
  const row = data.find(m => {
    const conns = m.connections || {}
    if (!OPEN_STATUSES.includes(m.status)) return false
    if (cfg.enabledKey && !conns[cfg.enabledKey]) return false
    if (skip && skip(m)) return false
    return pinOf(m)
  })
  if (row || !reportClosed) return { ok: true, row: row || null }
  const closedRow = data.find((m) => !(skip && skip(m)) && pinOf(m))
  return { ok: true, row: null, closed: closedRow ? (ENDED_STATUSES.includes(closedRow.status) ? 'ended' : 'not-enabled') : null }
}

/**
 * Is `matchExternalId` a match validate-connection-pin compares PINs with (a
 * setup / live match of `sport`)? After a wrong PIN for a named match: one
 * that is not has no PIN to guess. Never throws.
 * @returns {Promise<boolean|null>} null: the database failed
 */
export async function isConnectionPinMatch ({ runQuery, sport, matchExternalId }) {
  try {
    const { status, body } = await runQuery({
      table: 'matches',
      action: 'select',
      params: {
        columns: 'id',
        filters: [
          { type: 'eq', column: 'external_id', value: matchExternalId },
          { type: 'in', column: 'status', value: ['setup', 'live'] },
          { type: 'eq', column: 'sport_type', value: sport === 'beach' ? 'beach' : 'indoor' }
        ],
        limit: 1
      }
    }, { internal: true })
    if (status !== 200) return null
    return (body.data || []).length > 0
  } catch {
    return null
  }
}

/**
 * The match token secret of this environment: OV_MATCH_TOKEN_SECRET, else one
 * derived from OV_PIN_SECRET (tokens then survive restarts with no extra
 * setting), else null (random per process). Throws on a set but too short
 * OV_MATCH_TOKEN_SECRET, like OV_PIN_SECRET does.
 */
export function matchTokenSecretFromEnv (env = process.env) {
  const own = env.OV_MATCH_TOKEN_SECRET ? String(env.OV_MATCH_TOKEN_SECRET) : ''
  if (own) {
    if (own.length < MIN_TOKEN_SECRET_LENGTH) throw new TypeError(`OV_MATCH_TOKEN_SECRET must be at least ${MIN_TOKEN_SECRET_LENGTH} characters`)
    return own
  }
  const pinSecret = env.OV_PIN_SECRET ? String(env.OV_PIN_SECRET) : ''
  if (pinSecret.length >= MIN_TOKEN_SECRET_LENGTH) return createHmac('sha256', pinSecret).update('ov-match-token-secret:v1', 'utf8').digest('base64url')
  return null
}
const TOKEN_RE = /^v1\.([A-Za-z0-9_-]{1,1024})\.([A-Za-z0-9_-]{43})$/

function safeEqual (a, b) {
  const x = Buffer.from(String(a), 'utf8')
  const y = Buffer.from(String(b), 'utf8')
  return x.length === y.length && timingSafeEqual(x, y)
}

/**
 * @param {{ secret?: string|null, ttlMs?: number, now?: () => number }} [options]
 *        secret: at least 32 characters (a shorter one throws); none = random per process
 */
export function createMatchTokens ({ secret = null, ttlMs = MATCH_TOKEN_TTL_MS, now = Date.now } = {}) {
  if (secret && String(secret).length < MIN_TOKEN_SECRET_LENGTH) {
    throw new TypeError(`match token secret must be at least ${MIN_TOKEN_SECRET_LENGTH} characters`)
  }
  const key = secret ? String(secret) : randomBytes(32).toString('base64url')
  const sign = (body) => createHmac('sha256', key).update(`ov-match-access:${body}`, 'utf8').digest('base64url')
  const fingerprint = (pin) => createHmac('sha256', key).update(`ov-match-pin-fp:${pinText(pin)}`, 'utf8').digest('base64url').slice(0, 22)
  // of the PIN's stored form (matches.connection_pins, maybe hashed): what /api/db can compare
  const storedFingerprint = (stored) => createHmac('sha256', key).update(`ov-match-pin-stored:${pinText(stored)}`, 'utf8').digest('base64url').slice(0, 22)

  /**
   * A token for one match key (room key = external_id), bound to `role`; with
   * `pin` (the PIN just proved) it carries that PIN's fingerprint, with
   * `storedPin` (its matches.connection_pins value) that one's as well.
   * `matchUuid` (matches.id) is the database audience: only a token checked
   * against the database row (validate-connection-pin) carries it, and only
   * such a token unlocks that row on /api/db (stillGrantsRow). A token from a
   * relay room's own PINs (the relay's validate-pin) grants the relay copy only.
   */
  function issue ({ matchKey, role = 'viewer', matchUuid = null, pin = null, storedPin = null }) {
    if (typeof matchKey !== 'string' || !matchKey) return null
    const payload = { m: matchKey, r: String(role).slice(0, 20), exp: now() + ttlMs }
    if (typeof matchUuid === 'string' && matchUuid) payload.u = matchUuid
    if (pinText(pin)) payload.f = fingerprint(pin)
    if (pinText(storedPin)) payload.s = storedFingerprint(storedPin)
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
    return `v1.${body}.${sign(body)}`
  }

  /**
   * Does a verified token payload still grant the relayed match (the scorer's
   * Dexie match object)? Its role's connection must be on, and its PIN
   * fingerprint (if any) must match the role's current PIN.
   */
  function stillGrants (payload, match) {
    const role = payload && isTokenRole(payload.r) ? TOKEN_ROLES[payload.r] : null
    if (!role || !match || typeof match !== 'object') return false
    const enabledKey = firstPresent(match, role.enabled)
    if (!enabledKey || match[enabledKey] !== true) return false
    const current = firstPin(match, role.pin)
    if (payload.f && current && !safeEqual(fingerprint(current), payload.f)) return false
    return true
  }

  /**
   * The same for a matches row on /api/db: the token must come from the
   * database's PIN check of this row (payload.u, matches.id), its role's
   * connections flag must be on, and when it carries the stored PIN's
   * fingerprint, `storedPins` (the row's current connection_pins) must still
   * hold that PIN (a changed PIN ends the token). Without `storedPins` such a
   * token grants nothing. Tokens issued before the fingerprint was added
   * (no payload.s) keep the flag check until they expire.
   */
  function stillGrantsRow (payload, row, storedPins = null) {
    const role = payload && isTokenRole(payload.r) ? TOKEN_ROLES[payload.r] : null
    if (!role || typeof payload.u !== 'string' || !payload.u || !row || typeof row !== 'object') return false
    if (has(row, 'id') && row.id !== payload.u) return false
    const conns = row.connections
    if (!conns || typeof conns !== 'object' || conns[role.dbEnabled] !== true) return false
    if (!payload.s) return true
    if (!storedPins || typeof storedPins !== 'object') return false
    return role.dbPins.some((k) => pinText(storedPins[k]) !== '' && safeEqual(storedFingerprint(storedPins[k]), payload.s))
  }

  /**
   * Did the token prove exactly `pin` (its PIN fingerprint)? A token lets its
   * tablet past a locked range only to re-check the PIN it proved: after the
   * scorer changed the PIN, every other PIN sent with it is a guess (S1-1).
   */
  function provesPin (payload, pin) {
    return !!payload && typeof payload.f === 'string' && pinText(pin) !== '' && safeEqual(fingerprint(pin), payload.f)
  }

  /** The payload of a valid, unexpired token, else null. Never throws. */
  function verify (token) {
    if (typeof token !== 'string') return null
    const m = TOKEN_RE.exec(token.trim())
    if (!m) return null
    if (!safeEqual(sign(m[1]), m[2])) return null
    try {
      const p = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'))
      if (!p || typeof p.m !== 'string' || !Number.isFinite(p.exp) || p.exp <= now()) return null
      return p
    } catch {
      return null
    }
  }

  /** Does the token grant `matchKey`? */
  function grants (token, matchKey) {
    const p = verify(token)
    return !!p && matchKey != null && p.m === String(matchKey)
  }

  return { issue, verify, grants, stillGrants, stillGrantsRow, provesPin, ttlMs }
}

/**
 * The PINs of a relayed match (the scorer's Dexie match object) by PIN type,
 * as [type, pin] pairs, under the names the PIN failure budget counts them
 * by (validate-connection-pin's types, 'game' for the game PIN; on a beach
 * match the home / away wire fields are its team1 / team2 benches). With
 * `open` (default) only those pinGrantsAccess accepts: the referee PIN while
 * the referee connection is on, a team's bench PIN while that bench
 * connection is on, and the game PIN; else every PIN the match carries.
 */
export function relayPinsByType (match, { sport = 'indoor', open = true } = {}) {
  if (!match || typeof match !== 'object') return []
  const beach = sport === 'beach'
  const out = []
  const add = (type, on, pin) => {
    const s = pinText(pin)
    if (s && (on || !open)) out.push([type, s])
  }
  add('referee', match.refereeConnectionEnabled === true, match.refereePin)
  add(beach ? 'bench_team1' : 'bench_home', match.homeTeamConnectionEnabled === true, match.homeTeamPin)
  add(beach ? 'bench_team2' : 'bench_away', match.awayTeamConnectionEnabled === true, match.awayTeamPin)
  add('bench_team1', match.team1TeamConnectionEnabled === true, firstPin(match, ['team1Pin', 'team1TeamPin']))
  add('bench_team2', match.team2TeamConnectionEnabled === true, firstPin(match, ['team2Pin', 'team2TeamPin']))
  add('game', true, match.gamePin != null && match.gamePin !== '' ? match.gamePin : match.game_pin)
  return out
}

/**
 * The PIN type `pin` proves for a relayed match (pinGrantsAccess's rules),
 * among `types` only when given (the PIN failure budget leaves locked types
 * out), else null. Constant-time compares, every candidate compared.
 */
export function pinTypeOf (match, pin, { sport = 'indoor', types = null } = {}) {
  const p = pinText(pin)
  if (!p) return null
  let hit = null
  for (const [type, stored] of relayPinsByType(match, { sport })) {
    if (types && !types.includes(type)) continue
    if (safeEqual(stored, p) && hit === null) hit = type
  }
  return hit
}

/**
 * Does `pin` prove access to a relayed match (the scorer's Dexie match object)?
 * Accepted: the referee PIN while the referee connection is on, a team's bench
 * PIN while that bench connection is on, and the game PIN (the scorer's own
 * devices). Beach matches name their teams team1 / team2 (see TOKEN_ROLES).
 * Constant-time compares. A match without any of these PINs grants nothing
 * (there is no PIN step to have passed).
 */
export function pinGrantsAccess (match, pin) {
  return pinTypeOf(match, pin) !== null
}

/**
 * Which role a PIN proves for a relayed match (bench requests,
 * lib/benchRequests.js): 'referee' (referee PIN, referee connection on),
 * 'home' / 'away' (that bench's PIN while its connection is on), else null.
 * The game PIN is the scorer's own and proves no bench.
 */
export function pinRoleOf (match, pin) {
  const p = pinText(pin)
  if (!p || !match || typeof match !== 'object') return null
  const same = (v) => {
    const s = pinText(v)
    return !!s && safeEqual(s, p)
  }
  if (match.homeTeamConnectionEnabled === true && same(match.homeTeamPin)) return 'home'
  if (match.awayTeamConnectionEnabled === true && same(match.awayTeamPin)) return 'away'
  if (match.refereeConnectionEnabled === true && same(match.refereePin)) return 'referee'
  return null
}

/** The bench team / referee a match token was issued for (indoor roles), else null. */
export function tokenRoleOf (payload) {
  const r = payload?.r
  if (r === 'bench_home' || r === 'homeTeam') return 'home'
  if (r === 'bench_away' || r === 'awayTeam') return 'away'
  if (r === 'referee') return 'referee'
  return null
}
