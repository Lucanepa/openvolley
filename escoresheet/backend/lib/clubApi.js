/**
 * clubApi — the club's API (db/044, docs/club-api.md): tokens a club manager
 * makes in the manager console, and /api/club/v1/* that those tokens call.
 *
 * A token belongs to one club (optionally one team) and carries scopes:
 *   read             the club, its teams, their games, the club's matches (no personal data)
 *   rosters:write    GET / PUT / DELETE the roster of a game
 *   teams:write      GET / PUT a team's squad (its saved team)
 *   licences:write   GET / PUT the licence lists (players, scorers, coaches)
 * Names, licence numbers and signatures are read only with the write scope
 * of that data, which needs the manager's password to make: a read token (a
 * website's) reaches none of them. No date of birth is kept or answered
 * (db/048); one a client still sends in a roster, a squad or a licence list
 * is dropped.
 * It acts as the manager who made it: every route calls the same functions the
 * manager console uses (lib/teams.js, lib/licences.js, lib/clubs.js), which
 * hold all the rules (the team must be the club's, the game the team's, the
 * gender rule, limits). Nothing here re-implements them. Games are read-only:
 * official games come from the VolleyManager schedule. A team route takes the
 * OpenVolley team id or a Swiss Volley team id (db/064; not the squad, which
 * is one per OpenVolley team whatever Swiss Volley teams share its name).
 *
 * Manager console (a session; server.js -> lib/manageApi.js):
 *   list({ clubId })                      the club's tokens (never the secret)
 *   create({ actorId, clubId, body })     { label, scopes, team_id?, expires_in_days?, password } -> the token, once
 *                                         a token with a write scope needs the manager's password
 *   revoke({ actorId, clubId, id })
 * API (a token; server.js):
 *   authenticate(raw)                     the principal, or { error } (401 / 403: its maker no
 *                                         longer manages the club or is deactivated)
 *   handle({ principal, method, pathname, query, body })   { status, body }
 *
 * Answers are { status, body } like lib/accounts.js; nothing throws. Personal
 * data (rosters, squads, licence lists) flows only to a token of that club with
 * the scope of that data; each such read is audited (club_api.read, at most
 * once per token and route in READ_AUDIT_MS), every write too (club_api.call).
 */
import { createHash, randomBytes } from 'node:crypto'
import { fail, invalid, isUuid, notFound, ok, unavailable } from './accounts.js'
import { LICENCE_LISTS } from './licences.js'
import { accessFromRoles } from './access.js'
import { SV_ID_RE } from './publicApi.js'
import { NOT_YOUR_GAME } from './teams.js'

export const SCOPES = Object.freeze(['read', 'rosters:write', 'teams:write', 'licences:write'])
export const WRITE_SCOPES = Object.freeze(['rosters:write', 'teams:write', 'licences:write'])
export const TOKEN_PREFIX = 'ovk_'
export const MAX_TOKENS_PER_CLUB = 20
export const MAX_EXPIRY_DAYS = 730
export const READ_AUDIT_MS = 10 * 60 * 1000
const TOKEN_RE = /^ovk_[A-Za-z0-9_-]{43}$/
const MISSING = new Set(['42P01', '42703'])
const DAY_MS = 86400000
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const iso = (v) => (v instanceof Date ? v.toISOString() : (v ?? null))
export const hashToken = (raw) => createHash('sha256').update(String(raw)).digest()

const UNAUTH = () => fail(401, 'OV_TOKEN_INVALID', 'Missing, unknown, revoked or expired API token')
const NEEDS_SCOPE = (s) => fail(403, 'OV_SCOPE_REQUIRED', `This token has no ${s} scope`)
const OWN_TEAM_ONLY = () => fail(403, 'OV_TOKEN_TEAM_ONLY', 'This token is limited to one team')
const MANAGER_GONE = () => fail(403, 'OV_TOKEN_OWNER', 'The manager who made this token no longer manages the club')
const PASSWORD_NEEDED = () => fail(403, 'OV_PASSWORD_REQUIRED', 'A token that can write needs your account password')
const PASSWORD_INVALID = () => fail(403, 'OV_PASSWORD_INVALID', 'Wrong password')
const SQUAD_TEAM_ID = () => fail(400, 'OV_TEAM_ID_REQUIRED', 'A squad belongs to the OpenVolley team (one per team name): use its id from GET /teams')

