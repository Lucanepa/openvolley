/**
 * beachTournaments — OpenBeach tournaments on the server: tournaments,
 * courts, draws, entries, the double-elimination bracket, the schedule,
 * manual results and the final ranking
 * (~/ov-ops/openbeach-separation-tournaments-PLAN.md section 3, phase T1;
 * docs/beach-tournaments-spec.md; db/014_beach_tournaments.sql).
 *
 * Who may do what (the beach roles of lib/access.js; never the app the client
 * says it is):
 *   read     the global admin, a beach:competition_manager, a beach:scorer.
 *            A tournament in 'draft' only for its editors; 'archived' is not
 *            listed for scorers.
 *   create   beach:competition_manager or the global admin
 *   edit     the global admin, or a beach:competition_manager who created
 *            the tournament or is one of its co-managers (a co-manager is
 *            invited by address and accepts: POST tournaments/:id/managers,
 *            GET invites, POST invites/:id/accept; PERM-18)
 * The public projection (publicTournament) shows names and countries only,
 * never licence numbers, dates of birth, emails or account ids (decision D9),
 * and only for tournaments marked public and no longer in draft.
 *
 * Every handler returns { status, body } and never throws (a database error
 * is 503 OV_DB_UNAVAILABLE). Every write is audit-logged with app 'beach'.
 *
 * Results: a manual result (or a walkover, retirement, forfeit) finishes a
 * tournament match; the whole draw is then recomputed from its results (who
 * plays which match, 'ready' when both teams are known, the final ranks), so
 * entering or withdrawing a result is idempotent. A result whose dependent
 * matches have already been called, started or ended cannot be changed or
 * withdrawn (409 OV_BRACKET_LOCKED): the bracket is never rewritten under a
 * running match.
 *
 * On court: until a court tablet links its scored match (phase T3), the
 * server learns that a match was called or started only from the manager
 * (POST tmatches/:id/status, manager-beach's Start). A re-plan also keeps
 * the slot of a match whose slot has begun and whose pairs are known, even
 * when nobody pressed Start: it is most likely being played. Corrections
 * do not take the clock for a start (results typed in after the day from
 * paper sheets would be locked for good): only a started match locks its
 * pairs.
 */

import { fail, invalid, isUuid, notFound, ok, unavailable } from './accounts.js'
import { accessForSport } from './access.js'
import { DE_MAX_TEAMS, DE_MIN_TEAMS, boardSizeFor, doubleElimination, drawWarnings, entryOfSource } from './beachBracket.js'
import { daysBetween, minutesOf, scheduleMatches, slotIssues } from './beachSchedule.js'
import { CONTROL_RE, fold, importHash, normalizeImport, planImport } from './beachImport.js'
import { connectClient } from './pgClient.js'
import { createAttemptLimiter } from './matchRestore.js'
import { gzip } from 'node:zlib'
import { promisify } from 'node:util'

const gzipAsync = promisify(gzip)

export const TOURNAMENT_STATUSES = Object.freeze(['draft', 'published', 'live', 'finished', 'archived'])
export const DRAW_GENDERS = Object.freeze(['men', 'women', 'mixed'])
export const ENTRY_STATUSES = Object.freeze(['registered', 'withdrawn', 'replaced', 'dq'])
export const RESULT_KINDS = Object.freeze(['played', 'retired', 'forfeit', 'walkover'])
// statuses of a tournament match that has not begun (its slot and teams may still move)
const OPEN_STATUSES = ['scheduled', 'ready']
// statuses that lock a match's teams (called, running or ended, or linked to a scored match)
const LOCKED_STATUSES = ['called', 'in_progress', 'finished', 'walkover']
const PUBLIC_STATUSES = ['published', 'live', 'finished', 'archived']
const LISTED_FOR_READERS = ['published', 'live', 'finished']
// The draws of one tournament, by hand and by an import: with at most 32
// pairs a draw (62 matches), the planner and the import see at most 2480
// matches. Nothing capped them, and one schedule run of a tournament built
// far beyond any real one held the shared backend for seconds.
export const MAX_DRAWS = 40
// The pairs of a tournament (PERM-02): nothing capped them, and the import
// (600 rows a call) filled one with 24000 that the anonymous public page
// serialised on every request until the shared backend ran out of memory.
// A draw holds at most ENTRIES_PER_DRAW_MAX registered pairs (a bracket
// takes 32, a seed goes to 128) and a tournament at most
// TOURNAMENT_ENTRIES_MAX entries of any status (withdrawn rows stay, and the
// editors' read and the import load them too): by hand (409 OV_DRAW_FULL /
// OV_TOURNAMENT_ENTRIES_FULL) and by the import (row errors draw_full /
// tournament_full). A tournament already beyond them stays readable; only
// new pairs are refused.
export const ENTRIES_PER_DRAW_MAX = 256
export const TOURNAMENT_ENTRIES_MAX = 1024
// The editors' read of a tournament answers at most this many entries
// (entries_truncated: true beyond; only a tournament from before the caps)
export const ENTRIES_READ_MAX = 4 * TOURNAMENT_ENTRIES_MAX
// The anonymous public page (publicTournament): its answer is serialised and
// gzipped once per tournament and cache period, never per request, and is
// at most PUBLIC_MAX_BYTES (beyond: the players' names go, then the lists;
// truncated: true). The cache holds at most PUBLIC_CACHE_MAX_BYTES.
export const PUBLIC_MAX_BYTES = 1024 * 1024
export const PUBLIC_CACHE_MAX_BYTES = 32 * 1024 * 1024
const PUBLIC_CACHE_MAX_SLUGS = 500
// Co-managers (PERM-18): an invitation by address, the same for every
// address; the invited beach competition manager accepts it (GET
// /api/beach/invites, POST /api/beach/invites/:id/accept) and only then is a
// co-manager. Open invitations per tournament, and how long one stays open.
export const MAX_OPEN_INVITES = 50
export const INVITE_TTL_DAYS = 30
// Per account and minute: schedule runs and imports (dry runs too), and
// co-manager additions
export const HEAVY_CALLS_PER_MINUTE = 30
export const MANAGER_ADDS_PER_MINUTE = 10

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const COUNTRY_RE = /^[A-Z]{3}$/
const EMAIL_RE = /^[^\s@\u0000-\u001F\u007F]+@[^\s@\u0000-\u001F\u007F]+\.[^\s@\u0000-\u001F\u007F]+$/
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const iso = (v) => (v instanceof Date ? v.toISOString() : (v ?? null))
const day = (v) => (v instanceof Date
  ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`
  : (v ?? null))
const hhmm = (v) => (typeof v === 'string' ? v.slice(0, 5) : v ?? null)

const FORBIDDEN = () => fail(403, 'OV_FORBIDDEN', 'You do not have access to this')
const METHOD_NOT_ALLOWED = () => fail(405, 'OV_METHOD_NOT_ALLOWED', 'Method not allowed')
const LOCKED = (details) => fail(409, 'OV_BRACKET_LOCKED', 'A match that depends on this one has already begun', details)
const STARTED = () => fail(409, 'OV_DRAW_STARTED', 'Matches of this draw have already begun')
// the bracket was drawn again (or reset) while the request waited for the draw: its matches have new ids
const REPLACED = () => notFound('This match was replaced (the bracket was drawn again); reload')
const FULL = () => fail(409, 'OV_TOURNAMENT_FULL', `A tournament has at most ${MAX_DRAWS} draws`, { max_draws: MAX_DRAWS })
const DRAW_FULL = () => fail(409, 'OV_DRAW_FULL', `A draw has at most ${ENTRIES_PER_DRAW_MAX} registered pairs`, { max_entries: ENTRIES_PER_DRAW_MAX })
const ENTRIES_FULL = () => fail(409, 'OV_TOURNAMENT_ENTRIES_FULL', `A tournament has at most ${TOURNAMENT_ENTRIES_MAX} entries`, { max_entries: TOURNAMENT_ENTRIES_MAX })
const TOO_MANY = () => fail(429, 'OV_TOO_MANY_ATTEMPTS', 'Too many requests. Please wait a minute.')

function validDay (s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

/** Optional text: { value } (undefined = absent, null = cleared) or { error }. */
function text (raw, max, { required = false, min = 1 } = {}) {
  if (raw === undefined) return required ? { error: 'required' } : { value: undefined }
  if (raw === null || (typeof raw === 'string' && raw.trim() === '')) return required ? { error: 'required' } : { value: null }
  if (typeof raw !== 'string') return { error: 'must be text' }
  const s = raw.trim()
  // NUL is refused by Postgres (a 503 instead of this 400); the other control characters are no text either
  if (CONTROL_RE.test(s)) return { error: 'no control characters' }
  if (s.length < min) return { error: `at least ${min} characters` }
  if (s.length > max) return { error: `at most ${max} characters` }
  return { value: s }
}
const bool = (raw) => (raw === undefined ? { value: undefined } : typeof raw === 'boolean' ? { value: raw } : { error: 'true or false' })
const intIn = (raw, min, max, { nullable = false } = {}) => {
  if (raw === undefined) return { value: undefined }
  if (raw === null && nullable) return { value: null }
  const n = Number(raw)
  return Number.isInteger(n) && n >= min && n <= max ? { value: n } : { error: `an integer from ${min} to ${max}` }
}
const oneOf = (raw, list) => (raw === undefined ? { value: undefined } : list.includes(raw) ? { value: raw } : { error: list.join(', ') })

/** Collects field values or the first error as a 400 answer. */
function fields () {
  const out = {}
  let error = null
  return {
    out,
    get error () { return error },
    set (name, r) {
      if (error) return
      if (r.error) error = invalid(`${name}: ${r.error}`)
      else if (r.value !== undefined) out[name] = r.value
    }
  }
}

/** A URL slug from a title: 'Züri Open 2026' -> 'zuri-open-2026'. */
export function slugify (title) {
  return String(title || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 72).replace(/-+$/g, '')
}

/** A player snapshot { first, last, licence, country } from a body value; { value } or { error }. */
function playerField (raw) {
  if (!isPlainObject(raw)) return { error: 'an object with first, last, licence, country' }
  const last = text(raw.last, 80, { required: true })
  if (last.error) return { error: `last: ${last.error}` }
  const first = text(raw.first, 80)
  if (first.error) return { error: `first: ${first.error}` }
  const licence = text(raw.licence, 40)
  if (licence.error) return { error: `licence: ${licence.error}` }
  let country = null
  if (raw.country != null && raw.country !== '') {
    if (typeof raw.country !== 'string' || !COUNTRY_RE.test(raw.country.trim().toUpperCase())) return { error: "country: 3 letters like 'SUI'" }
    country = raw.country.trim().toUpperCase()
  }
  return { value: { first: first.value ?? '', last: last.value, licence: licence.value ?? null, country } }
}

/** The default name of a pair: 'Muster/Beispiel'. */
const pairName = (p1, p2) => [p1?.last, p2?.last].filter(Boolean).join('/').slice(0, 120) || 'Pair'

/**
 * Beach scoring (21/21/15, best of 3, two points clear): null when `sets`
 * fits a result won by side `winner` (1 or 2), else the reason.
 * Retired and forfeit results take the sets played so far (may be none).
 */
export function setsError (sets, winner, kind, points = [21, 21, 15]) {
  if (kind === 'walkover') return sets == null || (Array.isArray(sets) && sets.length === 0) ? null : 'a walkover has no sets'
  if (sets == null) return kind === 'played' ? 'the sets are required' : null
  if (!Array.isArray(sets) || sets.length > 3) return 'at most 3 sets'
  let won = [0, 0]
  for (let i = 0; i < sets.length; i++) {
    const s = sets[i]
    if (!Array.isArray(s) || s.length !== 2 || !s.every((x) => Number.isInteger(x) && x >= 0 && x <= 99)) return `set ${i + 1}: two scores`
    if (kind !== 'played') continue
    const target = points[i] ?? points[points.length - 1]
    const [a, b] = s
    const hi = Math.max(a, b)
    const lo = Math.min(a, b)
    if (hi < target || hi - lo < 2 || (hi > target && hi - lo !== 2)) return `set ${i + 1}: ${a}:${b} is not a finished set`
    won = a > b ? [won[0] + 1, won[1]] : [won[0], won[1] + 1]
    if ((won[0] === 2 || won[1] === 2) && i < sets.length - 1) return 'the match was over after the second set'
  }
  if (kind === 'played') {
    if (won[winner - 1] !== 2) return 'the winner must win two sets'
  }
  return null
}

/** The CSV of a draw's final ranking (MyBeach order: rank, team, players, licences, countries). */
export function rankingCsv (rows) {
  const q = (v) => {
    const s = v == null ? '' : String(v)
    return /[",;\n\r]|^[=+\-@\t]/.test(s) ? `"${s.replace(/^([=+\-@\t])/, "'$1").replace(/"/g, '""')}"` : s
  }
  const head = ['Rank', 'Seed', 'Team', 'Player 1 last name', 'Player 1 first name', 'Player 1 licence', 'Player 1 country',
    'Player 2 last name', 'Player 2 first name', 'Player 2 licence', 'Player 2 country']
  const lines = [head.join(';')]
  for (const r of rows) {
    lines.push([r.final_rank, r.seed, r.name, r.player1?.last, r.player1?.first, r.player1?.licence, r.player1?.country,
      r.player2?.last, r.player2?.first, r.player2?.licence, r.player2?.country].map(q).join(';'))
  }
  return lines.join('\r\n') + '\r\n'
}

/**
 * @param {{ pool: import('pg').Pool, accounts: { audit: Function }, logger?: object, now?: () => number }} o
 */
