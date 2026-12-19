/**
 * regionAdmins — regional competition admins (db/067).
 *
 * Owner 2026-12-08: "the figure of regional competition admin that can do
 * admin but for the region only". For the clubs (clubs.region, db/065) and
 * the official games (svrz_games.region, db/062) of its regions it
 *   * is a manager of every club (the view club_manager_access, which the
 *     club manager checks read: lib/clubs.js isManager, lib/teams.js, ...),
 *   * picks the clubs' managers and contact address (the Clubs tab),
 *   * links accounts to the clubs and makes them managers (the account page),
 *   * releases and reopens the official matches of the region's games,
 *   * gives and takes the scorer role, to accounts of the region only.
 * Admins appoint it on the account page. lib/manageApi.js lets it into those
 * /api/admin routes (REGION_ADMIN_PATHS) and asks this module whether the
 * target is of its regions.
 *
 *   regionsOf(userId)                       the account's regions, [] for none
 *   setRegions({ actorId, userId, body })   PUT /api/admin/accounts/:id/regions { regions: [code] }
 *                                           (admins): the whole list; profiles.roles holds
 *                                           'region_admin' while it is not empty
 *   clubInRegions(clubId, regions)          the club is of one of them
 *   accountInRegions(userId, regions)       a member of a club of them, or an open sign-up
 *                                           request for one (db/025)
 *   matchInRegions(matchId, regions)        an indoor match whose official game (game_n) is
 *                                           in one of them
 * A database without db/067 has no regional admins.
 *
 * A region's "Sponsors on clothing" (db/069, owner 2026-12-19: "Zurich games
 * no, Innerschweiz yes"): Yes makes the scorer app ask, per team, in the
 * matches filled from the region's schedule games (frontend domain/sponsors.js).
 *   sponsorRegions()                        the regions saying Yes, sorted (GET
 *                                           /api/public/sponsor-regions: anyone, the app
 *                                           keeps it for offline)
 *   setSponsors({ actorId, body })          PUT /api/admin/region-settings
 *                                           { region, sponsors_on_clothing } (admins every
 *                                           region, a regional admin its own: manageApi)
 * A region without a row keeps the default (SPONSORS_DEFAULT_YES); a database
 * without db/069 answers the defaults and refuses a change.
 */

import { fail, invalid, isUuid, notFound, ok, unavailable } from './accounts.js'
import { ADMIN_ROLES, normalizeRoles } from './access.js'
import { connectClient } from './pgClient.js'

const MISSING = new Set(['42P01', '42703'])
const REGION_RE = /^[A-Z]{2,8}$/
const MAX_REGIONS = 20
// db/069: the regions whose games ask about sponsors while nothing is set (the rule before it)
export const SPONSORS_DEFAULT_YES = Object.freeze(['SVRI'])

/** A region code from a body: upper-case, or undefined when invalid. */
export function regionCode (raw) {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  return REGION_RE.test(s) ? s : undefined
}

/** A region list from a body: unique upper-case codes, or undefined when invalid. */
export function regionList (raw) {
  if (!Array.isArray(raw) || raw.length > MAX_REGIONS) return undefined
  const out = []
  for (const r of raw) {
    const s = typeof r === 'string' ? r.trim().toUpperCase() : ''
    if (!REGION_RE.test(s)) return undefined
    if (!out.includes(s)) out.push(s)
  }
  return out.sort()
}