export function createClubApi ({ pool, audit, clubs, teams, licences = null, publicApi = null, auth = null, logger = console } = {}) {
  if (!pool || typeof pool.query !== 'function') throw new Error('createClubApi: pool is required')

  async function guarded (where, fn) {
    try {
      return await fn()
    } catch (err) {
      if (MISSING.has(err?.code)) return unavailable()
      logger.error?.(`[club-api] ${where} failed:`, err?.message)
      return unavailable()
    }
  }

  // token row and its audit row together: no token without its audit entry (never shown, never usable)
  async function withTx (fn) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const out = await fn(client)
      await client.query('COMMIT')
      return out
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      client.release()
    }
  }

  const tokenOut = (r) => ({
    id: r.id, label: r.label, prefix: r.prefix, scopes: r.scopes, team_id: r.team_id ?? null,
    created_at: iso(r.created_at), last_used_at: iso(r.last_used_at), expires_at: iso(r.expires_at), revoked_at: iso(r.revoked_at)
  })

  // ------------------------------------------------------------ manager console
  async function list ({ clubId } = {}) {
    if (!isUuid(clubId)) return notFound()
    return guarded('list', async () => {
      const { rows } = await pool.query(
        `SELECT id, label, prefix, scopes, team_id, created_at, last_used_at, expires_at, revoked_at
           FROM public.club_api_tokens WHERE club_id = $1 ORDER BY created_at DESC LIMIT 100`, [clubId])
      return ok({ tokens: rows.map(tokenOut) })
    })
  }

  async function create ({ actorId, clubId, body } = {}) {
    if (!isUuid(clubId)) return notFound()
    if (!isObj(body)) return invalid('body: must be an object')
    const label = typeof body.label === 'string' ? body.label.trim() : ''
    if (label.length < 1 || label.length > 60) return invalid('label: 1 to 60 characters')
    const scopes = Array.isArray(body.scopes) ? [...new Set(body.scopes)] : null
    if (!scopes || !scopes.length || scopes.some((s) => !SCOPES.includes(s))) return invalid(`scopes: any of ${SCOPES.join(', ')}`)
    if (WRITE_SCOPES.some((s) => scopes.includes(s)) && !scopes.includes('read')) scopes.unshift('read')
    const teamId = body.team_id ?? null
    if (teamId !== null && !isUuid(teamId)) return invalid('team_id: a team id or null')
    let expires = null
    if (body.expires_in_days != null) {
      const d = Number(body.expires_in_days)
      if (!Number.isInteger(d) || d < 1 || d > MAX_EXPIRY_DAYS) return invalid(`expires_in_days: 1 to ${MAX_EXPIRY_DAYS}`)
      expires = new Date(Date.now() + d * DAY_MS)
    }
    const writes = WRITE_SCOPES.some((s) => scopes.includes(s))
    if (writes) {
      if (typeof body.password !== 'string' || !body.password) return PASSWORD_NEEDED()
      if (!auth || typeof auth.verifyPassword !== 'function') return unavailable()
      let r
      try {
        r = await auth.verifyPassword(actorId, body.password)
      } catch (err) {
        if (err?.code === 'AUTH_BUSY') return fail(503, 'OV_BUSY', 'Busy, try again')
        throw err
      }
      if (r?.locked) return fail(429, 'OV_TOO_MANY_ATTEMPTS', 'Too many attempts. Please wait a few minutes.')
      if (r?.ok !== true) return PASSWORD_INVALID()
    }
    return guarded('create', async () => {
      if (teamId && !(await teams.teamOfClub(clubId, teamId))) return notFound()
      const { rows: [n] } = await pool.query(
        `SELECT count(*)::int AS n FROM public.club_api_tokens
          WHERE club_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`, [clubId])
      if (n.n >= MAX_TOKENS_PER_CLUB) return fail(409, 'OV_TOKEN_LIMIT', `At most ${MAX_TOKENS_PER_CLUB} active tokens per club: revoke one first`)
      const raw = TOKEN_PREFIX + randomBytes(32).toString('base64url')
      const row = await withTx(async (client) => {
        const { rows: [r] } = await client.query(
          `INSERT INTO public.club_api_tokens (club_id, created_by, team_id, label, prefix, token_hash, scopes, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id, label, prefix, scopes, team_id, created_at, last_used_at, expires_at, revoked_at`,
          [clubId, actorId, teamId, label, raw.slice(0, 8), hashToken(raw), scopes, expires])
        await audit(client, { actorId, action: 'club_api.token', details: { club_id: clubId, token_id: r.id, scopes, team_id: teamId, created: true } })
        return r
      })
      return { status: 201, body: { data: { token: raw, ...tokenOut(row) }, error: null } }
    })
  }

  async function revoke ({ actorId, clubId, id } = {}) {
    if (!isUuid(clubId) || !isUuid(id)) return notFound()
    return guarded('revoke', async () => {
      const found = await withTx(async (client) => {
        const { rows: [row] } = await client.query(
          `UPDATE public.club_api_tokens SET revoked_at = coalesce(revoked_at, now())
            WHERE id = $1 AND club_id = $2 RETURNING id`, [id, clubId])
        if (!row) return false
        await audit(client, { actorId, action: 'club_api.token', details: { club_id: clubId, token_id: id, revoked: true } })
        return true
      })
      if (!found) return notFound()
      return ok({ revoked: true })
    })
  }

  // ------------------------------------------------------------ token auth
  const lastTouch = new Map() // token id -> ms of the last last_used_at write
  async function authenticate (raw) {
    if (typeof raw !== 'string' || !TOKEN_RE.test(raw)) return { error: UNAUTH() }
    try {
      const { rows: [t] } = await pool.query(
        `SELECT t.id, t.club_id, t.created_by, t.team_id, t.scopes, p.roles,
                coalesce((to_jsonb(u) ->> 'banned_until')::timestamptz > now(), false) AS deactivated
           FROM public.club_api_tokens t
           JOIN auth.users u ON u.id = t.created_by
           LEFT JOIN public.profiles p ON p.user_id = t.created_by
          WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now())`, [hashToken(raw)])
      if (!t) return { error: UNAUTH() }
      // acts as its manager: gone while their account is deactivated (they cannot
      // sign in either) or when they no longer manage the club (an admin or super
      // admin made it: admins always may, as in the manager console)
      if (t.deactivated === true) return { error: MANAGER_GONE() }
      const stillManager = accessFromRoles(t.roles || []).isAdmin || await clubs.isManager(t.created_by, t.club_id)
      if (!stillManager) return { error: MANAGER_GONE() }
      const now = Date.now()
      if (now - (lastTouch.get(t.id) || 0) > 60000) {
        lastTouch.set(t.id, now)
        if (lastTouch.size > 5000) lastTouch.clear()
        pool.query('UPDATE public.club_api_tokens SET last_used_at = now() WHERE id = $1', [t.id]).catch(() => {})
      }
      return { principal: { tokenId: t.id, clubId: t.club_id, userId: t.created_by, teamId: t.team_id, scopes: t.scopes } }
    } catch (err) {
      if (MISSING.has(err?.code)) return { error: UNAUTH() }
      logger.error?.('[club-api] authenticate failed:', err?.message)
      return { error: unavailable() }
    }
  }

  // ------------------------------------------------------------ the API
  // a team: its OpenVolley id, or a Swiss Volley team id (digits, db/064)
  const TEAM = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9]{1,10})'
  const GAME = '([0-9]{1,12})'
  const MATCH = '([A-Za-z0-9_.:-]{1,200})'
  const q = (query, k) => { const v = query?.get?.(k); return v == null ? undefined : v }

  // the matches routes' club (lib/publicApi.js clubScope): the token's club, or its one team
  const scopeOf = (p) => ({ clubId: p.clubId, teamId: p.teamId })

  /**
   * db/064: the club's team of a Swiss Volley team id, by the name the newest
   * schedule row gives it, unless that row's club number is another club's;
   * or null. One club team can stand for several Swiss Volley teams (one name,
   * one per league): their games and rosters are told apart by the id
   * (svGames), the squad (one per club team) is not.
   */
  async function svTeamOf (clubId, sv) {
    const { rows: [t] } = await pool.query(
      `SELECT ct.id FROM (
         SELECT CASE WHEN g.team_home_sv_id = $2 THEN g.team_home ELSE g.team_away END AS name,
                CASE WHEN g.team_home_sv_id = $2 THEN g.club_home_number ELSE g.club_away_number END AS n
           FROM public.svrz_games g WHERE $2 IN (g.team_home_sv_id, g.team_away_sv_id)
          ORDER BY g.id DESC LIMIT 1) s
       JOIN public.club_teams ct ON lower(btrim(ct.team_name)) = lower(btrim(s.name))
       JOIN public.clubs c ON c.id = ct.club_id
      WHERE ct.club_id = $1 AND (s.n IS NULL OR c.sv_club_number IS NULL OR s.n = c.sv_club_number)`, [clubId, sv])
    return t?.id ?? null
  }
  /** The schedule's game numbers of a Swiss Volley team id (only `game`, when given). */
  const svGames = async (sv, game = null) => new Set((await pool.query(
    `SELECT game_number FROM public.svrz_games WHERE $1 IN (team_home_sv_id, team_away_sv_id)${game ? ' AND game_number = $2' : ''}`,
    game ? [sv, game] : [sv])).rows.map((r) => r.game_number))
  /** db/064: the Swiss Volley team ids of the club's teams (Map team id -> ids; a name can stand for several). */
  async function svTeamIds (clubId) {
    const { rows } = await pool.query(
      `SELECT DISTINCT ct.id, x.sv FROM (
         SELECT lower(btrim(g.team_home)) AS k, g.team_home_sv_id AS sv, g.club_home_number AS n FROM public.svrz_games g WHERE g.team_home_sv_id IS NOT NULL
         UNION ALL
         SELECT lower(btrim(g.team_away)), g.team_away_sv_id, g.club_away_number FROM public.svrz_games g WHERE g.team_away_sv_id IS NOT NULL) x
       JOIN public.club_teams ct ON lower(btrim(ct.team_name)) = x.k
       JOIN public.clubs c ON c.id = ct.club_id
      WHERE ct.club_id = $1 AND (x.n IS NULL OR c.sv_club_number IS NULL OR x.n = c.sv_club_number)`, [clubId])
    const out = new Map()
    for (const r of rows) out.set(r.id, [...(out.get(r.id) || []), r.sv])
    for (const ids of out.values()) ids.sort((a, b) => Number(a) - Number(b))
    return out
  }

  // [method, regex, scope, handler(match, ctx), personal?]; ctx = { p: principal, query, body, sv }
  // personal: the answer has names / licence numbers (read with that data's write scope, audited)
  // team routes check the team is the club's (and the token's team); the module does the rest.
  // A Swiss Volley team id becomes its club team's id in m[1] (what the audit
  // row names), the id itself goes on as ctx.sv
  const ownTeam = (fn) => async (m, c) => {
    let sv = null
    if (SV_ID_RE.test(m[1])) {
      sv = m[1]
      m[1] = await svTeamOf(c.p.clubId, sv)
      if (!m[1]) return notFound()
    }
    if (c.p.teamId && c.p.teamId !== m[1]) return OWN_TEAM_ONLY()
    if (!(await teams.teamOfClub(c.p.clubId, m[1]))) return notFound()
    return fn(m, { ...c, sv })
  }
  // a Swiss Volley team id's games only (its club team's name may stand for several teams)
  const svGamesOnly = async (sv, r) => {
    if (!sv || r.status !== 200) return r
    const own = await svGames(sv)
    return ok({ ...r.body.data, games: r.body.data.games.filter((g) => own.has(String(g.game_number))) })
  }
  // a roster by a Swiss Volley team id: the game must be that team's
  const svGame = (fn) => async (m, c) => (c.sv && !(await svGames(c.sv, m[2])).size ? NOT_YOUR_GAME() : fn(m, c))
  // a squad is the club team's, whatever Swiss Volley team of that name: its OpenVolley id only
  const squad = (fn) => (m, c) => (SV_ID_RE.test(m[1]) ? SQUAD_TEAM_ID() : ownTeam(fn)(m, c))
  const clubWide = (fn) => (m, c) => (c.p.teamId ? OWN_TEAM_ONLY() : fn(m, c))
  // PERM-13: read scope reaches no personal data. A game's roster summary
  // (lib/teams.js games) names the team manager who sent it and the scorer
  // who accepted it: the read routes answer the counts and times without them
  // (the keys stay, null, for software that reads them)
  const summaryWithoutNames = (roster) => (roster ? { ...roster, updated_by_name: null, used_by_name: null } : roster)
  const gameWithoutNames = (g) => ('roster' in g ? { ...g, roster: summaryWithoutNames(g.roster) } : g)
  const gamesWithoutNames = (r) => (r.status === 200 && Array.isArray(r.body?.data?.games)
    ? ok({ ...r.body.data, games: r.body.data.games.map(gameWithoutNames) })
    : r)
  const routes = [
    ['GET', /^\/club$/, 'read', clubWide(async (m, c) => {
      const r = await clubs.clubDetail({ id: c.p.clubId })
      if (r.status !== 200) return r
      // the club, its teams and contact address: not its managers' accounts (e-mail, name, id)
      const { id, name, teams: names, contact_email: contact, sv_club_number: sv } = r.body.data.club
      return ok({ club: { id, name, sv_club_number: sv ?? null, teams: names, contact_email: contact ?? null } })
    })],
    ['GET', /^\/teams$/, 'read', async (m, c) => {
      const r = await teams.clubTeams({ clubId: c.p.clubId })
      if (r.status !== 200) return r
      const sv = await svTeamIds(c.p.clubId)
      // ids and names only: the team managers' accounts are not the API's business
      return ok({ teams: r.body.data.teams.filter((t) => !c.p.teamId || t.id === c.p.teamId).map((t) => ({ id: t.id, name: t.name, sv_team_ids: sv.get(t.id) || [] })) })
    }],
    ['GET', new RegExp(`^/teams/${TEAM}/games$`), 'read', ownTeam(async (m, c) => gamesWithoutNames(await svGamesOnly(c.sv, await teams.games({ teamId: m[1] }))))],
    ['GET', new RegExp(`^/teams/${TEAM}/games/${GAME}/roster$`), 'rosters:write', ownTeam(svGame((m) => teams.getRoster({ teamId: m[1], game: m[2] }))), true],
    ['PUT', new RegExp(`^/teams/${TEAM}/games/${GAME}/roster$`), 'rosters:write', ownTeam(svGame((m, c) => teams.putRoster({ actorId: c.p.userId, teamId: m[1], game: m[2], body: c.body })))],
    ['DELETE', new RegExp(`^/teams/${TEAM}/games/${GAME}/roster$`), 'rosters:write', ownTeam(svGame((m, c) => teams.deleteRoster({ actorId: c.p.userId, teamId: m[1], game: m[2] })))],
    ['GET', new RegExp(`^/teams/${TEAM}/squad$`), 'teams:write', squad((m) => teams.squad({ teamId: m[1] })), true],
    ['PUT', new RegExp(`^/teams/${TEAM}/squad$`), 'teams:write', squad((m, c) => teams.putSquad({ actorId: c.p.userId, teamId: m[1], body: c.body }))],
    ['GET', /^\/licences$/, 'licences:write', clubWide((m, c) => (licences ? licences.clubList({ clubId: c.p.clubId }) : notFound())), true],
    ...LICENCE_LISTS.map((list) => ['PUT', new RegExp(`^/licences/${list}$`), 'licences:write',
      clubWide((m, c) => (licences ? licences.putList({ clubId: c.p.clubId, list, people: isObj(c.body) ? c.body.people : undefined, userId: c.p.userId }) : notFound()))]),
    // the club's games from today, all teams (a list of the per-team schedules)
    ['GET', /^\/games$/, 'read', async (m, c) => {
      const { rows } = await pool.query('SELECT id FROM public.club_teams WHERE club_id = $1 ' + (c.p.teamId ? 'AND id = $2' : '') + ' ORDER BY lower(team_name)', c.p.teamId ? [c.p.clubId, c.p.teamId] : [c.p.clubId])
      const out = []
      for (const t of rows.slice(0, 60)) {
        const r = await teams.games({ teamId: t.id })
        if (r.status === 200) for (const g of r.body.data.games) out.push({ team_id: t.id, ...gameWithoutNames(g) })
      }
      out.sort((a, b) => String(a.datetime ?? '').localeCompare(String(b.datetime ?? '')))
      return ok({ games: out })
    }],
    // the club's matches as the public API shows them (no names): by its Swiss
    // Volley club number, and its team names where the schedule has none
    // (lib/publicApi.js clubScope); ?team= a Swiss Volley team id
    ['GET', /^\/matches$/, 'read', async (m, c) => {
      if (!publicApi) return notFound()
      return publicApi.list({ from: q(c.query, 'from'), to: q(c.query, 'to'), status: q(c.query, 'status'), limit: q(c.query, 'limit'), team: q(c.query, 'team'), scope: scopeOf(c.p) })
    }],
    ['GET', new RegExp(`^/matches/${MATCH}(?:/(live|stats))?$`), 'read', async (m, c) => {
      if (!publicApi) return notFound()
      if (!(await publicApi.involves(m[1], scopeOf(c.p)))) return notFound()
      return m[2] === 'live' ? publicApi.live(m[1]) : m[2] === 'stats' ? publicApi.stats(m[1]) : publicApi.info(m[1])
    }]
  ]

  // a read of personal data: one audit row per token and route (team, game) every READ_AUDIT_MS
  const lastRead = new Map() // `${token}|${path}` -> ms
  async function auditRead (principal, hit) {
    const key = `${principal.tokenId}|${hit.m[0]}`
    const now = Date.now()
    if (now - (lastRead.get(key) || 0) < READ_AUDIT_MS) return
    if (lastRead.size > 5000) lastRead.clear()
    lastRead.set(key, now)
    const details = { token_id: principal.tokenId, club_id: principal.clubId, route: hit.r[1].source.slice(0, 80) }
    if (hit.m[1] && /^[0-9a-f-]{36}$/.test(hit.m[1])) details.team_id = hit.m[1]
    if (hit.m[2]) details.game_number = hit.m[2]
    await audit(pool, { actorId: principal.userId, action: 'club_api.read', details }).catch(() => {})
  }

  /** { status, body } for one call of a token; writes are audited with the token id, reads of personal data too. */
  async function handle ({ principal, method, pathname, query, body } = {}) {
    const sub = String(pathname || '').replace(/^\/api\/club\/v1/, '') || '/'
    let hit = null
    let methodOk = false
    for (const r of routes) {
      const m = r[1].exec(sub)
      if (!m) continue
      if (r[0] !== method) { methodOk = true; continue }
      hit = { r, m }
      break
    }
    if (!hit) return methodOk ? fail(405, 'OV_METHOD_NOT_ALLOWED', 'Method not allowed') : notFound()
    const [, , scope, fn] = hit.r
    if (!principal.scopes.includes(scope)) return NEEDS_SCOPE(scope)
    let out
    try {
      out = await fn(hit.m, { p: principal, query, body })
    } catch (err) {
      logger.error?.('[club-api] handler failed:', err?.message)
      out = unavailable()
    }
    if (hit.r[4] && method === 'GET' && out.status === 200) await auditRead(principal, hit)
    if (method !== 'GET') {
      audit(pool, { actorId: principal.userId, action: 'club_api.call', details: { token_id: principal.tokenId, club_id: principal.clubId, method, route: hit.r[1].source.slice(0, 80), status: out.status } }).catch(() => {})
    }
    return out
  }

  return { list, create, revoke, authenticate, handle }
}