export function createBeachTournaments ({ pool, accounts, logger = console, now = () => Date.now() } = {}) {
  const log = logger
  const heavyCalls = createAttemptLimiter({ max: HEAVY_CALLS_PER_MINUTE, windowMs: 60000, maxKeys: 10000 })
  const managerAdds = createAttemptLimiter({ max: MANAGER_ADDS_PER_MINUTE, windowMs: 60000, maxKeys: 10000 })

  // the tournaments a transaction wrote (its audit entries name them): their
  // public answers are built again once it has committed
  const txTouched = new WeakMap()
  async function withTx (fn) {
    const client = await connectClient(pool, log)
    const touched = new Set()
    txTouched.set(client, touched)
    try {
      await client.query('BEGIN')
      const out = await fn(client)
      await client.query('COMMIT')
      for (const id of touched) invalidatePublic(id)
      return out
    } catch (err) {
      try { await client.query('ROLLBACK') } catch { /* connection already gone */ }
      throw err
    } finally {
      txTouched.delete(client)
      client.release()
    }
  }
  async function guarded (where, fn) {
    try {
      return await fn()
    } catch (err) {
      if (err && err.__result) return err.__result
      if (err?.code === '23505' && /beach_tournaments_slug_key/.test(err.constraint || err.message || '')) {
        return fail(409, 'OV_SLUG_TAKEN', 'This web address is already taken')
      }
      if (err?.code === '23505' && /beach_courts_tournament_id_number_key/.test(err.constraint || '')) return invalid('courts: one number per court')
      // generate locks the tournament row, so this is a safety net: a retry gets the next free numbers
      if (err?.code === '23505' && /beach_tmatches_tournament_id_game_n_key/.test(err.constraint || '')) {
        return fail(409, 'OV_CONFLICT', 'Another change of this tournament came first; try again')
      }
      if (err?.code === '23514' || err?.code === '22P02' || err?.code === '22007' || err?.code === '22008') return invalid(String(err.message || '').slice(0, 200))
      log.error?.(`[beach] ${where} failed: ${err?.code || ''} ${String(err?.message || err).slice(0, 200)}`)
      return unavailable()
    }
  }
  const abort = (result) => Object.assign(new Error('abort'), { __result: result })
  const audit = (client, actorId, action, details) => {
    if (details?.tournament_id) txTouched.get(client)?.add(details.tournament_id)
    return accounts.audit(client, { actorId, action, details, app: 'beach' })
  }

  // ------------------------------------------------------------------ access
  const flagsOf = (access) => accessForSport(access, 'beach')
  /** The tournament row (locked when `forUpdate`) and whether the caller edits it. */
  async function tournamentFor (client, id, user, access, { forUpdate = false } = {}) {
    if (!isUuid(id)) return null
    const { rows } = await client.query(
      `SELECT t.*, EXISTS (SELECT 1 FROM public.beach_tournament_managers m WHERE m.tournament_id = t.id AND m.user_id = $2) AS co
         FROM public.beach_tournaments t WHERE t.id = $1 ${forUpdate ? 'FOR UPDATE OF t' : ''}`, [id, user.id])
    const t = rows[0]
    if (!t) return null
    const f = flagsOf(access)
    t.can_edit = !!access?.isAdmin || (f.canManageTeams && (t.created_by === user.id || t.co === true))
    t.can_read = t.can_edit || (f.canReadTeams && t.status !== 'draft')
    return t
  }
  /** Loads and checks the tournament: 404 when it is unknown or unreadable, 403 when it may not be changed. */
  async function requireTournament (client, id, user, access, { edit = false, forUpdate = false } = {}) {
    const t = await tournamentFor(client, id, user, access, { forUpdate })
    if (!t || !t.can_read) throw abort(notFound())
    if (edit && !t.can_edit) throw abort(FORBIDDEN())
    return t
  }
  /** The tournament id of a draw / entry / tournament match (or null). */
  async function tournamentIdOf (client, kind, id) {
    if (!isUuid(id)) return null
    const sql = {
      draw: 'SELECT tournament_id FROM public.beach_draws WHERE id = $1',
      entry: 'SELECT d.tournament_id FROM public.beach_entries e JOIN public.beach_draws d ON d.id = e.draw_id WHERE e.id = $1',
      tmatch: 'SELECT tournament_id FROM public.beach_tmatches WHERE id = $1'
    }[kind]
    const { rows } = await client.query(sql, [id])
    return rows[0]?.tournament_id ?? null
  }
  async function requireVia (client, kind, id, user, access, opts) {
    const tid = await tournamentIdOf(client, kind, id)
    if (!tid) throw abort(notFound())
    return requireTournament(client, tid, user, access, opts)
  }
  /**
   * Every draw of the tournament, locked (the tournament row locked first).
   * A result, a withdrawal and a Start lock their draw, not the tournament:
   * a check of the matches over the whole tournament holds these locks, so
   * it sees such a write committed, never one in flight.
   */
  async function lockDraws (client, tournamentId) {
    await client.query('SELECT id FROM public.beach_draws WHERE tournament_id = $1 ORDER BY created_at, id FOR UPDATE', [tournamentId])
  }

  // ------------------------------------------------------------------ shapes
  const tournamentOut = (t) => ({
    id: t.id,
    slug: t.slug,
    title: t.title,
    venue: t.venue ?? null,
    city: t.city ?? null,
    plus_code: t.plus_code ?? null,
    starts_on: day(t.starts_on),
    ends_on: day(t.ends_on),
    day_start: hhmm(t.day_start),
    day_end: hhmm(t.day_end),
    status: t.status,
    public: t.public === true,
    source: t.source,
    created_at: iso(t.created_at),
    updated_at: iso(t.updated_at),
    can_edit: t.can_edit === true
  })
  const drawOut = (d) => ({
    id: d.id,
    tournament_id: d.tournament_id,
    gender: d.gender,
    category: d.category,
    format: d.format,
    board_size: d.board_size ?? null,
    scoring: d.scoring,
    slot_minutes: d.slot_minutes,
    rest_minutes: d.rest_minutes,
    registration_end: iso(d.registration_end),
    coaching_allowed: d.coaching_allowed === true,
    sv_tournament_id: d.sv_tournament_id ?? null,
    status: d.status,
    created_at: iso(d.created_at)
  })
  const entryOut = (e) => ({
    id: e.id,
    draw_id: e.draw_id,
    seed: e.seed ?? null,
    team_id: e.team_id ?? null,
    name: e.name,
    player1: e.player1 || {},
    player2: e.player2 || {},
    sv_team_id: e.sv_team_id ?? null,
    wildcard: e.wildcard === true,
    late: e.late === true,
    status: e.status,
    final_rank: e.final_rank ?? null
  })
  const withoutLicence = (p) => ({ first: p?.first || '', last: p?.last || '', country: p?.country ?? null })
  const withoutLicences = (e) => ({ ...e, player1: withoutLicence(e.player1), player2: withoutLicence(e.player2) })
  const tmatchOut = (m) => ({
    id: m.id,
    draw_id: m.draw_id,
    game_n: m.game_n,
    code: m.code,
    phase: m.phase,
    round: m.round,
    position: m.position,
    wave: m.wave,
    source1: m.source1,
    source2: m.source2,
    entry1_id: m.entry1_id ?? null,
    entry2_id: m.entry2_id ?? null,
    winner_rank: m.winner_rank ?? null,
    loser_rank: m.loser_rank ?? null,
    court_id: m.court_id ?? null,
    scheduled_at: iso(m.scheduled_at),
    duration_min: m.duration_min ?? null,
    status: m.status,
    match_id: m.match_id ?? null,
    winner_entry_id: m.winner_entry_id ?? null,
    result: m.result ?? null,
    sets: m.sets ?? null,
    referee: m.referee ?? null,
    scorer: m.scorer ?? null
  })

  // ------------------------------------------------------------------ tournaments
  async function listTournaments ({ user, access }) {
    return guarded('list', async () => {
      const f = flagsOf(access)
      const { rows } = await pool.query(
        `SELECT t.*, ($2::boolean OR ($3::boolean AND (t.created_by = $1 OR EXISTS (
                  SELECT 1 FROM public.beach_tournament_managers m WHERE m.tournament_id = t.id AND m.user_id = $1)))) AS can_edit,
                (SELECT count(*)::int FROM public.beach_draws d WHERE d.tournament_id = t.id) AS draws
           FROM public.beach_tournaments t
          WHERE $2::boolean
             OR ($3::boolean AND (t.created_by = $1 OR EXISTS (
                  SELECT 1 FROM public.beach_tournament_managers m WHERE m.tournament_id = t.id AND m.user_id = $1)))
             OR t.status = ANY($4::text[])
          ORDER BY t.starts_on DESC, t.title
          LIMIT 300`,
        [user.id, !!access?.isAdmin, f.canManageTeams, LISTED_FOR_READERS])
      return ok({ tournaments: rows.map((t) => ({ ...tournamentOut(t), draws: t.draws })) })
    })
  }

  function tournamentFields (body, { partial }) {
    const f = fields()
    if (!isPlainObject(body)) return { error: invalid('body: must be an object') }
    f.set('title', text(body.title, 160, { required: !partial || has(body, 'title') }))
    if (has(body, 'slug') && body.slug !== null && body.slug !== '') {
      const s = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : ''
      f.set('slug', SLUG_RE.test(s) && s.length >= 3 && s.length <= 80 ? { value: s } : { error: "3 to 80 of a-z, 0-9 and '-'" })
    }
    f.set('venue', text(body.venue, 160))
    f.set('city', text(body.city, 120))
    f.set('plus_code', text(body.plus_code, 40))
    for (const k of ['starts_on', 'ends_on']) {
      if (!partial || has(body, k)) f.set(k, validDay(body[k]) ? { value: body[k] } : { error: 'YYYY-MM-DD' })
    }
    for (const k of ['day_start', 'day_end']) {
      if (has(body, k)) f.set(k, minutesOf(body[k]) != null ? { value: String(body[k]).slice(0, 5) } : { error: 'HH:MM' })
    }
    f.set('public', bool(body.public))
    if (partial) f.set('status', oneOf(body.status, TOURNAMENT_STATUSES))
    // where it came from: typed in, or the Excel/CSV upload (T2); 'swissvolley' is the server's (T5)
    else f.set('source', oneOf(body.source, ['manual', 'xlsx']))
    if (f.error) return { error: f.error }
    return { out: f.out }
  }
  const datesError = (t) => {
    if (t.starts_on && t.ends_on) {
      if (t.ends_on < t.starts_on) return invalid('ends_on: on or after starts_on')
      if (daysBetween(t.starts_on, t.ends_on).length > 15) return invalid('ends_on: at most 14 days after starts_on')
    }
    if (t.day_start && t.day_end && minutesOf(t.day_end) <= minutesOf(t.day_start)) return invalid('day_end: after day_start')
    return null
  }

  async function createTournament ({ user, access, body }) {
    if (!flagsOf(access).canManageTeams) return FORBIDDEN()
    const { out, error } = tournamentFields(body, { partial: false })
    if (error) return error
    const de = datesError(out)
    if (de) return de
    let courts = 0
    if (has(body, 'courts')) {
      const c = intIn(body.courts, 0, 40)
      if (c.error) return invalid(`courts: ${c.error}`)
      courts = c.value
    }
    return guarded('create', () => withTx(async (client) => {
      let slug = out.slug
      if (!slug) {
        const base = slugify(`${out.title} ${out.starts_on.slice(0, 4)}`) || `tournament-${out.starts_on}`
        slug = base.length >= 3 ? base : `${base}-cup`
        // the same title created at the same moment: one after the other (until
        // the commit), so the second sees the first's address and takes the
        // next one instead of failing on the unique key as "already taken"
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`beach_tournaments.slug:${slug}`])
        const { rows } = await client.query("SELECT slug FROM public.beach_tournaments WHERE slug = $1 OR slug LIKE $1 || '-%'", [slug])
        const taken = new Set(rows.map((r) => r.slug))
        for (let i = 2; taken.has(slug); i++) slug = `${base}-${i}`
      }
      const cols = ['slug', 'created_by', ...Object.keys(out).filter((k) => k !== 'slug')]
      const vals = [slug, user.id, ...cols.slice(2).map((k) => out[k])]
      const { rows: [t] } = await client.query(
        `INSERT INTO public.beach_tournaments (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, vals)
      for (let n = 1; n <= courts; n++) {
        await client.query('INSERT INTO public.beach_courts (tournament_id, number) VALUES ($1, $2)', [t.id, n])
      }
      await audit(client, user.id, 'tournament.create', { tournament_id: t.id, slug: t.slug, title: t.title })
      return ok({ tournament: tournamentOut({ ...t, can_edit: true }) }, 201)
    }))
  }

  async function getTournament ({ user, access, id }) {
    return guarded('get', async () => {
      const t = await requireTournament(pool, id, user, access)
      const [courts, draws, entries, tmatches, managers, invited] = await Promise.all([
        pool.query('SELECT * FROM public.beach_courts WHERE tournament_id = $1 ORDER BY number', [t.id]),
        pool.query('SELECT * FROM public.beach_draws WHERE tournament_id = $1 ORDER BY created_at, id', [t.id]),
        // bounded (PERM-02): a tournament from before the caps may hold more
        pool.query(`SELECT e.* FROM public.beach_entries e JOIN public.beach_draws d ON d.id = e.draw_id
                     WHERE d.tournament_id = $1 ORDER BY e.draw_id, e.seed NULLS LAST, e.created_at, e.id LIMIT $2`, [t.id, ENTRIES_READ_MAX + 1]),
        pool.query('SELECT * FROM public.beach_tmatches WHERE tournament_id = $1 ORDER BY game_n', [t.id]),
        t.can_edit
          ? pool.query(`SELECT u.id, u.email, nullif(trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), '') AS name,
                               (u.id = $2) AS creator
                          FROM auth.users u LEFT JOIN public.profiles p ON p.user_id = u.id
                         WHERE u.id = $2 OR u.id IN (SELECT user_id FROM public.beach_tournament_managers WHERE tournament_id = $1)
                         ORDER BY (u.id = $2) DESC, u.email`, [t.id, t.created_by])
          : { rows: [] },
        // the open invitations: the addresses the editors typed, the same for an
        // account and for none (PERM-18); a co-manager is listed once accepted
        t.can_edit ? openInvites(pool, t.id) : []
      ])
      const truncated = entries.rows.length > ENTRIES_READ_MAX
      return ok({
        tournament: tournamentOut(t),
        managers: managers.rows.map((m) => ({ id: m.id, email: m.email, name: m.name ?? null, creator: m.creator === true })),
        invited: invited.map((i) => ({ id: i.id, email: i.email, invited_at: iso(i.invited_at) })),
        courts: courts.rows.map((c) => ({ id: c.id, number: c.number, name: c.name ?? null, active: c.active, flex: c.flex })),
        draws: draws.rows.map(drawOut),
        // licences only for editors (section 2: "ranking with licences: editors")
        entries: entries.rows.slice(0, ENTRIES_READ_MAX).map((e) => (t.can_edit ? entryOut(e) : withoutLicences(entryOut(e)))),
        ...(truncated ? { entries_truncated: true } : {}),
        matches: tmatches.rows.map(tmatchOut)
      })
    })
  }

  async function updateTournament ({ user, access, id, body }) {
    const { out, error } = tournamentFields(body, { partial: true })
    if (error) return error
    return guarded('update', () => withTx(async (client) => {
      const t = await requireTournament(client, id, user, access, { edit: true, forUpdate: true })
      const merged = { starts_on: day(t.starts_on), ends_on: day(t.ends_on), day_start: hhmm(t.day_start), day_end: hhmm(t.day_end), ...out }
      const de = datesError(merged)
      if (de) throw abort(de)
      const keys = Object.keys(out)
      if (!keys.length) return ok({ tournament: tournamentOut(t) })
      const { rows: [u] } = await client.query(
        `UPDATE public.beach_tournaments SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`,
        [t.id, ...keys.map((k) => out[k])])
      await audit(client, user.id, 'tournament.update', { tournament_id: t.id, fields: keys, ...(out.status ? { status: out.status } : {}) })
      return ok({ tournament: tournamentOut({ ...u, can_edit: true }) })
    }))
  }

  async function deleteTournament ({ user, access, id }) {
    return guarded('delete', () => withTx(async (client) => {
      const t = await requireTournament(client, id, user, access, { edit: true, forUpdate: true })
      await lockDraws(client, t.id)
      const { rows } = await client.query(
        'SELECT 1 FROM public.beach_tmatches WHERE tournament_id = $1 AND (match_id IS NOT NULL OR status = ANY($2::text[])) LIMIT 1',
        [t.id, LOCKED_STATUSES])
      if (rows.length) throw abort(STARTED())
      await client.query('DELETE FROM public.beach_tournaments WHERE id = $1', [t.id])
      await audit(client, user.id, 'tournament.delete', { tournament_id: t.id, slug: t.slug, title: t.title })
      return ok({ id: t.id })
    }))
  }

  // ------------------------------------------------------------------ co-managers (PERM-18)
  const INVITES_SQL = 'public.beach_tournament_invites'
  const INVITE_OPEN = `invited_at > now() - interval '${INVITE_TTL_DAYS} days'`
  /**
   * Expired invitations go (every tournament's: a small table; privacy
   * section 10). Run by an invitation and by an invitee's list, which every
   * beach competition manager's Tournaments tab asks for.
   */
  const sweepInvites = (db) => db.query(`DELETE FROM ${INVITES_SQL} WHERE NOT (${INVITE_OPEN})`)
  /** The open invitations of a tournament (db/055), oldest first. */
  async function openInvites (db, tournamentId) {
    const { rows } = await db.query(
      `SELECT id, email, invited_at FROM ${INVITES_SQL} WHERE tournament_id = $1 AND ${INVITE_OPEN} ORDER BY invited_at, email`, [tournamentId])
    return rows
  }

  /**
   * POST managers { email }: an invitation to co-manage the tournament,
   * kept by address (db/055 beach_tournament_invites, open
   * INVITE_TTL_DAYS days). The answer, the audit entry and the invitations
   * list (getTournament `invited`) are the same for every address: no
   * account is looked up here. Before, only a beach competition manager's
   * address was added at once and listed, so the managers list told which
   * addresses held such an account (PERM-18). The invited beach competition
   * manager accepts (acceptInvite) and is a co-manager only then. An address
   * that already manages the tournament gets no invitation. The global admin
   * edits every tournament anyway and is no co-manager.
   */
  async function addManager ({ user, access, id, body }) {
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
    if (!EMAIL_RE.test(email) || email.length > 254) return invalid('email: an email address')
    if (managerAdds.isLimited(user.id)) return TOO_MANY()
    return guarded('add-manager', () => withTx(async (client) => {
      const t = await requireTournament(client, id, user, access, { edit: true, forUpdate: true })
      await sweepInvites(client)
      // one of its managers already (the creator or a co-manager; the editors see them listed anyway)
      const { rows: managing } = await client.query(
        `SELECT 1 FROM auth.users u
          WHERE lower(u.email) = $1 AND (u.id = $2 OR u.id IN (SELECT user_id FROM public.beach_tournament_managers WHERE tournament_id = $3))`,
        [email, t.created_by, t.id])
      if (!managing.length) {
        const { rows: [{ n }] } = await client.query(`SELECT count(*)::int AS n FROM ${INVITES_SQL} WHERE tournament_id = $1 AND email <> $2`, [t.id, email])
        if (n >= MAX_OPEN_INVITES) throw abort(fail(409, 'OV_TOO_MANY_INVITES', `A tournament has at most ${MAX_OPEN_INVITES} open invitations`, { max_invites: MAX_OPEN_INVITES }))
        // invited again: the invitation is open for the full time again
        await client.query(
          `INSERT INTO ${INVITES_SQL} (tournament_id, email, invited_by) VALUES ($1, $2, $3)
           ON CONFLICT (tournament_id, email) DO UPDATE SET invited_at = now(), invited_by = EXCLUDED.invited_by`, [t.id, email, user.id])
      }
      await audit(client, user.id, 'tournament.managers', { tournament_id: t.id, op: 'invite' })
      return ok({ requested: true })
    }))
  }

  /** DELETE tournaments/:id/invites/:inviteId: an editor withdraws an open invitation. */
  async function removeInvite ({ user, access, id, inviteId }) {
    return guarded('remove-invite', () => withTx(async (client) => {
      const t = await requireTournament(client, id, user, access, { edit: true, forUpdate: true })
      const r = await client.query(`DELETE FROM ${INVITES_SQL} WHERE tournament_id = $1 AND id = $2`, [t.id, inviteId])
      if (!r.rowCount) throw abort(notFound())
      await audit(client, user.id, 'tournament.managers', { tournament_id: t.id, op: 'invite_withdrawn' })
      return ok({ id: inviteId })
    }))
  }

  /** The caller's address (lower case) and whether it is a beach competition manager (the role, not the admin's rights). */
  async function inviteeOf (db, user, access) {
    const { rows: [u] } = await db.query('SELECT lower(email) AS email FROM auth.users WHERE id = $1', [user.id])
    const manager = (flagsOf(access).roles || []).includes('beach:competition_manager')
    return { email: u?.email ?? null, manager }
  }

  /**
   * GET /api/beach/invites: the open invitations to the caller's own address
   * (a beach competition manager's; none for anyone else), with the
   * tournament and who invited.
   */
  async function listInvites ({ user, access }) {
    return guarded('list-invites', async () => {
      await sweepInvites(pool)
      const me = await inviteeOf(pool, user, access)
      if (!me.email || !me.manager) return ok({ invites: [] })
      const { rows } = await pool.query(
        `SELECT i.id, i.invited_at, t.id AS tournament_id, t.slug, t.title, t.starts_on, t.ends_on, t.status,
                nullif(trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), '') AS invited_by_name
           FROM ${INVITES_SQL} i JOIN public.beach_tournaments t ON t.id = i.tournament_id
           LEFT JOIN public.profiles p ON p.user_id = i.invited_by
          WHERE i.email = $1 AND i.${INVITE_OPEN}
          ORDER BY i.invited_at DESC, i.id
          LIMIT 100`, [me.email])
      return ok({
        invites: rows.map((r) => ({
          id: r.id,
          invited_at: iso(r.invited_at),
          invited_by: r.invited_by_name ?? null,
          tournament: { id: r.tournament_id, slug: r.slug, title: r.title, starts_on: day(r.starts_on), ends_on: day(r.ends_on), status: r.status }
        }))
      })
    })
  }

  /**
   * POST /api/beach/invites/:id/accept: the invited beach competition manager
   * becomes a co-manager (404 for an invitation that is not open, not to the
   * caller's address, or a caller without the role). The invitation goes.
   * POST /api/beach/invites/:id/decline: it goes, and nothing else.
   */
  async function answerInvite ({ user, access, id, accept }) {
    return guarded(accept ? 'accept-invite' : 'decline-invite', () => withTx(async (client) => {
      const me = await inviteeOf(client, user, access)
      if (!me.email || (accept && !me.manager)) throw abort(notFound())
      const { rows: [inv] } = await client.query(
        `SELECT i.id, i.tournament_id, i.invited_by FROM ${INVITES_SQL} i
          WHERE i.id = $1 AND i.email = $2 AND i.${INVITE_OPEN} FOR UPDATE`, [id, me.email])
      if (!inv) throw abort(notFound())
      const { rows: [t] } = await client.query('SELECT * FROM public.beach_tournaments WHERE id = $1 FOR UPDATE', [inv.tournament_id])
      if (!t) throw abort(notFound())
      await client.query(`DELETE FROM ${INVITES_SQL} WHERE id = $1`, [inv.id])
      if (accept && t.created_by !== user.id) {
        await client.query(
          'INSERT INTO public.beach_tournament_managers (tournament_id, user_id, added_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
          [t.id, user.id, inv.invited_by])
      }
      await audit(client, user.id, 'tournament.managers', { tournament_id: t.id, op: accept ? 'accept' : 'decline', ...(accept ? { added: user.id } : {}) })
      return accept ? ok({ tournament: tournamentOut({ ...t, can_edit: true }) }) : ok({ id: inv.id })
    }))
  }

  async function removeManager ({ user, access, id, userId }) {
    return guarded('remove-manager', () => withTx(async (client) => {
      const t = await requireTournament(client, id, user, access, { edit: true, forUpdate: true })
      const r = await client.query('DELETE FROM public.beach_tournament_managers WHERE tournament_id = $1 AND user_id = $2', [t.id, userId])
      if (!r.rowCount) throw abort(notFound())
      await audit(client, user.id, 'tournament.managers', { tournament_id: t.id, removed: userId })
      return ok({ id: userId })
    }))
  }

  /**
   * PUT courts: the full list [{ number, name, active, flex }]; courts left
   * out are removed (their open matches lose the court). A court on which a
   * match has begun or ended stays (409 OV_COURT_IN_USE: switch it off
   * instead): removing it would erase where that match was played.
   */
  async function putCourts ({ user, access, id, body }) {
    const list = body?.courts
    if (!Array.isArray(list) || list.length > 40) return invalid('courts: a list of at most 40 courts')
    const courts = []
    for (const [i, c] of list.entries()) {
      if (!isPlainObject(c)) return invalid(`courts[${i}]: an object`)
      const f = fields()
      f.set('number', intIn(c.number, 1, 99))
      f.set('name', text(c.name, 60))
      f.set('active', bool(c.active))
      f.set('flex', bool(c.flex))
      if (f.error) return f.error
      if (f.out.number === undefined) return invalid(`courts[${i}].number: required`)
      courts.push(f.out)
    }
    if (new Set(courts.map((c) => c.number)).size !== courts.length) return invalid('courts: one number per court')
    return guarded('courts', () => withTx(async (client) => {
      const t = await requireTournament(client, id, user, access, { edit: true, forUpdate: true })
      await lockDraws(client, t.id)
      const numbers = courts.map((c) => c.number)
      const { rows: used } = await client.query(
        `SELECT DISTINCT c.number FROM public.beach_courts c JOIN public.beach_tmatches m ON m.court_id = c.id
          WHERE c.tournament_id = $1 AND NOT (c.number = ANY($2::int[]))
            AND (m.match_id IS NOT NULL OR m.status = ANY($3::text[])) ORDER BY c.number`, [t.id, numbers, LOCKED_STATUSES])
      if (used.length) {
        throw abort(fail(409, 'OV_COURT_IN_USE', 'Matches were played on this court: switch it off instead', { courts: used.map((r) => r.number) }))
      }
      await client.query('DELETE FROM public.beach_courts WHERE tournament_id = $1 AND NOT (number = ANY($2::int[]))', [t.id, numbers])
      for (const c of courts) {
        await client.query(
          `INSERT INTO public.beach_courts (tournament_id, number, name, active, flex) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (tournament_id, number) DO UPDATE SET name = EXCLUDED.name, active = EXCLUDED.active, flex = EXCLUDED.flex`,
          [t.id, c.number, c.name ?? null, c.active ?? true, c.flex ?? false])
      }
      await audit(client, user.id, 'tournament.update', { tournament_id: t.id, fields: ['courts'], courts: numbers.length })
      const { rows } = await client.query('SELECT * FROM public.beach_courts WHERE tournament_id = $1 ORDER BY number', [t.id])
      return ok({ courts: rows.map((c) => ({ id: c.id, number: c.number, name: c.name ?? null, active: c.active, flex: c.flex })) })
    }))
  }

  // ------------------------------------------------------------------ draws
  function drawFields (body, { partial }) {
    if (!isPlainObject(body)) return { error: invalid('body: must be an object') }
    const f = fields()
    if (!partial || has(body, 'gender')) f.set('gender', oneOf(body.gender ?? null, DRAW_GENDERS))
    f.set('category', text(body.category, 20, { required: !partial || has(body, 'category') }))
    if (has(body, 'format') && body.format !== 'DE') f.set('format', { error: 'DE (double elimination) only in this version' })
    if (has(body, 'board_size')) f.set('board_size', body.board_size === null ? { value: null } : oneOf(body.board_size, [8, 16, 32]))
    f.set('slot_minutes', intIn(body.slot_minutes, 10, 240))
    f.set('rest_minutes', intIn(body.rest_minutes, 0, 240))
    f.set('coaching_allowed', bool(body.coaching_allowed))
    if (has(body, 'registration_end')) {
      const v = body.registration_end
      f.set('registration_end', v === null || v === '' ? { value: null }
        : typeof v === 'string' && !Number.isNaN(new Date(v).getTime()) ? { value: new Date(v).toISOString() } : { error: 'an ISO date-time or null' })
    }
    if (f.error) return { error: f.error }
    return { out: f.out }
  }

  /** A draw of the tournament with this category (any case) and gender, other than exceptId: one per pair (the import finds draws so). */
  async function drawTaken (client, tournamentId, category, gender, exceptId = null) {
    const { rows } = await client.query(
      `SELECT 1 FROM public.beach_draws
        WHERE tournament_id = $1 AND lower(category) = lower($2) AND gender IS NOT DISTINCT FROM $3
          AND ($4::uuid IS NULL OR id <> $4::uuid) LIMIT 1`, [tournamentId, category, gender, exceptId])
    return rows.length > 0
  }
  const DRAW_EXISTS = () => fail(409, 'OV_DRAW_EXISTS', 'The tournament already has a draw of this category and gender')

  async function createDraw ({ user, access, id, body }) {
    const { out, error } = drawFields(body, { partial: false })
    if (error) return error
    return guarded('create-draw', () => withTx(async (client) => {
      const t = await requireTournament(client, id, user, access, { edit: true, forUpdate: true })
      if (await drawTaken(client, t.id, out.category, out.gender ?? null)) throw abort(DRAW_EXISTS())
      const { rows: [{ draws }] } = await client.query('SELECT count(*)::int AS draws FROM public.beach_draws WHERE tournament_id = $1', [t.id])
      if (draws >= MAX_DRAWS) throw abort(FULL())
      const cols = Object.keys(out)
      const { rows: [d] } = await client.query(
        `INSERT INTO public.beach_draws (tournament_id, ${cols.join(', ')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING *`,
        [t.id, ...cols.map((k) => out[k])])
      await audit(client, user.id, 'tournament.draw', { tournament_id: t.id, draw_id: d.id, op: 'create', category: d.category, gender: d.gender })
      return ok({ draw: drawOut(d) }, 201)
    }))
  }

  async function lockDraw (client, drawId) {
    const { rows: [d] } = await client.query('SELECT * FROM public.beach_draws WHERE id = $1 FOR UPDATE', [drawId])
    if (!d) throw abort(notFound())
    return d
  }
  async function drawStarted (client, drawId) {
    const { rows } = await client.query(
      'SELECT 1 FROM public.beach_tmatches WHERE draw_id = $1 AND (match_id IS NOT NULL OR status = ANY($2::text[])) LIMIT 1',
      [drawId, LOCKED_STATUSES])
    return rows.length > 0
  }

  async function updateDraw ({ user, access, id, body }) {
    const { out, error } = drawFields(body, { partial: true })
    if (error) return error
    return guarded('update-draw', () => withTx(async (client) => {
      await requireVia(client, 'draw', id, user, access, { edit: true })
      const keys = Object.keys(out)
      const renamed = keys.some((k) => k === 'category' || k === 'gender')
      // a new category or gender: the tournament row first (as createDraw and
      // the import lock it before its draws), so two renames cannot pass each other
      if (renamed) await client.query('SELECT 1 FROM public.beach_tournaments WHERE id = (SELECT tournament_id FROM public.beach_draws WHERE id = $1) FOR UPDATE', [id])
      const d = await lockDraw(client, id)
      if (!keys.length) return ok({ draw: drawOut(d) })
      // the category, gender and board of a drawn bracket stay (regenerate first)
      if (d.status !== 'entries' && d.status !== 'seeded' && keys.some((k) => ['gender', 'board_size'].includes(k))) {
        throw abort(fail(409, 'OV_DRAW_DRAWN', 'Reset the bracket first'))
      }
      if (renamed) {
        if (await drawTaken(client, d.tournament_id, out.category ?? d.category, has(out, 'gender') ? out.gender : d.gender, d.id)) throw abort(DRAW_EXISTS())
      }
      const { rows: [u] } = await client.query(
        `UPDATE public.beach_draws SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`,
        [id, ...keys.map((k) => out[k])])
      await audit(client, user.id, 'tournament.draw', { tournament_id: d.tournament_id, draw_id: id, op: 'update', fields: keys })
      return ok({ draw: drawOut(u) })
    }))
  }

  async function deleteDraw ({ user, access, id }) {
    return guarded('delete-draw', () => withTx(async (client) => {
      await requireVia(client, 'draw', id, user, access, { edit: true })
      const d = await lockDraw(client, id)
      if (await drawStarted(client, id)) throw abort(STARTED())
      await client.query('DELETE FROM public.beach_draws WHERE id = $1', [id])
      await audit(client, user.id, 'tournament.draw', { tournament_id: d.tournament_id, draw_id: id, op: 'delete', category: d.category, gender: d.gender })
      return ok({ id })
    }))
  }

  // ------------------------------------------------------------------ entries
  /** The snapshot of a saved beach pair: { team, player1, player2 } (a player null when the pair has none) or null. */
  async function savedPair (client, teamId) {
    const { rows: [team] } = await client.query(
      `SELECT ct.id, ct.name FROM public.competition_teams ct JOIN public.competitions c ON c.id = ct.competition_id
        WHERE ct.id = $1 AND c.sport = 'beach'`, [teamId])
    if (!team) return null
    const { rows: players } = await client.query(
      `SELECT first_name, last_name, license_number, country FROM public.competition_players
        WHERE team_id = $1 ORDER BY number NULLS LAST, sort_order, last_name LIMIT 2`, [teamId])
    const snap = (p) => (p ? { first: p.first_name || '', last: p.last_name, licence: p.license_number ?? null, country: p.country ?? null } : null)
    return { team, player1: snap(players[0]), player2: snap(players[1]) }
  }
  /** Whether two player snapshots name the same player (the stored jsonb, or {} for none). */
  const samePlayer = (a, b) => ['first', 'last', 'licence', 'country'].every((k) => (a?.[k] || null) === (b?.[k] || null))

  function entryFields (body, { partial }) {
    if (!isPlainObject(body)) return { error: invalid('body: must be an object') }
    const f = fields()
    if (!partial) {
      if (body.team_id != null && !isUuid(body.team_id)) f.set('team_id', { error: 'a saved pair id' })
      else if (body.team_id != null) f.set('team_id', { value: body.team_id.toLowerCase() })
    } else if (has(body, 'team_id')) f.set('team_id', { error: 'cannot be changed' })
    f.set('name', text(body.name, 120))
    for (const k of ['player1', 'player2']) if (has(body, k)) f.set(k, playerField(body[k]))
    f.set('seed', intIn(body.seed, 1, 128, { nullable: true }))
    f.set('wildcard', bool(body.wildcard))
    f.set('late', bool(body.late))
    if (partial) f.set('status', oneOf(body.status, ENTRY_STATUSES))
    if (f.error) return { error: f.error }
    if (!partial && !f.out.team_id && !(f.out.player1 && f.out.player2)) return { error: invalid('team_id, or player1 and player2') }
    return { out: f.out }
  }

  /** The registered pairs of a draw and the entries of its tournament (the caller holds the tournament and the draw locked). */
  async function entryCounts (client, tournamentId, drawId) {
    const { rows: [n] } = await client.query(
      `SELECT count(*) FILTER (WHERE e.draw_id = $2 AND e.status = 'registered')::int AS draw, count(*)::int AS total
         FROM public.beach_entries e JOIN public.beach_draws d ON d.id = e.draw_id WHERE d.tournament_id = $1`, [tournamentId, drawId])
    return n
  }

  async function createEntry ({ user, access, id, body }) {
    const { out, error } = entryFields(body, { partial: false })
    if (error) return error
    return guarded('create-entry', () => withTx(async (client) => {
      // the tournament row first (as generate and the import): its entries are counted
      const t = await requireVia(client, 'draw', id, user, access, { edit: true, forUpdate: true })
      const d = await lockDraw(client, id)
      if (!['entries', 'seeded'].includes(d.status)) throw abort(fail(409, 'OV_DRAW_DRAWN', 'Reset the bracket first'))
      const counts = await entryCounts(client, t.id, id)
      if (counts.draw >= ENTRIES_PER_DRAW_MAX) throw abort(DRAW_FULL())
      if (counts.total >= TOURNAMENT_ENTRIES_MAX) throw abort(ENTRIES_FULL())
      const row = { ...out }
      if (out.team_id) {
        const pair = await savedPair(client, out.team_id)
        if (!pair) throw abort(invalid('team_id: not a saved beach pair'))
        const dup = await client.query("SELECT 1 FROM public.beach_entries WHERE draw_id = $1 AND team_id = $2 AND status = 'registered'", [id, out.team_id])
        if (dup.rows.length) throw abort(fail(409, 'OV_ENTRY_EXISTS', 'This pair is already entered'))
        row.player1 = out.player1 ?? pair.player1 ?? {}
        row.player2 = out.player2 ?? pair.player2 ?? {}
        row.name = out.name ?? pair.team.name
        // what was copied from the saved pair: a player typed here differs from it and is kept at the draw
        row.pair_snapshot = { player1: pair.player1 ?? {}, player2: pair.player2 ?? {} }
      }
      row.name = row.name ?? pairName(row.player1, row.player2)
      if (row.seed != null) {
        const taken = await client.query('SELECT 1 FROM public.beach_entries WHERE draw_id = $1 AND seed = $2', [id, row.seed])
        if (taken.rows.length) throw abort(invalid('seed: already taken'))
      }
      const cols = Object.keys(row)
      const vals = cols.map((k) => (['player1', 'player2', 'pair_snapshot'].includes(k) ? JSON.stringify(row[k]) : row[k]))
      const { rows: [e] } = await client.query(
        `INSERT INTO public.beach_entries (draw_id, ${cols.join(', ')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING *`,
        [id, ...vals])
      await audit(client, user.id, 'tournament.entry', { tournament_id: d.tournament_id, draw_id: id, entry_id: e.id, op: 'create', name: e.name })
      return ok({ entry: entryOut(e) }, 201)
    }))
  }

  async function updateEntry ({ user, access, id, body }) {
    const { out, error } = entryFields(body, { partial: true })
    if (error) return error
    return guarded('update-entry', () => withTx(async (client) => {
      await requireVia(client, 'entry', id, user, access, { edit: true })
      const { rows: [cur] } = await client.query('SELECT * FROM public.beach_entries WHERE id = $1', [id])
      const d = await lockDraw(client, cur.draw_id)
      const keys = Object.keys(out)
      if (!keys.length) return ok({ entry: entryOut(cur) })
      // once drawn: names may be corrected; seeds and withdrawals go through a new draw
      if (!['entries', 'seeded'].includes(d.status) && keys.some((k) => ['seed', 'status'].includes(k))) {
        throw abort(fail(409, 'OV_DRAW_DRAWN', 'Reset the bracket first'))
      }
      if (out.seed != null) {
        const taken = await client.query('SELECT 1 FROM public.beach_entries WHERE draw_id = $1 AND seed = $2 AND id <> $3', [cur.draw_id, out.seed, id])
        if (taken.rows.length) throw abort(invalid('seed: already taken'))
      }
      // a withdrawn pair registered again counts like a new one (the draw is locked)
      if (out.status === 'registered' && cur.status !== 'registered' && (await entryCounts(client, d.tournament_id, d.id)).draw >= ENTRIES_PER_DRAW_MAX) {
        throw abort(DRAW_FULL())
      }
      // a pair that is no longer registered gives up its seed
      if (out.status && out.status !== 'registered' && !keys.includes('seed')) {
        out.seed = null
        keys.push('seed')
      }
      const vals = keys.map((k) => (k === 'player1' || k === 'player2' ? JSON.stringify(out[k]) : out[k]))
      const { rows: [e] } = await client.query(
        `UPDATE public.beach_entries SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`, [id, ...vals])
      await audit(client, user.id, 'tournament.entry', { tournament_id: d.tournament_id, draw_id: d.id, entry_id: id, op: 'update', fields: keys })
      return ok({ entry: entryOut(e) })
    }))
  }

  async function deleteEntry ({ user, access, id }) {
    return guarded('delete-entry', () => withTx(async (client) => {
      await requireVia(client, 'entry', id, user, access, { edit: true })
      const { rows: [cur] } = await client.query('SELECT * FROM public.beach_entries WHERE id = $1', [id])
      const d = await lockDraw(client, cur.draw_id)
      if (!['entries', 'seeded'].includes(d.status)) throw abort(fail(409, 'OV_DRAW_DRAWN', 'Reset the bracket first'))
      await client.query('DELETE FROM public.beach_entries WHERE id = $1', [id])
      await audit(client, user.id, 'tournament.entry', { tournament_id: d.tournament_id, draw_id: d.id, entry_id: id, op: 'delete', name: cur.name })
      return ok({ id })
    }))
  }

  /** PUT seeds { order: [entryId, ...] }: seeds 1..n in this order; the other registered entries lose their seed. */
  async function putSeeds ({ user, access, id, body }) {
    const order = body?.order
    if (!Array.isArray(order) || order.length > 128 || !order.every(isUuid) || new Set(order).size !== order.length) {
      return invalid('order: entry ids, each once')
    }
    return guarded('seeds', () => withTx(async (client) => {
      await requireVia(client, 'draw', id, user, access, { edit: true })
      const d = await lockDraw(client, id)
      if (!['entries', 'seeded'].includes(d.status)) throw abort(fail(409, 'OV_DRAW_DRAWN', 'Reset the bracket first'))
      const { rows } = await client.query("SELECT id FROM public.beach_entries WHERE draw_id = $1 AND status = 'registered'", [id])
      const known = new Set(rows.map((r) => r.id))
      const ids = order.map((x) => x.toLowerCase())
      if (!ids.every((x) => known.has(x))) throw abort(invalid('order: registered entries of this draw only'))
      await client.query('UPDATE public.beach_entries SET seed = NULL WHERE draw_id = $1', [id])
      // one statement for the whole order (was one per entry); the ids are checked above to be this draw's, each once
      await client.query('UPDATE public.beach_entries e SET seed = o.n::int FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, n) WHERE e.id = o.id', [ids])
      await client.query("UPDATE public.beach_draws SET status = 'seeded' WHERE id = $1 AND status = 'entries'", [id])
      await audit(client, user.id, 'tournament.entry', { tournament_id: d.tournament_id, draw_id: id, op: 'seeds', count: ids.length })
      return ok({ seeded: ids.length })
    }))
  }

  // ------------------------------------------------------------------ the bracket
  /**
   * POST generate { dryRun?, board_size? }: the double-elimination bracket of
   * the draw's registered entries in seed order (unseeded ones after, by entry
   * time). dryRun answers the bracket and the warnings and writes nothing.
   * Writing replaces the draw's matches (only before any of them began),
   * freezes the seeds and refreshes the players copied from a saved pair that
   * nobody changed on the entry (writeBracket). Game numbers continue after
   * the tournament's other draws.
   */
  async function generate ({ user, access, id, body }) {
    const dryRun = body?.dryRun === true
    let boardSize
    if (body?.board_size != null) {
      if (![8, 16, 32].includes(body.board_size)) return invalid('board_size: 8, 16 or 32')
      boardSize = body.board_size
    }
    return guarded('generate', () => withTx(async (client) => {
      // the tournament row first: game numbers continue after its other draws,
      // so two draws of one tournament are generated one after the other
      const t = await requireVia(client, 'draw', id, user, access, { edit: true, forUpdate: true })
      const d = await lockDraw(client, id)
      if (await drawStarted(client, id)) throw abort(STARTED())
      const { rows: entries } = await client.query(
        "SELECT * FROM public.beach_entries WHERE draw_id = $1 AND status = 'registered' ORDER BY seed NULLS LAST, created_at, id", [id])
      const n = entries.length
      if (n < DE_MIN_TEAMS || n > DE_MAX_TEAMS) throw abort(fail(409, 'OV_DRAW_SIZE', `A double elimination needs ${DE_MIN_TEAMS} to ${DE_MAX_TEAMS} pairs`, { teams: n }))
      if (boardSize != null && boardSize < n) throw abort(invalid(`board_size: too small for ${n} pairs`))
      // board_size on the draw is the manager's choice (PATCH or this body),
      // never the size a previous generate derived; a stored choice that no
      // longer fits (late pairs) gives way to the smallest board that does
      const chosen = boardSize ?? (d.board_size != null && d.board_size >= n ? d.board_size : null)
      const size = chosen ?? boardSizeFor(n)
      const bracket = doubleElimination(n, { boardSize: size })
      const { rows: [{ courts }] } = await client.query('SELECT count(*)::int AS courts FROM public.beach_courts WHERE tournament_id = $1 AND active', [t.id])
      const warnings = drawWarnings({ teams: n, category: d.category, courts, boardSize: size })
      const { rows: [{ base }] } = await client.query(
        'SELECT coalesce(max(game_n), 0)::int AS base FROM public.beach_tmatches WHERE tournament_id = $1 AND draw_id <> $2', [t.id, id])
      const seeds = entries.map((e, i) => ({ id: e.id, seed: i + 1, name: e.name }))
      const preview = {
        board_size: size,
        teams: n,
        warnings,
        seeds,
        matches: bracket.matches.map((m) => ({ ...m, game_n: base + m.n }))
      }
      if (dryRun) return ok(preview)

      await writeBracket(client, { t, d, entries, matches: preview.matches, chosen })
      await audit(client, user.id, 'tournament.draw', { tournament_id: t.id, draw_id: id, op: 'generate', teams: n, board_size: size })
      return ok(preview)
    }))
  }

  /**
   * Writes a draw's bracket (inside the caller's transaction, the tournament
   * and the draw locked; generate and the import): replaces the draw's
   * matches with `matches` (doubleElimination's, with their game numbers),
   * seeds `entries` (the registered pairs) 1..n in their order, refreshes
   * from the saved pair each player the entry still holds as it was copied
   * (db/041 pair_snapshot: a correction made on the entry, a player typed
   * over the saved pair's or an import's stays; a saved pair without the
   * player changes nothing), stores `chosen` (the board the manager chose,
   * or null) and recomputes the draw.
   */
  async function writeBracket (client, { t, d, entries, matches, chosen }) {
    await client.query('DELETE FROM public.beach_tmatches WHERE draw_id = $1', [d.id])
    // only registered pairs keep a seed (a withdrawn one must not hold 1..n)
    await client.query("UPDATE public.beach_entries SET seed = NULL WHERE draw_id = $1 AND status <> 'registered' AND seed IS NOT NULL", [d.id])
    for (const [i, e] of entries.entries()) {
      const fresh = {}
      let copied = null
      if (e.team_id && isPlainObject(e.pair_snapshot)) {
        const pair = await savedPair(client, e.team_id)
        if (pair) {
          copied = { ...e.pair_snapshot }
          for (const k of ['player1', 'player2']) {
            if (pair[k] && samePlayer(e[k], e.pair_snapshot[k])) {
              fresh[k] = pair[k]
              copied[k] = pair[k]
            }
          }
        }
      }
      await client.query(
        `UPDATE public.beach_entries SET seed = $2, final_rank = NULL,
                player1 = coalesce($3::jsonb, player1), player2 = coalesce($4::jsonb, player2),
                pair_snapshot = coalesce($5::jsonb, pair_snapshot) WHERE id = $1`,
        [e.id, i + 1, fresh.player1 ? JSON.stringify(fresh.player1) : null, fresh.player2 ? JSON.stringify(fresh.player2) : null,
          copied ? JSON.stringify(copied) : null])
    }
    for (const m of matches) {
      await client.query(
        `INSERT INTO public.beach_tmatches (tournament_id, draw_id, game_n, code, phase, round, position, wave,
                                            source1, source2, winner_rank, loser_rank, duration_min)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [t.id, d.id, m.game_n, m.code, m.phase, m.round, m.position, m.wave, m.source1, m.source2, m.winner_rank, m.loser_rank, d.slot_minutes])
    }
    await client.query("UPDATE public.beach_draws SET status = 'drawn', board_size = $2 WHERE id = $1", [d.id, chosen])
    await recompute(client, d.id)
  }

  // ------------------------------------------------------------------ import (T2)
  /**
   * POST /api/beach/tournaments/:id/import[?dryRun=1] { entries?, matches?, hash? }
   * (plan 3.4, phase T2; lib/beachImport.js). With dryRun the answer is the
   * plan (per row OK / warning / error, the diff) and its hash, and nothing
   * is written. Without it the plan is made again with the tournament and
   * its draws locked and applied only when its hash is the one the preview
   * showed (409 OV_IMPORT_CHANGED { preview } otherwise: the file or the
   * tournament changed meanwhile) and no row has an error (400
   * OV_IMPORT_INVALID { preview }). Editors only.
   */
  async function importTournament ({ user, access, id, body, query }) {
    if (heavyCalls.isLimited(user.id)) return TOO_MANY()
    const dryRun = ['1', 'true'].includes(String(query?.get?.('dryRun') ?? '').toLowerCase())
    const input = normalizeImport(body)
    if (input.error) return invalid(input.error)
    const hash = body.hash
    if (!dryRun && (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash))) return invalid('hash: the hash of the preview (?dryRun=1)')
    return guarded('import', () => withTx(async (client) => {
      const t = await requireTournament(client, id, user, access, { edit: true, forUpdate: !dryRun })
      const plan = planImport(await importState(client, t, input, { lock: !dryRun }), input)
      const preview = { ...plan, hash: importHash(plan) }
      if (dryRun) return ok(preview)
      if (preview.hash !== hash) throw abort(fail(409, 'OV_IMPORT_CHANGED', 'The tournament or the file changed since the preview', { preview }))
      if (plan.summary.errors) throw abort(fail(400, 'OV_IMPORT_INVALID', 'Some rows have errors', { preview }))
      if (plan.can_apply) await applyImport(client, t, plan, user)
      return ok({ applied: plan.summary, hash: preview.hash })
    }))
  }

  /** The tournament as lib/beachImport.js planImport() reads it (ordered lists; locked for the apply). */
  async function importState (client, t, input, { lock }) {
    const forUpdate = lock ? ' FOR UPDATE' : ''
    const { rows: draws } = await client.query(
      `SELECT id, category, gender, status, board_size, slot_minutes, rest_minutes FROM public.beach_draws
        WHERE tournament_id = $1 ORDER BY created_at, id${forUpdate}`, [t.id])
    const { rows: entries } = await client.query(
      `SELECT e.id, e.draw_id, e.seed, e.team_id, e.name, e.player1, e.player2, e.wildcard, e.status
         FROM public.beach_entries e JOIN public.beach_draws d ON d.id = e.draw_id
        WHERE d.tournament_id = $1 ORDER BY e.created_at, e.id`, [t.id])
    const { rows: courts } = await client.query('SELECT id, number FROM public.beach_courts WHERE tournament_id = $1 ORDER BY number', [t.id])
    const { rows: matches } = await client.query(
      `SELECT id, draw_id, game_n, code, phase, source1, source2, entry1_id, entry2_id, court_id, scheduled_at,
              duration_min, status, match_id, referee, scorer
         FROM public.beach_tmatches WHERE tournament_id = $1 ORDER BY game_n${forUpdate}`, [t.id])
    // saved beach pairs (db/009) with a licence of the file: a new pair with
    // exactly their two licences is linked to them
    const licences = [...new Set(input.entries.flatMap((r) => [r.p1?.licence, r.p2?.licence]).map(fold).filter(Boolean))]
    let savedPairs = []
    if (licences.length) {
      const { rows } = await client.query(
        `SELECT ct.id, ct.name, c.season, array_agg(cp.license_number ORDER BY cp.license_number) AS licences
           FROM public.competition_teams ct
           JOIN public.competitions c ON c.id = ct.competition_id AND c.sport = 'beach'
           JOIN public.competition_players cp ON cp.team_id = ct.id
          WHERE ct.id IN (SELECT team_id FROM public.competition_players
                           WHERE lower(regexp_replace(coalesce(license_number, ''), '[^a-zA-Z0-9]', '', 'g')) = ANY($1::text[]))
          GROUP BY ct.id, ct.name, c.season
         HAVING count(*) = 2 AND count(cp.license_number) = 2
          ORDER BY ct.id`, [licences])
      savedPairs = rows
    }
    return {
      tournament: { id: t.id, ...tournamentClock(t) },
      draws,
      entries,
      courts,
      matches,
      savedPairs,
      maxDraws: MAX_DRAWS,
      maxEntriesPerDraw: ENTRIES_PER_DRAW_MAX,
      maxEntries: TOURNAMENT_ENTRIES_MAX
    }
  }

  /** Applies a plan of planImport() (inside the caller's transaction, the tournament locked). */
  async function applyImport (client, t, plan, user) {
    const conflict = () => abort(fail(409, 'OV_CONFLICT', 'Another change of this tournament came first; try again'))
    for (const c of plan.courts) {
      await client.query('INSERT INTO public.beach_courts (tournament_id, number) VALUES ($1, $2)', [t.id, c.number])
    }
    const drawIdOf = new Map(plan.draws.filter((d) => d.draw_id).map((d) => [d.key, d.draw_id]))
    // created_at = clock_timestamp(): now() is the transaction's one instant,
    // and the lists read 'ORDER BY created_at, id', so the draws and pairs of
    // one import keep the file's order (not the random order of their ids)
    for (const d of plan.draws) {
      if (d.op !== 'new') continue
      const { rows: [row] } = await client.query(
        'INSERT INTO public.beach_draws (tournament_id, category, gender, created_at) VALUES ($1, $2, $3, clock_timestamp()) RETURNING id', [t.id, d.category, d.gender])
      drawIdOf.set(d.key, row.id)
    }
    const json = (k, v) => (k === 'player1' || k === 'player2' ? JSON.stringify(v) : v)
    const touched = new Set()
    for (const e of plan.entries) {
      const drawId = drawIdOf.get(e.key)
      touched.add(drawId)
      if (e.op === 'new') {
        const v = e.values
        await client.query(
          `INSERT INTO public.beach_entries (draw_id, name, seed, wildcard, team_id, player1, player2, created_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, clock_timestamp())`,
          [drawId, v.name, v.seed, v.wildcard, v.team_id, JSON.stringify(v.player1), JSON.stringify(v.player2)])
      } else if (e.op === 'removed') {
        await client.query("UPDATE public.beach_entries SET status = 'withdrawn', seed = NULL WHERE id = $1", [e.entry_id])
      } else if (e.op === 'changed') {
        const keys = e.changes.map((c) => c.field)
        // linked to another saved pair by the file: its players are the file's, never refreshed from a pair
        const unlinked = keys.includes('team_id') ? ', pair_snapshot = NULL' : ''
        await client.query(
          `UPDATE public.beach_entries SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}${unlinked} WHERE id = $1`,
          [e.entry_id, ...e.changes.map((c) => json(c.field, c.to))])
      }
    }
    for (const drawId of touched) {
      await client.query(
        `UPDATE public.beach_draws SET status = 'seeded' WHERE id = $1 AND status = 'entries'
            AND EXISTS (SELECT 1 FROM public.beach_entries WHERE draw_id = $1 AND status = 'registered' AND seed IS NOT NULL)`, [drawId])
    }
    // the brackets of the Matches sheet, in the plan's order (its game numbers)
    for (const d of plan.draws) {
      if (!d.bracket) continue
      const draw = await lockDraw(client, drawIdOf.get(d.key))
      const { rows: entries } = await client.query(
        "SELECT * FROM public.beach_entries WHERE draw_id = $1 AND status = 'registered' ORDER BY seed NULLS LAST, created_at, id", [draw.id])
      if (entries.length !== d.bracket.teams || entries.some((e, i) => e.seed !== i + 1)) throw conflict()
      const bracket = doubleElimination(entries.length, { boardSize: d.bracket.board_size })
      const matches = bracket.matches.map((m) => ({ ...m, game_n: d.bracket.first_game - 1 + m.n }))
      const chosen = draw.board_size != null && draw.board_size >= entries.length ? draw.board_size : null
      await writeBracket(client, { t, d: draw, entries, matches, chosen })
    }
    if (plan.matches.length) {
      const { rows: games } = await client.query('SELECT id, game_n FROM public.beach_tmatches WHERE tournament_id = $1', [t.id])
      const { rows: courts } = await client.query('SELECT id, number FROM public.beach_courts WHERE tournament_id = $1', [t.id])
      const gameId = new Map(games.map((g) => [g.game_n, g.id]))
      const courtId = new Map(courts.map((c) => [c.number, c.id]))
      for (const m of plan.matches) {
        const id = gameId.get(m.game_n)
        if (!id) throw conflict()
        const set = {}
        if (m.set.court != null) set.court_id = courtId.get(m.set.court)
        if (m.set.scheduled_at) set.scheduled_at = m.set.scheduled_at
        if (m.set.referee) set.referee = m.set.referee
        if (m.set.scorer) set.scorer = m.set.scorer
        const keys = Object.keys(set)
        if (!keys.length) continue
        await client.query(
          `UPDATE public.beach_tmatches SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => set[k])])
      }
    }
    const s = plan.summary
    await audit(client, user.id, 'tournament.import', {
      tournament_id: t.id,
      title: t.title,
      draws_new: s.draws_new,
      entries_new: s.entries_new,
      entries_changed: s.entries_changed,
      entries_removed: s.entries_removed,
      brackets: s.brackets,
      matches_changed: s.matches_changed,
      courts_new: s.courts_new
    })
  }

  /** DELETE bracket: back to entries (only before any match began). */
  async function resetBracket ({ user, access, id }) {
    return guarded('reset', () => withTx(async (client) => {
      const t = await requireVia(client, 'draw', id, user, access, { edit: true })
      await lockDraw(client, id)
      if (await drawStarted(client, id)) throw abort(STARTED())
      await client.query('DELETE FROM public.beach_tmatches WHERE draw_id = $1', [id])
      await client.query('UPDATE public.beach_entries SET final_rank = NULL WHERE draw_id = $1', [id])
      await client.query("UPDATE public.beach_draws SET status = 'seeded' WHERE id = $1", [id])
      await audit(client, user.id, 'tournament.draw', { tournament_id: t.id, draw_id: id, op: 'reset' })
      return ok({ id })
    }))
  }

  /**
   * Recompute a draw from its results (inside the caller's transaction, the
   * draw locked): the teams of every match, 'ready' / 'scheduled' for the
   * matches that have not begun, the final ranks, the draw's status.
   * Returns the codes whose teams would change although they have begun
   * (the caller refuses then).
   */
  async function recompute (client, drawId, { check = false } = {}) {
    const { rows: entries } = await client.query("SELECT id, seed FROM public.beach_entries WHERE draw_id = $1 AND seed IS NOT NULL AND status = 'registered'", [drawId])
    const { rows: list } = await client.query('SELECT * FROM public.beach_tmatches WHERE draw_id = $1 ORDER BY game_n FOR UPDATE', [drawId])
    const seeds = new Map(entries.map((e) => [e.seed, e.id]))
    const results = new Map()
    const conflicts = []
    const updates = []
    for (const m of list) {
      const e1 = entryOfSource(m.source1, { seeds, results })
      const e2 = entryOfSource(m.source2, { seeds, results })
      const begun = LOCKED_STATUSES.includes(m.status) || m.match_id != null
      if (begun && (e1 !== m.entry1_id || e2 !== m.entry2_id)) conflicts.push(m.code)
      if ((m.status === 'finished' || m.status === 'walkover') && m.winner_entry_id && e1 && e2) {
        const winner = m.winner_entry_id === e1 || m.winner_entry_id === e2 ? m.winner_entry_id : null
        if (winner) results.set(m.code, { winner, loser: winner === e1 ? e2 : e1 })
      }
      const status = OPEN_STATUSES.includes(m.status) ? (e1 && e2 ? 'ready' : 'scheduled') : m.status
      if (e1 !== m.entry1_id || e2 !== m.entry2_id || status !== m.status) updates.push({ id: m.id, e1, e2, status })
    }
    if (check) return conflicts
    for (const u of updates) {
      await client.query('UPDATE public.beach_tmatches SET entry1_id = $2, entry2_id = $3, status = $4 WHERE id = $1', [u.id, u.e1, u.e2, u.status])
    }
    // final ranks
    await client.query('UPDATE public.beach_entries SET final_rank = NULL WHERE draw_id = $1 AND final_rank IS NOT NULL', [drawId])
    for (const m of list) {
      const r = results.get(m.code)
      if (!r) continue
      if (m.winner_rank) await client.query('UPDATE public.beach_entries SET final_rank = $2 WHERE id = $1', [r.winner, m.winner_rank])
      if (m.loser_rank) await client.query('UPDATE public.beach_entries SET final_rank = $2 WHERE id = $1', [r.loser, m.loser_rank])
    }
    // done only when every match has a result (the 3rd place too, not just the
    // final): the ranking is complete only then
    const status = list.length === 0 ? null : list.every((m) => results.has(m.code)) ? 'done' : results.size > 0 ? 'playing' : 'drawn'
    if (status) await client.query('UPDATE public.beach_draws SET status = $2 WHERE id = $1 AND status <> $2', [drawId, status])
    return conflicts
  }

  /** The matches that use this match's winner or loser and have already begun. */
  function lockedDependents (list, code) {
    const refs = new Set([`winner:${code}`, `loser:${code}`])
    return list.filter((m) => (refs.has(m.source1) || refs.has(m.source2)) && (LOCKED_STATUSES.includes(m.status) || m.match_id != null))
      .map((m) => m.code)
  }

  /** Whether the stored result differs from `expect` (only the keys given are compared). */
  function changedSince (m, expect) {
    const cur = { winner_entry_id: m.winner_entry_id ?? null, result: m.result ?? null, sets: m.sets ?? null }
    if (has(expect, 'winner_entry_id') && (expect.winner_entry_id?.toLowerCase() ?? null) !== cur.winner_entry_id) return true
    if (has(expect, 'result') && expect.result !== cur.result) return true
    if (has(expect, 'sets') && JSON.stringify(expect.sets ?? null) !== JSON.stringify(cur.sets)) return true
    return false
  }
  /**
   * Whether the teams of the match differ from `expect` (entry1_id and
   * entry2_id, only when given). A correction upstream puts another pair
   * into a match that has no result yet; `winner` names a side, so a screen
   * loaded before it would credit a pair that never played the match.
   */
  function teamsChangedSince (m, expect) {
    return ['entry1_id', 'entry2_id'].some((k) => has(expect, k) && (expect[k]?.toLowerCase() ?? null) !== (m[k] ?? null))
  }
  /** `expect` of a result or a withdrawal: null when well-formed, else the 400 answer. */
  function expectError (expect) {
    if (!isPlainObject(expect)) return invalid('expect: an object { winner_entry_id, result, sets, entry1_id, entry2_id }')
    for (const k of ['winner_entry_id', 'entry1_id', 'entry2_id']) {
      if (has(expect, k) && expect[k] !== null && !isUuid(expect[k])) return invalid(`expect.${k}: an entry id or null`)
    }
    if (has(expect, 'result') && expect.result !== null && !RESULT_KINDS.includes(expect.result)) return invalid(`expect.result: ${RESULT_KINDS.join(', ')} or null`)
    if (has(expect, 'sets') && expect.sets !== null && !Array.isArray(expect.sets)) return invalid('expect.sets: a list or null')
    return null
  }
  /** Refuses (409) when the match the caller's screen showed (`expect`) is no longer the stored one. */
  function checkExpect (m, expect) {
    if (expect === undefined) return
    if (teamsChangedSince(m, expect)) {
      throw abort(fail(409, 'OV_MATCH_TEAMS_CHANGED', 'The teams of this match changed meanwhile', { match: tmatchOut(m) }))
    }
    // the result the caller last saw: someone else's result entered or
    // withdrawn meanwhile is never overwritten silently
    if (changedSince(m, expect)) {
      throw abort(fail(409, 'OV_RESULT_CHANGED', 'The result of this match was changed meanwhile', { match: tmatchOut(m) }))
    }
  }

  /**
   * POST result { winner: 1|2, result: played|retired|forfeit|walkover, sets?, expect? }
   * (1 = entry1). A new result or a correction; refused when a match that
   * uses this one's winner or loser has begun. `expect` { winner_entry_id,
   * result, sets, entry1_id, entry2_id } is the match the caller's screen
   * showed (the result all null for a first entry): 409
   * OV_MATCH_TEAMS_CHANGED when its teams are no longer the stored ones,
   * 409 OV_RESULT_CHANGED when the stored result differs (both with the
   * match as it is now). Older apps send no entry ids: their teams are not
   * compared.
   */
  async function enterResult ({ user, access, id, body }) {
    if (!isPlainObject(body)) return invalid('body: must be an object')
    const winner = body.winner
    if (winner !== 1 && winner !== 2) return invalid('winner: 1 or 2')
    const kind = body.result ?? 'played'
    if (!RESULT_KINDS.includes(kind)) return invalid(`result: ${RESULT_KINDS.join(', ')}`)
    const expect = body.expect
    if (expect !== undefined) {
      const e = expectError(expect)
      if (e) return e
    }
    return guarded('result', () => withTx(async (client) => {
      const t = await requireVia(client, 'tmatch', id, user, access, { edit: true })
      const { rows: [m0] } = await client.query('SELECT draw_id FROM public.beach_tmatches WHERE id = $1', [id])
      if (!m0) throw abort(REPLACED())
      const d = await lockDraw(client, m0.draw_id)
      const err = setsError(body.sets ?? null, winner, kind, Array.isArray(d.scoring?.points) ? d.scoring.points : undefined)
      if (err) throw abort(invalid(`sets: ${err}`))
      const { rows: list } = await client.query('SELECT * FROM public.beach_tmatches WHERE draw_id = $1 ORDER BY game_n FOR UPDATE', [d.id])
      const m = list.find((x) => x.id === id)
      if (!m) throw abort(REPLACED())
      checkExpect(m, expect)
      if (!m.entry1_id || !m.entry2_id) throw abort(fail(409, 'OV_MATCH_NOT_READY', 'Both teams of this match are not known yet'))
      if (m.match_id) throw abort(fail(409, 'OV_MATCH_LINKED', 'This match is scored on a court tablet'))
      const winnerId = winner === 1 ? m.entry1_id : m.entry2_id
      const wasEnded = m.status === 'finished' || m.status === 'walkover'
      if (wasEnded && m.winner_entry_id !== winnerId) {
        const locked = lockedDependents(list, m.code)
        if (locked.length) throw abort(LOCKED({ matches: locked }))
      }
      const sets = kind === 'walkover' ? null : (body.sets ?? null)
      await client.query(
        `UPDATE public.beach_tmatches SET status = $2, result = $3, winner_entry_id = $4, sets = $5::jsonb WHERE id = $1`,
        [id, kind === 'walkover' ? 'walkover' : 'finished', kind, winnerId, sets ? JSON.stringify(sets) : null])
      const conflicts = await recompute(client, d.id, { check: true })
      if (conflicts.length) throw abort(LOCKED({ matches: conflicts }))
      await recompute(client, d.id)
      await audit(client, user.id, 'tournament.result', {
        tournament_id: t.id, draw_id: d.id, tmatch_id: id, game_n: m.game_n, code: m.code, result: kind, winner, sets, corrected: wasEnded
      })
      const { rows: [u] } = await client.query('SELECT * FROM public.beach_tmatches WHERE id = $1', [id])
      return ok({ match: tmatchOut(u) })
    }))
  }

  /**
   * DELETE result[?expect=<JSON>]: the match is open again (refused when a
   * dependent match has begun). `expect` is the same as a result's, as JSON
   * in the query (a DELETE has no body): a screen that showed another
   * result, or other teams, does not remove a correction it never saw.
   */
  async function withdrawResult ({ user, access, id, query }) {
    let expect
    const raw = query?.get?.('expect')
    if (raw != null) {
      try { expect = JSON.parse(raw) } catch { return invalid('expect: JSON') }
      const e = expectError(expect)
      if (e) return e
    }
    return guarded('withdraw', () => withTx(async (client) => {
      const t = await requireVia(client, 'tmatch', id, user, access, { edit: true })
      const { rows: [m0] } = await client.query('SELECT draw_id FROM public.beach_tmatches WHERE id = $1', [id])
      if (!m0) throw abort(REPLACED())
      const d = await lockDraw(client, m0.draw_id)
      const { rows: list } = await client.query('SELECT * FROM public.beach_tmatches WHERE draw_id = $1 ORDER BY game_n FOR UPDATE', [d.id])
      const m = list.find((x) => x.id === id)
      if (!m) throw abort(REPLACED())
      checkExpect(m, expect)
      if (m.status !== 'finished' && m.status !== 'walkover') throw abort(fail(409, 'OV_NO_RESULT', 'This match has no result'))
      if (m.match_id) throw abort(fail(409, 'OV_MATCH_LINKED', 'This match is scored on a court tablet'))
      const locked = lockedDependents(list, m.code)
      if (locked.length) throw abort(LOCKED({ matches: locked }))
      await client.query("UPDATE public.beach_tmatches SET status = 'ready', result = NULL, winner_entry_id = NULL, sets = NULL WHERE id = $1", [id])
      await recompute(client, d.id)
      await audit(client, user.id, 'tournament.result', { tournament_id: t.id, draw_id: d.id, tmatch_id: id, game_n: m.game_n, code: m.code, withdrawn: true })
      const { rows: [u] } = await client.query('SELECT * FROM public.beach_tmatches WHERE id = $1', [id])
      return ok({ match: tmatchOut(u) })
    }))
  }

  /** PATCH a tournament match: { court_id, scheduled_at, duration_min, referee, scorer } (slot moves only before it begins). */
  async function updateTmatch ({ user, access, id, body }) {
    if (!isPlainObject(body)) return invalid('body: must be an object')
    const f = fields()
    if (has(body, 'court_id')) f.set('court_id', body.court_id === null ? { value: null } : isUuid(body.court_id) ? { value: body.court_id.toLowerCase() } : { error: 'a court id or null' })
    if (has(body, 'scheduled_at')) {
      const v = body.scheduled_at
      f.set('scheduled_at', v === null ? { value: null } : typeof v === 'string' && !Number.isNaN(new Date(v).getTime()) ? { value: new Date(v).toISOString() } : { error: 'an ISO date-time or null' })
    }
    f.set('duration_min', intIn(body.duration_min, 10, 240))
    f.set('referee', text(body.referee, 120))
    f.set('scorer', text(body.scorer, 120))
    if (body.force !== undefined && typeof body.force !== 'boolean') return invalid('force: true or false')
    if (f.error) return f.error
    const keys = Object.keys(f.out)
    const force = body.force === true
    return guarded('update-tmatch', () => withTx(async (client) => {
      // the tournament row is locked so two moves cannot both take the same free slot
      const t = await requireVia(client, 'tmatch', id, user, access, { edit: true, forUpdate: true })
      const { rows: [m] } = await client.query('SELECT * FROM public.beach_tmatches WHERE id = $1 FOR UPDATE', [id])
      if (!keys.length) return ok({ match: tmatchOut(m) })
      const slotKeys = keys.filter((k) => ['court_id', 'scheduled_at', 'duration_min'].includes(k))
      if (slotKeys.length && !['scheduled', 'ready', 'called'].includes(m.status)) throw abort(fail(409, 'OV_MATCH_BEGUN', 'This match has already begun'))
      if (f.out.court_id) {
        const c = await client.query('SELECT 1 FROM public.beach_courts WHERE id = $1 AND tournament_id = $2', [f.out.court_id, t.id])
        if (!c.rows.length) throw abort(invalid('court_id: a court of this tournament'))
      }
      // only a slot being set is checked (clearing a court or a time never is)
      const placing = !!f.out.court_id || !!f.out.scheduled_at || f.out.duration_min !== undefined
      if (placing && !force) {
        const conflicts = await slotConflicts(client, t, { ...m, ...f.out })
        // its slot has begun: it may be on court already (nobody pressed Start);
        // the slot editor also sends an unchanged slot with a new referee
        const moves = (f.out.court_id !== undefined && f.out.court_id !== (m.court_id ?? null)) ||
          (f.out.scheduled_at !== undefined && f.out.scheduled_at !== iso(m.scheduled_at)) ||
          (f.out.duration_min !== undefined && f.out.duration_min !== m.duration_min)
        if (moves && slotBegun(t, m)) conflicts.unshift({ reason: 'begun', game_n: m.game_n, code: m.code })
        if (conflicts.length) {
          throw abort(fail(409, 'OV_SLOT_CONFLICT', 'This slot clashes with the schedule; send force: true to keep it anyway', { conflicts }))
        }
      }
      const { rows: [u] } = await client.query(
        `UPDATE public.beach_tmatches SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`,
        [id, ...keys.map((k) => f.out[k])])
      await audit(client, user.id, 'tournament.schedule', { tournament_id: t.id, tmatch_id: id, game_n: m.game_n, fields: keys, ...(force && slotKeys.length ? { forced: true } : {}) })
      return ok({ match: tmatchOut(u) })
    }))
  }

  /**
   * POST tmatches/:id/status { status: 'called' | 'in_progress' | 'open' }:
   * the manager's word that the pairs were called to the court, that the
   * match started, or that it has not started after all ('open': 'ready' or
   * 'scheduled' again). A called or started match keeps its court and time
   * in a re-plan, its slot is not moved (started) and the results it
   * depends on are locked (OV_BRACKET_LOCKED), like a match a court tablet
   * scores. Its result is entered as for any match.
   */
  async function setStatus ({ user, access, id, body }) {
    const want = isPlainObject(body) ? body.status : undefined
    if (!['called', 'in_progress', 'open'].includes(want)) return invalid('status: called, in_progress or open')
    return guarded('tmatch-status', () => withTx(async (client) => {
      const t = await requireVia(client, 'tmatch', id, user, access, { edit: true })
      const { rows: [m0] } = await client.query('SELECT draw_id FROM public.beach_tmatches WHERE id = $1', [id])
      if (!m0) throw abort(REPLACED())
      const d = await lockDraw(client, m0.draw_id)
      const { rows: [m] } = await client.query('SELECT * FROM public.beach_tmatches WHERE id = $1 FOR UPDATE', [id])
      if (!m) throw abort(REPLACED())
      if (m.status === 'finished' || m.status === 'walkover') throw abort(fail(409, 'OV_MATCH_ENDED', 'This match has a result', { match: tmatchOut(m) }))
      if (m.match_id) throw abort(fail(409, 'OV_MATCH_LINKED', 'This match is scored on a court tablet'))
      if (want !== 'open' && (!m.entry1_id || !m.entry2_id)) throw abort(fail(409, 'OV_MATCH_NOT_READY', 'Both teams of this match are not known yet'))
      const next = want === 'open' ? (m.entry1_id && m.entry2_id ? 'ready' : 'scheduled') : want
      if (next !== m.status) {
        await client.query('UPDATE public.beach_tmatches SET status = $2 WHERE id = $1', [id, next])
        await audit(client, user.id, 'tournament.schedule', { tournament_id: t.id, draw_id: d.id, tmatch_id: id, game_n: m.game_n, code: m.code, op: 'status', status: next })
      }
      const { rows: [u] } = await client.query('SELECT * FROM public.beach_tmatches WHERE id = $1', [id])
      return ok({ match: tmatchOut(u) })
    }))
  }

  /**
   * What a slot (court, start, duration) of tournament match `m` clashes
   * with: [{ reason, game_n?, code? }], reason one of
   *   court            another match on the same court at the same time
   *   days             not on a day of the tournament
   *   hours            outside the play hours (day_start .. day_end, Zurich)
   *   before_source    before a match it waits for has ended plus the rest
   *   after_dependent  a match that waits for this one starts before it has ended plus the rest
   *   (updateTmatch adds 'begun': the match's own slot has begun, see slotBegun)
   * Only matches that have a start time count. The same rules as
   * lib/beachSchedule.js, so a hand move cannot put a pair on two courts at once.
   */
  async function slotConflicts (client, t, m) {
    if (!m.scheduled_at) return []
    const { rows: [d] } = await client.query('SELECT slot_minutes, rest_minutes FROM public.beach_draws WHERE id = $1', [m.draw_id])
    const { rows: others } = await client.query(
      `SELECT x.id, x.draw_id, x.code, x.game_n, x.court_id, x.scheduled_at, x.source1, x.source2,
              coalesce(x.duration_min, dd.slot_minutes) AS dur
         FROM public.beach_tmatches x JOIN public.beach_draws dd ON dd.id = x.draw_id
        WHERE x.tournament_id = $1 AND x.id <> $2 AND x.scheduled_at IS NOT NULL AND x.status <> 'cancelled'
        ORDER BY x.game_n`, [t.id, m.id])
    return slotIssues({
      match: m,
      others,
      tournament: tournamentClock(t),
      slotMinutes: d?.slot_minutes || 50,
      restMinutes: d?.rest_minutes || 0
    })
  }
  /** The days and play hours of a tournament row, as slotIssues() and the import read them. */
  const tournamentClock = (t) => ({ starts_on: day(t.starts_on), ends_on: day(t.ends_on), day_start: hhmm(t.day_start), day_end: hhmm(t.day_end) })
  /**
   * Whether an open match is probably on court although nobody said so: it
   * is 'ready' (both pairs known), it has a court and its slot has begun,
   * and now is a day of the tournament (a past or future tournament is
   * re-planned as a whole).
   */
  function slotBegun (t, m) {
    if (m.status !== 'ready' || !m.court_id || !m.scheduled_at) return false
    const at = new Date(m.scheduled_at).getTime()
    const today = new Date(now()).toLocaleDateString('en-CA', { timeZone: 'Europe/Zurich' })
    return at <= now() && daysBetween(day(t.starts_on), day(t.ends_on)).includes(today)
  }

  // ------------------------------------------------------------------ schedule
  /**
   * POST schedule { dryRun?, day_start?, day_end? }: schedules every match of
   * the drawn draws that has not begun over the active courts and the
   * tournament's days (lib/beachSchedule.js). Begun matches keep their slot.
   * During the tournament (now on one of its days) no match is put before
   * now, and a match whose slot has begun counts as begun when both its
   * pairs are known (slotBegun): nobody may have pressed Start, but it is
   * most likely on court. A re-plan places every match that has not begun
   * again: a slot moved by hand (PATCH tmatches/:id) is not kept unless the
   * match has begun.
   */
  async function schedule ({ user, access, id, body }) {
    if (heavyCalls.isLimited(user.id)) return TOO_MANY()
    const b = isPlainObject(body) ? body : {}
    for (const k of ['day_start', 'day_end']) if (b[k] != null && minutesOf(b[k]) == null) return invalid(`${k}: HH:MM`)
    const dryRun = b.dryRun === true
    // a dry run writes nothing and locks nothing (the run that applies plans again under the locks)
    const lock = dryRun ? '' : ' FOR UPDATE'
    return guarded('schedule', () => withTx(async (client) => {
      const t = await requireTournament(client, id, user, access, { edit: true, forUpdate: !dryRun })
      const dayStart = b.day_start ? String(b.day_start).slice(0, 5) : hhmm(t.day_start)
      const dayEnd = b.day_end ? String(b.day_end).slice(0, 5) : hhmm(t.day_end)
      if (minutesOf(dayEnd) <= minutesOf(dayStart)) throw abort(invalid('day_end: after day_start'))
      const { rows: courts } = await client.query('SELECT id, number FROM public.beach_courts WHERE tournament_id = $1 AND active ORDER BY number', [t.id])
      if (!courts.length) throw abort(fail(409, 'OV_NO_COURTS', 'Add a court first'))
      const { rows: draws } = await client.query(
        "SELECT id, slot_minutes, rest_minutes FROM public.beach_draws WHERE tournament_id = $1 AND status IN ('drawn', 'playing', 'done') ORDER BY created_at, id", [t.id])
      const { rows: list } = await client.query(
        `SELECT * FROM public.beach_tmatches WHERE tournament_id = $1 ORDER BY game_n${lock}`, [t.id])
      const matches = list.map((m) => ({
        id: m.id,
        draw_id: m.draw_id,
        code: m.code,
        game_n: m.game_n,
        wave: m.wave,
        source1: m.source1,
        source2: m.source2,
        fixed: OPEN_STATUSES.includes(m.status) && m.match_id == null && !slotBegun(t, m)
          ? null
          : { court_id: m.court_id, scheduled_at: iso(m.scheduled_at), duration_min: m.duration_min }
      }))
      // during the tournament nothing that has not begun goes before now
      const r = scheduleMatches({
        matches, draws, courts, days: daysBetween(day(t.starts_on), day(t.ends_on)), dayStart, dayEnd, notBefore: new Date(now()).toISOString()
      })
      if (!dryRun) {
        for (const s of r.slots) {
          await client.query('UPDATE public.beach_tmatches SET court_id = $2, scheduled_at = $3, duration_min = $4 WHERE id = $1', [s.id, s.court_id, s.scheduled_at, s.duration_min])
        }
        if (r.unplaced.length) {
          await client.query('UPDATE public.beach_tmatches SET court_id = NULL, scheduled_at = NULL WHERE id = ANY($1::uuid[])', [r.unplaced])
        }
        if (dayStart !== hhmm(t.day_start) || dayEnd !== hhmm(t.day_end)) {
          await client.query('UPDATE public.beach_tournaments SET day_start = $2, day_end = $3 WHERE id = $1', [t.id, dayStart, dayEnd])
        }
        await audit(client, user.id, 'tournament.schedule', { tournament_id: t.id, op: 'generate', placed: r.slots.length, unplaced: r.unplaced.length })
      }
      return ok({ slots: r.slots, unplaced: r.unplaced, warnings: r.warnings, day_start: dayStart, day_end: dayEnd })
    }))
  }

  // ------------------------------------------------------------------ ranking
  /** GET ranking of a draw (managers: with licences, for MyBeach) and its CSV text. */
  async function ranking ({ user, access, id }) {
    return guarded('ranking', async () => {
      const t = await requireVia(pool, 'draw', id, user, access, { edit: true })
      const { rows: [d] } = await pool.query('SELECT * FROM public.beach_draws WHERE id = $1', [id])
      const { rows } = await pool.query(
        "SELECT * FROM public.beach_entries WHERE draw_id = $1 AND status = 'registered' ORDER BY final_rank NULLS LAST, seed NULLS LAST, name", [id])
      const entries = rows.map(entryOut)
      return ok({
        tournament: { id: t.id, slug: t.slug, title: t.title },
        draw: drawOut(d),
        complete: d.status === 'done',
        ranking: entries,
        csv: rankingCsv(entries)
      })
    })
  }

  // ------------------------------------------------------------------ public (decision D9)
  // PERM-02: the answer is kept as its JSON bytes and their gzip (built once
  // per tournament and cache period, PUBLIC_MAX_BYTES at most), never as the
  // object that every request serialised again (60 parallel reads of a
  // 7 MB page ran the shared backend out of memory). One build per address
  // at a time: the requests that come meanwhile wait for it. A write of the
  // tournament (withTx, after its commit) drops its entry; a build that a
  // write overtook is answered but not kept.
  const publicCache = new Map() // slug -> { at, tournamentId, result, bytes }
  const publicBuilds = new Map() // slug -> the promise of the answer being built
  let publicGen = 0
  let publicBytes = 0
  const PUBLIC_TTL_MS = 15000
  const dropPublic = (slug) => {
    const e = publicCache.get(slug)
    if (!e) return
    publicBytes -= e.bytes
    publicCache.delete(slug)
  }
  /** The public answers of this tournament, and every "not found" (an address may have become public), are built again. */
  function invalidatePublic (tournamentId) {
    publicGen++
    for (const [slug, e] of publicCache) if (e.tournamentId === null || e.tournamentId === tournamentId) dropPublic(slug)
  }
  function keepPublic (slug, entry) {
    dropPublic(slug)
    // the oldest go first (a Map keeps the order of insertion)
    for (const k of publicCache.keys()) {
      if (publicCache.size < PUBLIC_CACHE_MAX_SLUGS && publicBytes + entry.bytes <= PUBLIC_CACHE_MAX_BYTES) break
      dropPublic(k)
    }
    publicCache.set(slug, entry)
    publicBytes += entry.bytes
  }
  /**
   * The answer as the server sends it: `raw` { text, gzip } (Buffers; gzip
   * null for a small one) and `body`, the same JSON parsed again when read
   * (tests; server.js sends `raw`).
   */
  async function preparedAnswer (status, text) {
    const bytes = Buffer.from(text)
    const gz = bytes.length >= 1024 ? await gzipAsync(bytes, { level: 6 }).catch(() => null) : null
    return {
      status,
      raw: { text: bytes, gzip: gz },
      get body () { return JSON.parse(text) }
    }
  }
  /** The public data as JSON text of at most PUBLIC_MAX_BYTES: beyond, the players' names go, then the entries and matches (truncated: true). */
  function boundedPublicText (slug, data) {
    const fits = (text) => Buffer.byteLength(text) <= PUBLIC_MAX_BYTES
    const full = JSON.stringify({ data, error: null })
    if (fits(full)) return full
    log.warn?.(`[beach] public page ${slug}: ${Buffer.byteLength(full)} bytes, above ${PUBLIC_MAX_BYTES}; answered truncated`)
    const slim = JSON.stringify({ data: { ...data, entries: data.entries.map((e) => ({ ...e, players: [] })), truncated: true }, error: null })
    if (fits(slim)) return slim
    return JSON.stringify({ data: { ...data, entries: [], matches: [], truncated: true }, error: null })
  }

  /** GET /api/public/beach/t/:slug: names and countries only; public tournaments that are not drafts. */
  async function publicTournament ({ slug }) {
    const s = typeof slug === 'string' ? slug.toLowerCase() : ''
    if (!SLUG_RE.test(s) || s.length > 80) return notFound()
    const hit = publicCache.get(s)
    if (hit && now() - hit.at < PUBLIC_TTL_MS) return hit.result
    const building = publicBuilds.get(s)
    if (building) return building
    const gen = publicGen
    const build = buildPublic(s).then((out) => {
      if (out.cacheable && gen === publicGen) keepPublic(s, { at: now(), tournamentId: out.tournamentId, result: out.result, bytes: out.bytes })
      return out.result
    }).finally(() => publicBuilds.delete(s))
    publicBuilds.set(s, build)
    return build
  }

  async function buildPublic (s) {
    let tournamentId = null
    const result = await guarded('public', async () => {
      const { rows: [t] } = await pool.query(
        'SELECT * FROM public.beach_tournaments WHERE slug = $1 AND public AND status = ANY($2::text[])', [s, PUBLIC_STATUSES])
      if (!t) return notFound()
      tournamentId = t.id
      const [courts, draws, entries, tmatches] = await Promise.all([
        pool.query('SELECT id, number, name, active FROM public.beach_courts WHERE tournament_id = $1 ORDER BY number', [t.id]),
        pool.query('SELECT * FROM public.beach_draws WHERE tournament_id = $1 ORDER BY created_at, id', [t.id]),
        pool.query(`SELECT e.id, e.draw_id, e.seed, e.name, e.player1, e.player2, e.status, e.final_rank
                      FROM public.beach_entries e JOIN public.beach_draws d ON d.id = e.draw_id
                     WHERE d.tournament_id = $1 AND e.status = 'registered' ORDER BY e.draw_id, e.seed NULLS LAST, e.name`, [t.id]),
        pool.query('SELECT * FROM public.beach_tmatches WHERE tournament_id = $1 ORDER BY game_n', [t.id])
      ])
      // a match keeps the number of its court when the court is switched off (flooded, closed)
      const courtNo = new Map(courts.rows.map((c) => [c.id, c.number]))
      const person = (p) => ({ first: p?.first || '', last: p?.last || '', country: p?.country ?? null })
      return ok({
        tournament: {
          slug: t.slug, title: t.title, venue: t.venue ?? null, city: t.city ?? null,
          starts_on: day(t.starts_on), ends_on: day(t.ends_on), status: t.status
        },
        courts: courts.rows.filter((c) => c.active).map((c) => ({ number: c.number, name: c.name ?? null })),
        draws: draws.rows.map((d) => ({ id: d.id, category: d.category, gender: d.gender, format: d.format, status: d.status })),
        entries: entries.rows.map((e) => ({
          id: e.id, draw_id: e.draw_id, seed: e.seed ?? null, name: e.name, players: [person(e.player1), person(e.player2)], final_rank: e.final_rank ?? null
        })),
        matches: tmatches.rows.map((m) => ({
          draw_id: m.draw_id, game_n: m.game_n, code: m.code, phase: m.phase, round: m.round,
          entry1_id: m.entry1_id ?? null, entry2_id: m.entry2_id ?? null,
          court: m.court_id ? courtNo.get(m.court_id) ?? null : null,
          scheduled_at: iso(m.scheduled_at), status: m.status,
          winner_entry_id: m.winner_entry_id ?? null, result: m.result ?? null, sets: m.sets ?? null
        }))
      })
    })
    // a database error is answered as it is and not kept
    if (result.status !== 200 && result.status !== 404) return { result, cacheable: false }
    const text = result.status === 200 ? boundedPublicText(s, result.body.data) : JSON.stringify(result.body)
    const answer = await preparedAnswer(result.status, text)
    return { result: answer, cacheable: true, tournamentId: result.status === 200 ? tournamentId : null, bytes: answer.raw.text.length + (answer.raw.gzip?.length ?? 0) }
  }

  // ------------------------------------------------------------------ matches a manager manages (PERM-09)
  /**
   * Owner decision 5 (PERM-09): a beach competition manager reopens only a
   * beach match it manages: one of a tournament it edits (created or
   * co-manages; the scored match linked by db/014, beach_tmatches.match_id or
   * matches.tournament_match_id), or one it recorded or edits itself. The
   * global admin reopens every match (lib/manageApi.js asks this for the
   * other accounts only). { sport, manages } of the match, null when there
   * is no such match, or { error } (503). Never throws.
   */
  async function managesMatch ({ userId, matchId } = {}) {
    if (!isUuid(matchId) || !isUuid(userId)) return null
    try {
      const { rows: [m] } = await pool.query(
        `SELECT to_jsonb(m) ->> 'sport_type' AS sport,
                (m.created_by = $2
                 OR EXISTS (SELECT 1 FROM public.match_editors e WHERE e.match_id = m.id AND e.user_id = $2)
                 OR EXISTS (SELECT 1 FROM public.beach_tmatches tm JOIN public.beach_tournaments t ON t.id = tm.tournament_id
                             WHERE (tm.match_id = m.id OR tm.id = m.tournament_match_id)
                               AND (t.created_by = $2 OR EXISTS (SELECT 1 FROM public.beach_tournament_managers bm
                                                                  WHERE bm.tournament_id = t.id AND bm.user_id = $2)))) AS manages
           FROM public.matches m WHERE m.id = $1`, [matchId, userId])
      return m ? { sport: m.sport === 'beach' ? 'beach' : 'indoor', manages: m.manages === true } : null
    } catch (err) {
      log.error?.(`[beach] manages-match failed: ${err?.code || ''} ${String(err?.message || err).slice(0, 200)}`)
      return { error: unavailable() }
    }
  }

  // ------------------------------------------------------------------ routing
  const ID = '([0-9a-fA-F-]{36})'
  const routes = [
    ['GET', /^\/api\/beach\/tournaments$/, (m, c) => listTournaments(c)],
    ['POST', /^\/api\/beach\/tournaments$/, (m, c) => createTournament(c)],
    ['GET', new RegExp(`^/api/beach/tournaments/${ID}$`), (m, c) => getTournament({ ...c, id: m[1] })],
    ['PATCH', new RegExp(`^/api/beach/tournaments/${ID}$`), (m, c) => updateTournament({ ...c, id: m[1] })],
    ['DELETE', new RegExp(`^/api/beach/tournaments/${ID}$`), (m, c) => deleteTournament({ ...c, id: m[1] })],
    ['POST', new RegExp(`^/api/beach/tournaments/${ID}/managers$`), (m, c) => addManager({ ...c, id: m[1] })],
    ['DELETE', new RegExp(`^/api/beach/tournaments/${ID}/managers/${ID}$`), (m, c) => removeManager({ ...c, id: m[1], userId: m[2] })],
    ['DELETE', new RegExp(`^/api/beach/tournaments/${ID}/invites/${ID}$`), (m, c) => removeInvite({ ...c, id: m[1], inviteId: m[2] })],
    ['GET', /^\/api\/beach\/invites$/, (m, c) => listInvites(c)],
    ['POST', new RegExp(`^/api/beach/invites/${ID}/accept$`), (m, c) => answerInvite({ ...c, id: m[1], accept: true })],
    ['POST', new RegExp(`^/api/beach/invites/${ID}/decline$`), (m, c) => answerInvite({ ...c, id: m[1], accept: false })],
    ['PUT', new RegExp(`^/api/beach/tournaments/${ID}/courts$`), (m, c) => putCourts({ ...c, id: m[1] })],
    ['POST', new RegExp(`^/api/beach/tournaments/${ID}/draws$`), (m, c) => createDraw({ ...c, id: m[1] })],
    ['POST', new RegExp(`^/api/beach/tournaments/${ID}/schedule$`), (m, c) => schedule({ ...c, id: m[1] })],
    ['POST', new RegExp(`^/api/beach/tournaments/${ID}/import$`), (m, c) => importTournament({ ...c, id: m[1] })],
    ['PATCH', new RegExp(`^/api/beach/draws/${ID}$`), (m, c) => updateDraw({ ...c, id: m[1] })],
    ['DELETE', new RegExp(`^/api/beach/draws/${ID}$`), (m, c) => deleteDraw({ ...c, id: m[1] })],
    ['POST', new RegExp(`^/api/beach/draws/${ID}/entries$`), (m, c) => createEntry({ ...c, id: m[1] })],
    ['PUT', new RegExp(`^/api/beach/draws/${ID}/seeds$`), (m, c) => putSeeds({ ...c, id: m[1] })],
    ['POST', new RegExp(`^/api/beach/draws/${ID}/generate$`), (m, c) => generate({ ...c, id: m[1] })],
    ['DELETE', new RegExp(`^/api/beach/draws/${ID}/bracket$`), (m, c) => resetBracket({ ...c, id: m[1] })],
    ['GET', new RegExp(`^/api/beach/draws/${ID}/ranking$`), (m, c) => ranking({ ...c, id: m[1] })],
    ['PATCH', new RegExp(`^/api/beach/entries/${ID}$`), (m, c) => updateEntry({ ...c, id: m[1] })],
    ['DELETE', new RegExp(`^/api/beach/entries/${ID}$`), (m, c) => deleteEntry({ ...c, id: m[1] })],
    ['PATCH', new RegExp(`^/api/beach/tmatches/${ID}$`), (m, c) => updateTmatch({ ...c, id: m[1] })],
    ['POST', new RegExp(`^/api/beach/tmatches/${ID}/status$`), (m, c) => setStatus({ ...c, id: m[1] })],
    ['POST', new RegExp(`^/api/beach/tmatches/${ID}/result$`), (m, c) => enterResult({ ...c, id: m[1] })],
    ['DELETE', new RegExp(`^/api/beach/tmatches/${ID}/result$`), (m, c) => withdrawResult({ ...c, id: m[1] })]
  ]

  /**
   * Route an authenticated /api/beach/* call. The caller (lib/manageApi.js)
   * has already checked that the account may read beach data at all.
   */
  async function route ({ method, pathname, query, body, user, access }) {
    let pathKnown = false
    for (const [m, re, handler] of routes) {
      const match = re.exec(pathname)
      if (!match) continue
      pathKnown = true
      if (m !== method) continue
      const ids = match.map((v, i) => (i > 0 && typeof v === 'string' ? v.toLowerCase() : v))
      if (ids.slice(1).some((v) => !isUuid(v))) return notFound()
      return handler(ids, { user, access, body, query })
    }
    return pathKnown ? METHOD_NOT_ALLOWED() : notFound()
  }

  return {
    route,
    publicTournament,
    managesMatch,
    listInvites,
    addManager,
    answerInvite,
    listTournaments,
    createTournament,
    getTournament,
    updateTournament,
    deleteTournament,
    generate,
    schedule,
    importTournament,
    enterResult,
    withdrawResult,
    setStatus,
    ranking
  }
}