export function createRegionAdmins ({ pool, audit, access = null, logger = console } = {}) {
  const log = logger

  const ask = async (sql, values) => {
    try {
      const { rows } = await pool.query(sql, values)
      return rows
    } catch (err) {
      if (MISSING.has(err?.code)) return []
      throw err
    }
  }

  /** The account's regions, sorted; [] for none or without db/067. Throws on a database error. */
  async function regionsOf (userId) {
    if (!isUuid(userId)) return []
    const rows = await ask('SELECT region FROM public.region_admins WHERE user_id = $1 ORDER BY region', [userId])
    return rows.map((r) => r.region)
  }

  async function clubInRegions (clubId, regions) {
    if (!isUuid(clubId) || !regions?.length) return false
    return (await ask('SELECT 1 FROM public.clubs WHERE id = $1 AND region = ANY($2::text[])', [clubId, regions])).length > 0
  }

  async function accountInRegions (userId, regions) {
    if (!isUuid(userId) || !regions?.length) return false
    const rows = await ask(
      `SELECT 1 FROM public.account_clubs ac JOIN public.clubs c ON c.id = ac.club_id
        WHERE ac.user_id = $1 AND c.region = ANY($2::text[])
       UNION ALL
       SELECT 1 FROM public.account_requests ar JOIN public.clubs c ON c.id = ar.club_id
        WHERE ar.user_id = $1 AND c.region = ANY($2::text[])
       LIMIT 1`, [userId, regions])
    return rows.length > 0
  }

  async function matchInRegions (matchId, regions) {
    if (!isUuid(matchId) || !regions?.length) return false
    const rows = await ask(
      `SELECT 1 FROM public.matches m
         JOIN LATERAL (SELECT sg.region FROM public.svrz_games sg
                        WHERE sg.game_number = m.game_n::text ORDER BY sg.id DESC LIMIT 1) g ON true
        WHERE m.id = $1 AND m.sport_type IS DISTINCT FROM 'beach' AND g.region = ANY($2::text[])`, [matchId, regions])
    return rows.length > 0
  }

  // an admin or a super admin: a regional admin changes neither its links, roles nor manager status
  async function isAdminAccount (userId) {
    if (!isUuid(userId)) return false
    const rows = await ask('SELECT roles FROM public.profiles WHERE user_id = $1', [userId])
    return rows.some((r) => normalizeRoles(r.roles).some((x) => ADMIN_ROLES.includes(x)))
  }

  /** PUT /api/admin/accounts/:id/regions { regions } (admins): the account's whole list. */
  async function setRegions ({ actorId, userId, body } = {}) {
    if (!isUuid(userId)) return notFound()
    const regions = body && typeof body === 'object' ? regionList(body.regions) : undefined
    if (!regions) return invalid(`regions: at most ${MAX_REGIONS} region codes (SVRZ, SVRBESO, ...)`)
    let client
    try {
      client = await connectClient(pool, log)
    } catch (err) {
      log.error?.(`[region-admins] set failed: ${err?.code || ''} ${String(err?.message || err).slice(0, 200)}`)
      return unavailable()
    }
    try {
      await client.query('BEGIN')
      const { rows: [u] } = await client.query('SELECT id FROM auth.users WHERE id = $1 FOR SHARE', [userId])
      if (!u) { await client.query('ROLLBACK'); return notFound() }
      const { rows: beforeRows } = await client.query('SELECT region FROM public.region_admins WHERE user_id = $1 ORDER BY region', [userId])
      const before = beforeRows.map((r) => r.region)
      await client.query('DELETE FROM public.region_admins WHERE user_id = $1 AND NOT (region = ANY($2::text[]))', [userId, regions])
      if (regions.length) {
        await client.query(
          `INSERT INTO public.region_admins (region, user_id, added_by)
           SELECT unnest($1::text[]), $2, $3 ON CONFLICT (region, user_id) DO NOTHING`,
          [regions, userId, isUuid(actorId) ? actorId : null])
      }
      // the role says "has regions" (lib/access.js isRegionAdmin); the database's
      // manager-role sync (db/030) leaves it where it is
      const { rows: [prof] } = await client.query('SELECT roles FROM public.profiles WHERE user_id = $1 LIMIT 1 FOR UPDATE', [userId])
      const roles = normalizeRoles(prof?.roles).filter((r) => r !== 'region_admin')
      const next = regions.length ? [...roles, 'region_admin'] : roles
      if (prof) await client.query('UPDATE public.profiles SET roles = $2::text[] WHERE user_id = $1', [userId, next])
      else if (regions.length) {
        await client.query(
          `INSERT INTO public.profiles (user_id, roles) SELECT $1, $2::text[]
            WHERE NOT EXISTS (SELECT 1 FROM public.profiles WHERE user_id = $1)`, [userId, next])
      }
      if (before.join(',') !== regions.join(',')) {
        await audit(client, { actorId, action: 'account.regions', targetUserId: userId, details: { before, after: regions } })
      }
      await client.query('COMMIT')
      return ok({ id: userId, regions })
    } catch (err) {
      try { await client.query('ROLLBACK') } catch { /* gone */ }
      if (MISSING.has(err?.code)) return fail(404, 'OV_NOT_FOUND', 'Regional admins are not set up on this server')
      log.error?.(`[region-admins] set failed: ${err?.code || ''} ${String(err?.message || err).slice(0, 200)}`)
      return unavailable()
    } finally {
      client.release()
      access?.invalidate?.(userId)
    }
  }

  const yesOf = (rows) => {
    const set = new Map(rows.map((r) => [r.region, r.sponsors_on_clothing === true]))
    const yes = SPONSORS_DEFAULT_YES.filter((r) => !set.has(r))
    for (const [r, on] of set) if (on) yes.push(r)
    return yes.sort()
  }

  /** The regions whose games ask about sponsors, sorted; the defaults without db/069. Throws on a database error. */
  async function sponsorRegions () {
    return yesOf(await ask('SELECT region, sponsors_on_clothing FROM public.region_settings', []))
  }

  /** PUT /api/admin/region-settings { region, sponsors_on_clothing } (the caller checked the region is the actor's). */
  async function setSponsors ({ actorId, body } = {}) {
    const region = regionCode(body?.region)
    if (!region) return invalid('region: a region code (SVRZ, SVRI, ...)')
    const on = body?.sponsors_on_clothing
    if (typeof on !== 'boolean') return invalid('sponsors_on_clothing: true or false')
    let client
    try {
      client = await connectClient(pool, log)
    } catch (err) {
      log.error?.(`[region-settings] set failed: ${err?.code || ''} ${String(err?.message || err).slice(0, 200)}`)
      return unavailable()
    }
    try {
      await client.query('BEGIN')
      const { rows: [row] } = await client.query('SELECT sponsors_on_clothing FROM public.region_settings WHERE region = $1 FOR UPDATE', [region])
      const before = row ? row.sponsors_on_clothing === true : SPONSORS_DEFAULT_YES.includes(region)
      await client.query(
        `INSERT INTO public.region_settings (region, sponsors_on_clothing, changed_by, changed_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (region) DO UPDATE SET sponsors_on_clothing = EXCLUDED.sponsors_on_clothing, changed_by = EXCLUDED.changed_by, changed_at = now()`,
        [region, on, isUuid(actorId) ? actorId : null])
      if (before !== on) await audit(client, { actorId, action: 'region.sponsors', details: { region, before, after: on } })
      const { rows } = await client.query('SELECT region, sponsors_on_clothing FROM public.region_settings')
      await client.query('COMMIT')
      return ok({ region, sponsors_on_clothing: on, yes: yesOf(rows) })
    } catch (err) {
      try { await client.query('ROLLBACK') } catch { /* gone */ }
      if (MISSING.has(err?.code)) return fail(404, 'OV_NOT_FOUND', 'Region settings are not set up on this server')
      log.error?.(`[region-settings] set failed: ${err?.code || ''} ${String(err?.message || err).slice(0, 200)}`)
      return unavailable()
    } finally {
      client.release()
    }
  }

  return { regionsOf, setRegions, clubInRegions, accountInRegions, matchInRegions, isAdminAccount, sponsorRegions, setSponsors }
}
