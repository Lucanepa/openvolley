/**
 * manageApi — routing and role checks of the new endpoints
 * (docs/scorer-accounts-spec.md section 5). server.js authenticates the
 * caller, applies the rate limits, reads the body and resolves `access`
 * (lib/access.js, from the database); this module decides who may call what
 * and hands the request to lib/accounts.js / lib/savedTeams.js.
 *
 *   GET    /api/me                                    any signed-in account (roles, flags per app)
 *   POST   /api/account/join { app }                  any signed-in account (joins indoor|beach)
 *   POST   /api/account/redeem-invite                 any signed-in account
 *   POST   /api/account/invite-preview { code }       the same: what redeeming would do, nothing kept
 *                                                    (the manager asks before it redeems a team link)
 *   POST   /api/match/official-check                  canScore in body.sport_type (else 403 OV_SCORER_REQUIRED)
 *   *      /api/admin/*[?app=indoor|beach]            isAdmin  (else 403 OV_FORBIDDEN), except:
 *   POST   /api/admin/matches/:id/reopen             isAdmin, or beach canManageTeams for a BEACH
 *                                                    match it manages (beach:competition_manager;
 *                                                    owner decision 5: a match of a tournament it
 *                                                    edits, or one it recorded or edits,
 *                                                    lib/beachTournaments.js managesMatch; the sport
 *                                                    of the match row, lib/accounts.js reopenMatch)
 *   GET    /api/saved-teams[?sport=indoor|beach|all]  canReadTeams of that sport (no sport = indoor;
 *                                                     all = the sports the account may read); without
 *                                                     indoor canManageTeams the indoor teams of the
 *                                                     account's own matches this season only (owner
 *                                                     decision 1), without beach canManageTeams the
 *                                                     pairs of its own tournaments only (owner
 *                                                     decision 5; lib/savedTeams.js getBundle scope)
 *   POST/PATCH/DELETE/PUT /api/saved-teams/*         canManageTeams of the competition's sport (a
 *                                                     DELETE of one with content: ?confirm=<its name>);
 *                                                     a beach competition (its teams too) only by its
 *                                                     owner or an admin (owner decision 5,
 *                                                     lib/savedTeams.js mayManageCompetition)
 *   *      /api/beach/*                               beach canReadTeams (beach:scorer, beach:competition_manager,
 *                                                     admin); lib/beachTournaments.js decides the rest (T1)
 *   *      /api/approvals[/:id], /api/account/approvals, /api/account/approval-pin[/remove],
 *          /api/admin/approvals                      410 OV_APPROVAL_REMOVED (approval with a PIN was
 *                                                    removed 27.11.2026; server.js answers before the session)
 *   *      /api/admin/data/*                         isSuperAdmin: the Data tab, every table of the
 *                                                    public schema one row at a time (lib/dataAdmin.js)
 *   GET    /api/admin/sql/schema, POST /api/admin/sql isSuperAdmin: the SQL tab (lib/sqlWorkspace.js)
 *   GET/PATCH/DELETE /api/admin/errors[/...]        isSuperAdmin: the Errors tab (lib/errorTracker.js, db/050)
 *   GET    /api/admin/support-logs, GET /api/admin/support-logs/:id/download, DELETE /api/admin/support-logs/:id
 *                                                    isSuperAdmin: "Send to support" logs in the Errors tab
 *                                                    (lib/supportLogs.js, db/068; a download is audited)
 *   GET    /api/admin/matches/:id/revisions          isAdmin: undone / edited events (db/015)
 *   GET    /api/admin/matches/:id/closures           isAdmin: the closed record of each reopen, and the re-close (db/039)
 *   GET    /api/admin/matches/:id/pin                isAdmin: the match's game PIN (audited match.pin_viewed);
 *                                                    { pin, stored: plain|hashed|none }: a hashed one cannot be read back
 *   POST   /api/admin/matches/:id/pin                isAdmin: a new game PIN, answered once (audited match.pin_reset)
 *   GET    /api/admin/matches/:id/final-mail         isAdmin: the final mail of the match's latest close: its
 *                                                    state, how many addresses (a count) and whether the PDF is there
 *   POST   /api/admin/matches/:id/final-mail         isAdmin: that mail now, whatever the switch and whenever the
 *                                                    match closed (again: a resend); audited match.final_mail_manual
 *   GET    /api/admin/activity?match=&account=&...   isAdmin: the activity log (db/016; a read of a match or an account audited)
 *   GET    /api/admin/clubs                          isAdmin: clubs, their teams, the rule (db/018, lib/clubs.js)
 *   POST   /api/admin/clubs, PATCH/DELETE /api/admin/clubs/:id   isAdmin
 *   GET    /api/admin/club-teams?q=                  isAdmin: VolleyManager team names with their club
 *   GET    /api/admin/sv-clubs?q=                    isAdmin: the schedule's Swiss Volley clubs with their teams (db/063)
 *   PUT    /api/admin/accounts/:id/clubs             isAdmin: the account's clubs (the whole list); manager_club_ids:
 *                                                    the ones it manages (db/020), of those clubs
 *   PATCH  /api/admin/accounts/:id { first_name?, last_name?, email?, license_number? }  isAdmin: the account's name
 *                                                    and address (a super admin's only by a super admin)
 *   POST   /api/admin/accounts/:id/deactivate        isAdmin: the account can no longer sign in (its
 *                                                     sessions end); nothing is deleted
 *   POST   /api/admin/accounts/:id/reactivate        isAdmin: it can sign in again
 *   POST   /api/admin/accounts/:id/delete { email }  isAdmin: deletes the account (its personal data;
 *                                                    the match records stay); a super admin only
 *                                                    by a super admin, never the caller's own,
 *                                                    never the last super admin (lib/accounts.js)
 *   POST   /api/admin/accounts/:id/reject { email }  isAdmin: the same for a sign-up without any role
 *   PUT    /api/admin/club-rule                      isAdmin: { enabled }
 *   PUT    /api/admin/clubs/:id/managers             isAdmin: { user_ids } the club's managers (db/020), each an
 *                                                    account linked to the club (lib/clubs.js managerCandidates)
 *   GET    /api/admin/clubs/:id/manager-candidates   isAdmin: the accounts linked to the club
 *   POST   /api/admin/clubs/:id/manager-invites      isAdmin: { email } a club manager link mailed (db/029)
 *   GET/PATCH /api/club/:id                          a manager of that club (db/020), or isAdmin:
 *                                                    the club; PATCH { contact_email }
 *   GET    /api/club/:id/members                     the same: the accounts that score for it
 *   DELETE /api/club/:id/members/:userId             the same: the club link only
 *   GET/POST /api/club/:id/invites                   the same: that club's codes; new ones are
 *                                                    indoor, of the club, scorer|referee, <= 50 uses,
 *                                                    <= 90 days (lib/clubs.js clubInviteBody)
 *   POST   /api/club/:id/invites/:inviteId/revoke    the same: a code of that club only
 *   GET    /api/games/calendar?from=&to=&region=     isAdmin, indoor canManageTeams (any region) or a
 *                                                    regional admin (its regions): one region's
 *                                                    schedule of a month view (region required),
 *                                                    schedule columns only
 *   GET    /api/games/today                          any signed-in account: today's home games of
 *                                                    its clubs (the scorer app's Official game);
 *                                                    no referee's date of birth (db/048); the
 *                                                    referees' licences (db/051) for admins and
 *                                                    indoor scorers only
 *   PUT    /api/club/:id/licences/:list { people }   a manager of that club, or isAdmin (db/024):
 *                                                    one licence list (players|scorers|coaches) replaced
 *   GET    /api/club/:id/licences                    the same: every person once, its lists and teams
 *   POST   /api/club/:id/licences/people { people }  the same: people typed in by hand added to the
 *                                                    club's lists (db/026), never over an existing row
 *   DELETE /api/club/:id/licences/rows/:rowId        the same: one row added by hand (db/037)
 *   GET    /api/team/:id/club-players                whoever may manage the team (lib/teams.js
 *                                                    mayManage): the club's players of the team's
 *                                                    gender, the people of its saved team, the team's
 *                                                    gender and age class (owner decision 2)
 *   GET    /api/team/:id/club-people?q=              the same: a few people of the club's lists by
 *                                                    name or licence number (an official)
 *   POST   /api/team/:id/club-people { people }      the same: as POST /api/club/:id/licences/people,
 *                                                    to the team's club (db/026)
 *   GET    /api/team/:id/roster-suggestions          the same: the team's open suggestions (db/058, PERM-04):
 *                                                    another club's closed official match's roster of the
 *                                                    team, with what confirming would change
 *   POST   /api/team/:id/roster-suggestions/:sid     the same: { decision: confirm | reject }
 *   GET    /api/club-licences                        indoor canReadTeams: the players lists and every
 *                                                    person of the lists of the caller's clubs, for the
 *                                                    scoring tablet (offline first)
 *   GET    /api/club-licences/dob?club=&sv=          the same: apps before db/048 ask it for dates of
 *                                                    birth; always { people: [] } (none is kept)
 *   POST   /api/admin/accounts/:id/requests          isAdmin: approve / reject parts of the account's
 *                                                    sign-up request, a part's club or team changed
 *                                                    first if need be (db/025, lib/accountRequests.js)
 *   GET    /api/club/:id/requests                    a manager of that club, or isAdmin: the requests
 *                                                    of that club (scorer, team manager of its teams,
 *                                                    club manager); referee requests are admins' only
 *   POST   /api/club/:id/requests/:userId            the same: { approve: [{ id, team_id? }], reject: [id] }
 *                                                    for parts of that club (a team of the club only)
 *   GET    /api/team/:id/requests                    whoever may manage the team (lib/teams.js
 *                                                    mayManage): its team manager requests
 *   POST   /api/team/:id/requests/:userId            the same: { approve: [{ id }], reject: [id] }; a team
 *                                                    manager's approve is a proposal that a manager of the
 *                                                    club (or an admin) confirms (owner decision 3, db/036),
 *                                                    and the club's managers are told
 *   GET    /api/saved-teams/vm-teams?q=              indoor canManageTeams: the schedule's team names
 *                                                    (svrz_games home and away) with their club, for
 *                                                    the saved team editor
 *   GET    /api/notifications?app=indoor|beach       any signed-in account: its own notices of that
 *                                                    manager, newest first (db/028, lib/signupNotices.js)
 *   POST   /api/notifications/read { ids } | { all }  the same: marks its own notices read
 *   GET/PUT /api/settings                            isAdmin or indoor canManageTeams: the app's
 *                                                    switches ({ send_final_email }, db/021)
 *   GET    /api/admin/region-settings                isAdmin or a regional admin: { yes: [region],
 *                                                    editable: [region] | null (every region) }
 *   PUT    /api/admin/region-settings { region, sponsors_on_clothing }  isAdmin any region, a
 *                                                    regional admin its own: "Sponsors on clothing"
 *                                                    of the region's games (db/069, audited)
 *   DELETE /api/admin/activity?match=|account=&confirm=yes  isAdmin: delete on request (audited; the list's filters)
 *   GET    /api/scoresheets?app=indoor|beach&state=&q=  canManageTeams of that sport (admins and its
 *                                                    competition managers; no app = indoor)
 *   GET    /api/scoresheets/:id/pdf[?download=1]     canManageTeams of the match's sport: the stored
 *                                                    PDF (binary, audited; lib/scoresheets.js)
 *   GET    /api/scoresheets/:id/match                admin: the match's whole record to draw its
 *                                                    sheet again ("Rebuild PDF"; audited)
 *   POST   /api/scoresheets/:id/rebuild              admin { reason, fileBase64 }: that PDF stored
 *                                                    as the match's newest, also closed (audited)
 *   POST   /api/scoresheets/:id/rebuild-vector       admin { reason }: the server prints the match
 *                                                    as a vector PDF and stores it as the newest
 *                                                    (audited; 503 OV_RENDER_UNAVAILABLE without
 *                                                    the render service: the manager captures it)
 *   POST   /api/scoresheets/:id/view                 the same check and audit: a short-lived
 *                                                    link to that PDF for the browser's viewer
 *                                                    (served by server.js, /api/scoresheet-view/)
 *
 * Sports (db/012, lib/access.js): every check uses the sport of the ROW (the
 * body's sport_type, the competition of a saved team, the match of an
 * approval), never the app the client says it is. Only the global admin
 * administers both apps (v1).
 *
 * route() returns { status, body, changes? } (or { status, file } for a
 * scoresheet PDF) and never throws (the handlers
 * never throw either).
 */

import { fail, invalid, notFound, ok, unavailable } from './accounts.js'
import { regionCode } from './regionAdmins.js'
import { clubInviteBody } from './clubs.js'
import { teamInviteBody } from './teams.js'
import { LICENCE_LISTS } from './licences.js'
import { SPORTS, accessForSport, sportsWith } from './access.js'
import { mayManageCompetition } from './savedTeams.js'

// Approval with a PIN was removed (owner 27.11.2026: officials sign by hand).
// Its old paths answer 410 so apps still installed get a clean error.
export const APPROVAL_REMOVED = () => fail(410, 'OV_APPROVAL_REMOVED', 'Approval with a PIN was removed. Officials sign by hand.')

const FORBIDDEN = () => fail(403, 'OV_FORBIDDEN', 'You do not have access to this')
const SCORER_REQUIRED = () => fail(403, 'OV_SCORER_REQUIRED', 'Your account is not approved for official matches yet')
const METHOD_NOT_ALLOWED = () => fail(405, 'OV_METHOD_NOT_ALLOWED', 'Method not allowed')

// The one admin route a beach competition manager may call (owner,
// 2026-10-21): reopening a closed beach match. accounts.reopenMatch checks the
// match's own sport under its row lock; an indoor match stays admin-only.
const REOPEN_RE = /^\/api\/admin\/matches\/[^/]+\/reopen$/
// The Data tab (lib/dataAdmin.js): /api/admin/data/tables[/<table>[/rows|/row|/row/delete]]
const DATA_RE = /^\/api\/admin\/data(\/|$)/
// The SQL tab (lib/sqlWorkspace.js): /api/admin/sql, /api/admin/sql/schema
const SQL_RE = /^\/api\/admin\/sql(\/|$)/
// The Errors tab (lib/errorTracker.js, db/050): /api/admin/errors[/<id>[/events]], /api/admin/errors/events
const ERRORS_RE = /^\/api\/admin\/errors(\/|$)/
const ERRORS_PATH_RE = /^\/api\/admin\/errors(?:\/(events|[0-9a-fA-F-]{36})(\/events)?)?$/
// "Send to support" logs (lib/supportLogs.js, db/068): /api/admin/support-logs[/<id>[/download]]
const SUPPORT_LOGS_RE = /^\/api\/admin\/support-logs(\/|$)/
const SUPPORT_LOGS_PATH_RE = /^\/api\/admin\/support-logs(?:\/([0-9a-fA-F-]{36})(\/download)?)?$/
const DATA_PATH_RE = /^\/api\/admin\/data\/tables(?:\/([a-z_][a-z0-9_]{0,62})(\/rows|\/row|\/row\/delete)?)?$/
const beachManager = (access) => accessForSport(access, 'beach').canManageTeams === true
const ID = '([0-9a-fA-F-]{36})'
const UUID_PART = '[0-9a-fA-F-]{36}'
// db/067: the /api/admin routes a regional competition admin may call (each
// route below then checks the target is of its regions, adminOr)
const REGION_ADMIN_PATHS = [
  /^\/api\/admin\/accounts$/, new RegExp(`^/api/admin/accounts/${UUID_PART}/(roles|clubs)$`),
  /^\/api\/admin\/clubs$/, new RegExp(`^/api/admin/clubs/${UUID_PART}(/managers|/manager-candidates|/manager-invites)?$`),
  /^\/api\/admin\/sv-clubs$/, /^\/api\/admin\/official-games$/, /^\/api\/admin\/matches$/,
  new RegExp(`^/api/admin/matches/${UUID_PART}/(release-game|reopen)$`),
  // db/069: its regions' "Sponsors on clothing"
  /^\/api\/admin\/region-settings$/
]
const NOT_YOUR_REGION = () => fail(403, 'OV_NOT_YOUR_REGION', 'This is not of your region')

/** Which family a path belongs to, or null (also used by server.js, before the module loads). */
export function manageFamilyOf (pathname) {
  if (pathname === '/api/me') return 'me'
  if (pathname === '/api/account/join') return 'join'
  if (pathname === '/api/account/redeem-invite' || pathname === '/api/account/invite-preview') return 'account'
  if (pathname === '/api/match/official-check') return 'officialCheck'
  // the removed approval paths (APPROVAL_REMOVED), the admin search included
  if (pathname === '/api/approvals' || pathname.startsWith('/api/approvals/') || pathname === '/api/account/approvals' ||
    pathname === '/api/account/approval-pin' || pathname === '/api/account/approval-pin/remove' || pathname === '/api/admin/approvals') return 'approvals'
  if (pathname.startsWith('/api/admin/')) return 'admin'
  if (pathname === '/api/saved-teams' || pathname.startsWith('/api/saved-teams/')) return 'savedTeams'
  if (pathname.startsWith('/api/beach/')) return 'beach'
  if (pathname === '/api/scoresheets' || pathname.startsWith('/api/scoresheets/')) return 'scoresheets'
  if (pathname.startsWith('/api/club/')) return 'club'
  if (pathname === '/api/games/today' || pathname === '/api/games/calendar') return 'games'
  if (pathname.startsWith('/api/team/')) return 'team'
  if (pathname === '/api/game-rosters' || pathname.startsWith('/api/game-rosters/')) return 'gameRosters'
  if (pathname === '/api/club-licences' || pathname.startsWith('/api/club-licences/')) return 'clubLicences'
  if (pathname === '/api/settings') return 'settings'
  if (pathname === '/api/notifications' || pathname === '/api/notifications/read') return 'notifications'
  if (pathname.startsWith('/api/match-editors/')) return 'matchEditors'
  return null
}

export function createManageApi ({ accounts, savedTeams, beach = null, revisions = null, activity = null, scoresheets = null, clubs = null, finalMail = null, teams = null, licences = null, requests = null, notices = null, clubApi = null, dataAdmin = null, sqlWorkspace = null, errors = null, saveBack = null, regionAdmins = null, supportLogs = null }) {
  const q = (query, k) => {
    const v = query?.get?.(k)
    return v == null ? undefined : v
  }
  const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

  // Role checks of one sport: an async need(ids, ctx) answers null (allowed)
  // or the refusal; a target the sport of which is unknown (no such row, a
  // bad body) is left to the handler (404 / 400).
  const scoreInBodySport = (m, c) =>
    accessForSport(c.access, c.body?.sport_type === 'beach' ? 'beach' : 'indoor').canScore ? null : SCORER_REQUIRED()
  // A saved-teams target also names its competition's owner (`owner`): a beach
  // competition is changed only by its owner or an admin (owner decision 5)
  const manageTeamsOf = (resolve) => async (m, c) => {
    const r = await resolve(m, c)
    if (r?.error) return r.error
    if (!r?.sport) return null
    if (!accessForSport(c.access, r.sport).canManageTeams) return FORBIDDEN()
    if (r.owner !== undefined && !mayManageCompetition({ sport: r.sport, owner: r.owner, userId: c.user?.id, isAdmin: c.access?.isAdmin === true })) return FORBIDDEN()
    return null
  }
  const competitionSport = (id) => savedTeams.sportOf({ competitionId: id })
  const teamSport = (id) => savedTeams.sportOf({ teamId: id })
  const newCompetitionSport = (m, c) => {
    const sport = isPlainObject(c.body) ? (c.body.sport ?? 'indoor') : null
    return { sport: SPORTS.includes(sport) ? sport : null }
  }
  const newTeamSport = (m, c) => (isPlainObject(c.body) && typeof c.body.competition_id === 'string'
    ? competitionSport(c.body.competition_id.toLowerCase())
    : { sport: null })
  // GET ?sport=: that sport's read right; 'all' is the sports the account may read
  const readTeams = (m, c) => {
    const sport = q(c.query, 'sport') || 'indoor'
    if (sport === 'all') return sportsWith(c.access, 'canReadTeams').length ? null : FORBIDDEN()
    if (!SPORTS.includes(sport)) return null // the handler answers 400
    return accessForSport(c.access, sport).canReadTeams ? null : FORBIDDEN()
  }
  // db/067: an admin, or a regional admin whose regions `inScope(m, c, regions)`
  // holds the target in (ctx.regions then names them for the handler)
  const adminOr = (inScope) => async (m, c) => {
    if (c.access?.isAdmin) return null
    if (!c.access?.isRegionAdmin || !regionAdmins) return FORBIDDEN()
    const regions = await regionAdmins.regionsOf(c.user.id)
    if (!regions.length) return FORBIDDEN()
    if (!(await inScope(m, c, regions))) return NOT_YOUR_REGION()
    c.regions = regions
    return null
  }
  const anyRegion = () => true
  // ?region= of a list (its region drop-down, owner 2026-12-08): a region code or nothing
  const regionParam = (c) => { const r = q(c.query, 'region'); return typeof r === 'string' && /^[A-Z]{2,8}$/.test(r) ? r : null }
  // the regions a list shows: the drop-down's, within a regional admin's own
  const listRegions = (c) => {
    const r = regionParam(c)
    if (c.regions) return r ? c.regions.filter((x) => x === r) : c.regions
    return r ? [r] : null
  }
  const clubOfRegion = (m, c, regions) => regionAdmins.clubInRegions(m[1], regions)
  // an account of its regions (a member or an open join request), never an admin's
  const accountOfRegion = async (m, c, regions) => (await regionAdmins.accountInRegions(m[1], regions)) && !(await regionAdmins.isAdminAccount(m[1]))
  const matchOfRegion = (m, c, regions) => regionAdmins.matchInRegions(m[1], regions)

  // POST /api/admin/matches/:id/reopen: an admin any match; a beach competition
  // manager a beach match it manages (owner decision 5, PERM-09); a regional
  // admin an indoor match of its regions' games (db/067). An unknown
  // match is the handler's 404; reopenMatch checks the sport again under the
  // match's row lock.
  const reopenAllowed = async (m, c) => {
    if (c.access?.isAdmin) return null
    if (c.access?.isRegionAdmin && regionAdmins) {
      const refusal = await adminOr(matchOfRegion)(m, c)
      if (!refusal) return null
    }
    if (!beachManager(c.access) || typeof beach?.managesMatch !== 'function') return FORBIDDEN()
    const r = await beach.managesMatch({ userId: c.user.id, matchId: m[1] })
    if (r?.error) return r.error
    if (!r) return null
    return r.sport === 'beach' && r.manages ? null : FORBIDDEN()
  }
  // GET /api/scoresheets?app=: that sport's competition managers (admins count)
  const manageSheetsOfApp = (m, c) => {
    const app = q(c.query, 'app') || 'indoor'
    if (!SPORTS.includes(app)) return null // the handler answers 400
    return accessForSport(c.access, app).canManageTeams ? null : FORBIDDEN()
  }
  const sheets = (fn) => (scoresheets ? fn(scoresheets) : notFound())
  // db/020: a manager of the club in the path (m[1]), or an admin. A server
  // built without lib/clubs.js leaves it to the handler (404).
  const clubManagerOf = async (m, c) => {
    if (c.access?.isAdmin || !clubs) return null
    return (await clubs.isManager(c.user.id, m[1])) ? null : FORBIDDEN()
  }
  const club = (fn) => (clubs ? fn(clubs) : notFound())
  // db/023: a team manager of the team in the path (m[1]), a manager of its
  // club, or an admin. A server built without lib/teams.js answers 404.
  const teamManagerOf = async (m, c) => {
    if (!teams) return notFound()
    return (await teams.mayManage({ userId: c.user.id, access: c.access, teamId: m[1] })) ? null : FORBIDDEN()
  }
  const team = (fn) => (teams ? fn(teams) : notFound())
  // db/023: the team (m[2]) must be one of the club's (m[1])
  const clubTeam = (fn) => async (m, c) => {
    if (!teams) return notFound()
    if (!(await teams.teamOfClub(m[1], m[2]))) return notFound()
    return fn(m, c)
  }
  const teamInvite = clubTeam((m, c) => {
    const r = teamInviteBody(c.body)
    if (r.error) return invalid(r.error)
    return accounts.createInvite({ actorId: c.user.id, body: { ...r.body, label: 'Team link', role: 'team_manager', team_id: m[2], club_id: m[1], sport: 'indoor' }, app: 'indoor' })
  })
  // GET /api/game-rosters: an indoor scorer (the saved teams' read right)
  const readIndoorTeams = (m, c) => (accessForSport(c.access, 'indoor').canReadTeams ? null : FORBIDDEN())
  // db/024: a club's licence lists (lib/licences.js); 404 on a server built without it
  const lic = (fn) => (licences ? fn(licences) : notFound())
  // db/058 (PERM-04): another club's official match's roster for the team, to confirm or reject
  const sug = (fn) => (saveBack?.listSuggestions ? fn(saveBack) : notFound())
  // the list is part of the path, one route each (an enum, never a uuid)
  const licenceListRoutes = LICENCE_LISTS.map((list) => ['PUT', new RegExp(`^/api/club/${ID}/licences/${list}$`), clubManagerOf,
    (m, c) => lic((l) => l.putList({ clubId: m[1], list, people: isPlainObject(c.body) ? c.body.people : undefined, userId: c.user.id }))])

  // db/025: sign-up requests (lib/accountRequests.js); 404 on a server built without it
  const req = (fn) => (requests ? fn(requests) : notFound())
  // the saved team editor's VolleyManager names: OpenVolley's competition managers (and admins)
  const manageIndoorTeams = (m, c) => (accessForSport(c.access, 'indoor').canManageTeams ? null : FORBIDDEN())

  const clubInvite = (m, c) => {
    const r = clubs ? clubInviteBody(c.body) : null
    if (!r) return notFound()
    if (r.error) return invalid(r.error)
    return accounts.createInvite({ actorId: c.user.id, body: { ...r.body, club_id: m[1], sport: 'indoor' }, app: 'indoor' })
  }

  // [method, regex, need, handler(match, ctx)]
  const routes = [
    ['GET', /^\/api\/me$/, 'any', async (m, c) => {
      const r = await accounts.me({ userId: c.user.id, access: c.access })
      // db/067: a regional admin's regions (the manager's tabs and pages)
      if (r.status === 200 && r.body?.data && c.access?.isRegionAdmin && regionAdmins) r.body.data.adminRegions = await regionAdmins.regionsOf(c.user.id)
      return r
    }],
    ['POST', /^\/api\/account\/join$/, 'any', (m, c) => accounts.joinApp({ userId: c.user.id, body: c.body })],
    ['POST', /^\/api\/account\/redeem-invite$/, 'any', (m, c) => accounts.redeemInvite({ userId: c.user.id, code: c.body?.code })],
    ['POST', /^\/api\/account\/invite-preview$/, 'any', (m, c) => accounts.redeemInvite({ userId: c.user.id, code: c.body?.code, preview: true })],
    // db/028: the manager's notices (lib/signupNotices.js), each account its own
    ['GET', /^\/api\/notifications$/, 'any', (m, c) => (notices ? notices.list({ userId: c.user.id, app: q(c.query, 'app') }) : notFound())],
    ['POST', /^\/api\/notifications\/read$/, 'any', (m, c) => (notices ? notices.markRead({ userId: c.user.id, app: q(c.query, 'app'), body: c.body }) : notFound())],
    ['POST', /^\/api\/match\/official-check$/, scoreInBodySport, (m, c) => accounts.officialCheck({ userId: c.user.id, access: c.access, body: c.body })],

    // db/067: a regional admin lists the accounts of its regions' clubs and gives or takes the scorer role
    ['GET', /^\/api\/admin\/accounts$/, adminOr(anyRegion), (m, c) => accounts.listAccounts({ filter: q(c.query, 'filter') || 'pending', q: q(c.query, 'q') ?? '', limit: q(c.query, 'limit'), app: q(c.query, 'app'), regions: c.regions, region: regionParam(c) })],
    ['POST', new RegExp(`^/api/admin/accounts/${ID}/roles$`), adminOr(accountOfRegion), (m, c) => accounts.setRoles({ actor: { id: c.user.id, access: c.access }, userId: m[1], body: c.body, scorerOnly: !!c.regions })],
    // db/067: an admin appoints regional admins
    ['PUT', new RegExp(`^/api/admin/accounts/${ID}/regions$`), 'admin', (m, c) => (regionAdmins ? regionAdmins.setRegions({ actorId: c.user.id, userId: m[1], body: c.body }) : notFound())],
    ['PATCH', new RegExp(`^/api/admin/accounts/${ID}$`), 'admin', (m, c) => accounts.updateProfile({ actor: { id: c.user.id, access: c.access }, userId: m[1], body: c.body })],
    // Deleting an account (lib/accounts.js deleteAccount): delete, or reject a sign-up without a role
    ['POST', new RegExp(`^/api/admin/accounts/${ID}/deactivate$`), 'admin', (m, c) => accounts.setActive({ actor: { id: c.user.id, access: c.access }, userId: m[1], active: false })],
    ['POST', new RegExp(`^/api/admin/accounts/${ID}/reactivate$`), 'admin', (m, c) => accounts.setActive({ actor: { id: c.user.id, access: c.access }, userId: m[1], active: true })],
    ['POST', new RegExp(`^/api/admin/accounts/${ID}/delete$`), 'admin', (m, c) => accounts.deleteAccount({ actor: { id: c.user.id, access: c.access }, userId: m[1], body: c.body })],
    ['POST', new RegExp(`^/api/admin/accounts/${ID}/reject$`), 'admin', (m, c) => accounts.deleteAccount({ actor: { id: c.user.id, access: c.access }, userId: m[1], body: c.body, reject: true })],
    // db/018: clubs (lib/clubs.js); 404 on a server built without it
    // db/067: a regional admin changes the account's links to its regions' clubs only
    ['PUT', new RegExp(`^/api/admin/accounts/${ID}/clubs$`), adminOr(accountOfRegion),(m, c) => (clubs ? clubs.setAccountClubs({ actorId: c.user.id, userId: m[1], body: c.body, regions: c.regions }) : notFound())],
    ['GET', /^\/api\/admin\/clubs$/, adminOr(anyRegion), (m, c) => (clubs ? clubs.list({ regions: c.regions }) : notFound())],
    ['POST', /^\/api\/admin\/clubs$/, 'admin', (m, c) => (clubs ? clubs.create({ actorId: c.user.id, body: c.body }) : notFound())],
    // db/067: a regional admin changes a club's contact address only (its name and teams are Swiss Volley's)
    ['PATCH', new RegExp(`^/api/admin/clubs/${ID}$`), adminOr(clubOfRegion), (m, c) => {
      if (!clubs) return notFound()
      if (c.regions && !(isPlainObject(c.body) && Object.keys(c.body).every((k) => k === 'contact_email'))) return FORBIDDEN()
      return clubs.update({ actorId: c.user.id, id: m[1], body: c.body })
    }],
    ['DELETE', new RegExp(`^/api/admin/clubs/${ID}$`), 'admin', (m, c) => (clubs ? clubs.remove({ actorId: c.user.id, id: m[1] }) : notFound())],
    ['GET', /^\/api\/admin\/club-teams$/, 'admin', (m, c) => (clubs ? clubs.vmTeams({ q: q(c.query, 'q') ?? '' }) : notFound())],
    ['GET', /^\/api\/admin\/sv-clubs$/, adminOr(anyRegion), (m, c) => (clubs ? clubs.svClubs({ q: q(c.query, 'q') ?? '' }) : notFound())],
    ['PUT', /^\/api\/admin\/club-rule$/, 'admin', (m, c) => (clubs ? clubs.setRule({ actorId: c.user.id, body: c.body }) : notFound())],
    // db/067: a regional admin picks the managers of its regions' clubs
    ['PUT', new RegExp(`^/api/admin/clubs/${ID}/managers$`), adminOr(clubOfRegion), (m, c) => club((cl) => cl.setManagers({ actorId: c.user.id, id: m[1], body: c.body, regions: c.regions }))],
    ['GET', new RegExp(`^/api/admin/clubs/${ID}/manager-candidates$`), adminOr(clubOfRegion), (m) => club((cl) => cl.managerCandidates({ id: m[1] }))],
    ['POST', new RegExp(`^/api/admin/clubs/${ID}/manager-invites$`), adminOr(clubOfRegion), (m, c) => club((cl) => cl.inviteManager({ actorId: c.user.id, id: m[1], body: c.body, lang: c.lang, regions: c.regions }))],
    // db/025: an admin decides any part of a sign-up request
    ['POST', new RegExp(`^/api/admin/accounts/${ID}/requests$`), 'admin', (m, c) => req((r) => r.decide({ actorId: c.user.id, userId: m[1], body: c.body, scope: { admin: true } }))],
    // The app's switches (db/021): OpenVolley's admins and competition managers
    ['GET', /^\/api\/settings$/, 'manageTeams', () => (finalMail ? finalMail.getSettings() : notFound())],
    ['PUT', /^\/api\/settings$/, 'manageTeams', (m, c) => (finalMail ? finalMail.setSettings({ actorId: c.user.id, body: c.body }) : notFound())],
    // A region's "Sponsors on clothing" (db/069): admins every region, a regional admin its own
    ['GET', /^\/api\/admin\/region-settings$/, adminOr(anyRegion), async (m, c) => {
      if (!regionAdmins) return notFound()
      try {
        return ok({ yes: await regionAdmins.sponsorRegions(), editable: c.regions || null })
      } catch {
        return unavailable()
      }
    }],
    ['PUT', /^\/api\/admin\/region-settings$/, adminOr((m, c, regions) => regions.includes(regionCode(c.body?.region))),
      (m, c) => (regionAdmins ? regionAdmins.setSponsors({ actorId: c.user.id, body: c.body }) : notFound())],
    // The scorer app's Official game: today's home games of the account's clubs
    // (no referee's date of birth since db/048; their licence numbers, db/051,
    // for the accounts that fill the sheet's officials: admins, indoor scorers)
    // the manager site's Calendar tab: admins and indoor competition managers every region, a regional admin its own
    ['GET', /^\/api\/games\/calendar$/, async (m, c) => (c.access?.isAdmin || accessForSport(c.access, 'indoor').canManageTeams ? null : adminOr(anyRegion)(m, c)),
      // owner 2026-12-19: one region at a time, never all of them
      (m, c) => (regionParam(c) ? accounts.gameCalendar({ from: q(c.query, 'from'), to: q(c.query, 'to'), regions: listRegions(c), scope: c.regions ?? null }) : invalid('region: required'))],
    ['GET', /^\/api\/games\/today$/, 'any', (m, c) => club((cl) => cl.todayGames({
      userId: c.user.id, licences: c.access?.isAdmin === true || accessForSport(c.access, 'indoor').canScore === true
    }))],
    // db/020: a club manager's own club
    ['GET', new RegExp(`^/api/club/${ID}$`), clubManagerOf, (m) => club((cl) => cl.clubDetail({ id: m[1] }))],
    ['PATCH', new RegExp(`^/api/club/${ID}$`), clubManagerOf, (m, c) => club((cl) => cl.setContact({ actorId: c.user.id, id: m[1], body: c.body }))],
    ['GET', new RegExp(`^/api/club/${ID}/members$`), clubManagerOf, (m) => club((cl) => cl.members({ id: m[1] }))],
    ['DELETE', new RegExp(`^/api/club/${ID}/members/${ID}$`), clubManagerOf, (m, c) => club((cl) => cl.removeMember({ actorId: c.user.id, id: m[1], userId: m[2] }))],
    ['GET', new RegExp(`^/api/club/${ID}/invites$`), clubManagerOf, (m) => club(() => accounts.listInvites({ clubId: m[1] }))],
    ['POST', new RegExp(`^/api/club/${ID}/invites$`), clubManagerOf, clubInvite],
    ['POST', new RegExp(`^/api/club/${ID}/invites/${ID}/revoke$`), clubManagerOf, (m, c) => club(() => accounts.revokeInvite({ actorId: c.user.id, id: m[2], clubId: m[1] }))],
    // db/044: the club's API tokens (lib/clubApi.js); the secret is shown once, at creation
    ['GET', new RegExp(`^/api/club/${ID}/api-tokens$`), clubManagerOf, (m) => (clubApi ? clubApi.list({ clubId: m[1] }) : notFound())],
    ['POST', new RegExp(`^/api/club/${ID}/api-tokens$`), clubManagerOf, (m, c) => (clubApi ? clubApi.create({ actorId: c.user.id, clubId: m[1], body: c.body }) : notFound())],
    ['DELETE', new RegExp(`^/api/club/${ID}/api-tokens/${ID}$`), clubManagerOf, (m, c) => (clubApi ? clubApi.revoke({ actorId: c.user.id, clubId: m[1], id: m[2] }) : notFound())],
    // db/023: the club's teams, their team links and team managers
    ['GET', new RegExp(`^/api/club/${ID}/teams$`), clubManagerOf, (m) => team((tm) => tm.clubTeams({ clubId: m[1] }))],
    ['POST', new RegExp(`^/api/club/${ID}/teams/${ID}/invites$`), clubManagerOf, teamInvite],
    ['DELETE', new RegExp(`^/api/club/${ID}/teams/${ID}/managers/${ID}$`), clubManagerOf, (m, c) => team((tm) => tm.removeManager({ actorId: c.user.id, clubId: m[1], teamId: m[2], userId: m[3] }))],
    // db/025: the sign-up requests of the club (scorer, team manager, club manager)
    ['GET', new RegExp(`^/api/club/${ID}/requests$`), clubManagerOf, (m) => req((r) => r.listForClub({ clubId: m[1] }))],
    ['POST', new RegExp(`^/api/club/${ID}/requests/${ID}$`), clubManagerOf, (m, c) => req((r) => r.decide({ actorId: c.user.id, userId: m[2], body: c.body, scope: { clubId: m[1] } }))],
    // db/024: the club's licence lists from VolleyManager
    ...licenceListRoutes,
    ['GET', new RegExp(`^/api/club/${ID}/licences$`), clubManagerOf, (m) => lic((l) => l.clubList({ clubId: m[1] }))],
    // db/026: people typed in by hand, added to the club's lists (owner 2026-11-10)
    ['POST', new RegExp(`^/api/club/${ID}/licences/people$`), clubManagerOf, (m, c) => lic((l) => l.addPeople({ clubId: m[1], body: c.body, userId: c.user.id }))],
    // db/037: one of them deleted by its row id
    ['DELETE', new RegExp(`^/api/club/${ID}/licences/rows/${ID}$`), clubManagerOf, (m, c) => lic((l) => l.deleteRow({ clubId: m[1], rowId: m[2], userId: c.user.id }))],
    // db/023: a team manager's own team (lib/teams.js); the game number is ?game=
    ['GET', new RegExp(`^/api/team/${ID}$`), teamManagerOf, (m) => team((tm) => tm.teamDetail({ teamId: m[1] }))],
    ['GET', new RegExp(`^/api/team/${ID}/squad$`), teamManagerOf, (m) => team((tm) => tm.squad({ teamId: m[1] }))],
    ['PUT', new RegExp(`^/api/team/${ID}/squad$`), teamManagerOf, (m, c) => team((tm) => tm.putSquad({ actorId: c.user.id, teamId: m[1], body: c.body }))],
    ['GET', new RegExp(`^/api/team/${ID}/games$`), teamManagerOf, (m) => team((tm) => tm.games({ teamId: m[1] }))],
    ['GET', new RegExp(`^/api/team/${ID}/roster$`), teamManagerOf, (m, c) => team((tm) => tm.getRoster({ teamId: m[1], game: q(c.query, 'game') }))],
    ['PUT', new RegExp(`^/api/team/${ID}/roster$`), teamManagerOf, (m, c) => team((tm) => tm.putRoster({ actorId: c.user.id, teamId: m[1], game: q(c.query, 'game'), body: c.body }))],
    ['DELETE', new RegExp(`^/api/team/${ID}/roster$`), teamManagerOf, (m, c) => team((tm) => tm.deleteRoster({ actorId: c.user.id, teamId: m[1], game: q(c.query, 'game') }))],
    // db/024: the players of the team's gender and age class and the people of its saved team, for "Add from club"
    ['GET', new RegExp(`^/api/team/${ID}/club-players$`), teamManagerOf, (m) => lic((l) => l.teamClubPlayers({ teamId: m[1] }))],
    // an official: a few people of the club's lists by name (owner decision 2: never the whole lists)
    // (owner decision 7, PERM-19: a name's start or a licence, a budget of people a day, audited)
    ['GET', new RegExp(`^/api/team/${ID}/club-people$`), teamManagerOf, (m, c) => lic((l) => l.searchPeople({ teamId: m[1], q: q(c.query, 'q'), userId: c.user.id, unlimited: c.access?.isAdmin === true }))],
    // db/026: after a squad is saved, the people typed in by hand go to the team's club if the manager wants
    ['POST', new RegExp(`^/api/team/${ID}/club-people$`), teamManagerOf, (m, c) => lic((l) => l.addPeople({ teamId: m[1], body: c.body, userId: c.user.id }))],
    // db/058 (PERM-04, owner decision 2026-11-23 no. 2): another club's closed official match's
    // roster of this team, a suggestion: what it would change, then confirm or reject
    ['GET', new RegExp(`^/api/team/${ID}/roster-suggestions$`), teamManagerOf, (m) => sug((sb) => sb.listSuggestions({ teamId: m[1] }))],
    ['POST', new RegExp(`^/api/team/${ID}/roster-suggestions/${ID}$`), teamManagerOf, (m, c) => sug((sb) => sb.decideSuggestion({ actorId: c.user.id, teamId: m[1], id: m[2], body: c.body }))],
    // db/025: the team manager requests of the team
    ['GET', new RegExp(`^/api/team/${ID}/requests$`), teamManagerOf, (m) => req((r) => r.listForTeam({ teamId: m[1] }))],
    ['POST', new RegExp(`^/api/team/${ID}/requests/${ID}$`), teamManagerOf, (m, c) => req(async (r) => {
      const res = await r.decide({ actorId: c.user.id, userId: m[2], body: c.body, scope: { teamId: m[1], confirms: !!c.access?.isAdmin } })
      // a proposal: the club's managers confirm it (in the background, never fails the answer)
      if (res.status === 200 && res.body?.data?.proposed > 0 && typeof notices?.proposal === 'function') {
        notices.proposal({ userId: m[2], teamId: m[1], proposerId: c.user.id }).catch(() => {})
      }
      return res
    })],
    // db/023: the rosters a scoring tablet keeps (offline first)
    ['GET', /^\/api\/game-rosters$/, readIndoorTeams, (m, c) => team((tm) => tm.scorerRosters({ userId: c.user.id, games: q(c.query, 'games') }))],
    // accepted in Match Setup: the content is deleted at once
    ['POST', /^\/api\/game-rosters\/used$/, readIndoorTeams, (m, c) => team((tm) => tm.markUsed({ userId: c.user.id, body: c.body }))],
    // db/024: the licence lists of the caller's clubs, kept on the scoring tablet
    ['GET', /^\/api\/club-licences$/, readIndoorTeams, (m, c) => lic((l) => l.scorerClubPlayers({ userId: c.user.id }))],
    // ... apps before db/048 ask here for the dates of birth of the people they
    // add to a roster: none is kept, the answer is empty
    ['GET', /^\/api\/club-licences\/dob$/, readIndoorTeams, (m, c) => lic((l) => l.scorerDob({ userId: c.user.id, clubId: q(c.query, 'club')?.toLowerCase() }))],
    ['GET', /^\/api\/admin\/invites$/, 'admin', (m, c) => accounts.listInvites({ app: q(c.query, 'app') })],
    ['POST', /^\/api\/admin\/invites$/, 'admin', (m, c) => accounts.createInvite({ actorId: c.user.id, body: c.body, app: q(c.query, 'app') })],
    ['POST', new RegExp(`^/api/admin/invites/${ID}/revoke$`), 'admin', (m, c) => accounts.revokeInvite({ actorId: c.user.id, id: m[1] })],
    // db/067: a regional admin sees, releases and reopens the official matches of its regions' games
    ['GET', /^\/api\/admin\/official-games$/, adminOr(anyRegion), (m, c) => accounts.listOfficialGames({ from: q(c.query, 'from'), to: q(c.query, 'to'), q: q(c.query, 'q') ?? '', regions: listRegions(c) })],
    ['GET', /^\/api\/admin\/matches$/, adminOr(anyRegion), (m, c) => accounts.listMatches({ state: q(c.query, 'state') || 'closed', q: q(c.query, 'q') ?? '', limit: q(c.query, 'limit'), app: q(c.query, 'app'), regions: listRegions(c) })],
    ['POST', new RegExp(`^/api/admin/matches/${ID}/reopen$`), reopenAllowed,
      (m, c) => accounts.reopenMatch({ actorId: c.user.id, matchId: m[1], body: c.body, access: c.access, regionOk: !!c.regions })],
    // db/039: the record of each reopened close, before and after
    ['GET', new RegExp(`^/api/admin/matches/${ID}/closures$`), 'admin', (m, c) => accounts.listMatchClosures({ matchId: m[1] })],
    // the accounts that edit a match: its creator (or an admin) lists and removes them
    ['GET', new RegExp(`^/api/match-editors/${ID}$`), 'any', (m, c) => accounts.listMatchEditors({ actorId: c.user.id, matchId: m[1], isAdmin: !!c.access?.isAdmin })],
    ['DELETE', new RegExp(`^/api/match-editors/${ID}/${ID}$`), 'any', (m, c) => accounts.removeMatchEditor({ actorId: c.user.id, matchId: m[1], userId: m[2], isAdmin: !!c.access?.isAdmin })],
    ['POST', new RegExp(`^/api/admin/matches/${ID}/editors$`), 'admin', (m, c) => accounts.addMatchEditor({ actorId: c.user.id, matchId: m[1], body: c.body })],
    ['POST', new RegExp(`^/api/admin/matches/${ID}/release-game$`), adminOr(matchOfRegion), (m, c) => accounts.releaseGame({ actorId: c.user.id, matchId: m[1], body: c.body })],
    // the game PIN the scorer app's restore asks for (read audited; a hashed one cannot be read: a new one)
    ['GET', new RegExp(`^/api/admin/matches/${ID}/pin$`), 'admin', (m, c) => accounts.readGamePin({ actorId: c.user.id, matchId: m[1] })],
    ['POST', new RegExp(`^/api/admin/matches/${ID}/pin$`), 'admin', (m, c) => accounts.resetGamePin({ actorId: c.user.id, matchId: m[1] })],
    // The final scoresheet mail of one close now (lib/finalMail.js; owner 2026-11-15: the matches closed before the switch)
    ['GET', new RegExp(`^/api/admin/matches/${ID}/final-mail$`), 'admin', (m) => (finalMail ? finalMail.status({ matchId: m[1] }) : notFound())],
    ['POST', new RegExp(`^/api/admin/matches/${ID}/final-mail$`), 'admin', (m, c) => (finalMail ? finalMail.sendNow({ actorId: c.user.id, matchId: m[1] }) : notFound())],
    // The activity log (db/016, lib/activityLog.js); the export is streamed by server.js
    ['GET', /^\/api\/admin\/activity$/, 'admin', (m, c) => (activity ? activity.adminList({ actorId: c.user.id, query: c.query }) : notFound())],
    ['DELETE', /^\/api\/admin\/activity$/, 'admin', (m, c) => (activity ? activity.adminDelete({ actorId: c.user.id, query: c.query }) : notFound())],
    // Undone / edited events of a match (db/015, lib/eventRevisions.js)
    ['GET', new RegExp(`^/api/admin/matches/${ID}/revisions$`), 'admin', (m) => (revisions ? revisions.listForMatch({ matchId: m[1] }) : notFound())],
    ['GET', /^\/api\/admin\/audit$/, 'admin', (m, c) => accounts.listAudit({ limit: q(c.query, 'limit'), before: q(c.query, 'before'), action: q(c.query, 'action'), app: q(c.query, 'app') })],

    // the saved team editor's VolleyManager team names (svrz_games), each with its club
    ['GET', /^\/api\/saved-teams\/vm-teams$/, manageIndoorTeams, (m, c) => club((cl) => cl.vmTeams({ q: q(c.query, 'q') ?? '' }))],
    // owner decision 1: without the indoor write right (a scorer), the indoor teams of the account's own matches this season;
    // owner decision 5: without the beach write right (a beach scorer), the pairs of its own tournaments
    ['GET', /^\/api\/saved-teams$/, readTeams, (m, c) => savedTeams.getBundle({
      sport: q(c.query, 'sport'),
      sports: sportsWith(c.access, 'canReadTeams'),
      scope: { userId: c.user.id, sports: SPORTS.filter((s) => !accessForSport(c.access, s).canManageTeams) }
    })],
    ['POST', /^\/api\/saved-teams\/competitions$/, manageTeamsOf(newCompetitionSport), (m, c) => savedTeams.createCompetition({ actorId: c.user.id, body: c.body })],
    ['PATCH', new RegExp(`^/api/saved-teams/competitions/${ID}$`), manageTeamsOf((m) => competitionSport(m[1])), (m, c) => savedTeams.updateCompetition({ id: m[1], body: c.body })],
    ['DELETE', new RegExp(`^/api/saved-teams/competitions/${ID}$`), manageTeamsOf((m) => competitionSport(m[1])), (m, c) => savedTeams.deleteCompetition({ id: m[1], actorId: c.user.id, confirm: q(c.query, 'confirm') ?? null })],
    ['POST', /^\/api\/saved-teams\/teams$/, manageTeamsOf(newTeamSport), (m, c) => savedTeams.createTeam({ actorId: c.user.id, body: c.body })],
    ['PATCH', new RegExp(`^/api/saved-teams/teams/${ID}$`), manageTeamsOf((m) => teamSport(m[1])), (m, c) => savedTeams.updateTeam({ id: m[1], body: c.body })],
    ['DELETE', new RegExp(`^/api/saved-teams/teams/${ID}$`), manageTeamsOf((m) => teamSport(m[1])), (m, c) => savedTeams.deleteTeam({ id: m[1], actorId: c.user.id, confirm: q(c.query, 'confirm') ?? null })],
    ['PUT', new RegExp(`^/api/saved-teams/teams/${ID}/roster$`), manageTeamsOf((m) => teamSport(m[1])), (m, c) => savedTeams.putRoster({ id: m[1], body: c.body, actorId: c.user.id })],

    // The manager's Scoresheets tab (lib/scoresheets.js). A file answers
    // { status, file } (server.js sends it as is), every other answer JSON.
    ['GET', /^\/api\/scoresheets$/, manageSheetsOfApp, (m, c) => sheets((s) => s.list({ app: q(c.query, 'app'), state: q(c.query, 'state') || 'all', q: q(c.query, 'q') ?? '', limit: q(c.query, 'limit'), region: regionParam(c) }))],
    ['GET', new RegExp(`^/api/scoresheets/${ID}/pdf$`), manageTeamsOf((m) => (scoresheets ? scoresheets.sportOf(m[1]) : { sport: null })), (m, c) => sheets((s) => s.readPdf({ actorId: c.user.id, matchId: m[1], download: q(c.query, 'download') === '1' }))],
    ['POST', new RegExp(`^/api/scoresheets/${ID}/view$`), manageTeamsOf((m) => (scoresheets ? scoresheets.sportOf(m[1]) : { sport: null })), (m, c) => sheets((s) => s.createViewLink({ actorId: c.user.id, matchId: m[1] }))],
    // "Rebuild PDF" (owner 2026-11-16): admins only, also of a closed match
    ['GET', new RegExp(`^/api/scoresheets/${ID}/match$`), 'admin', (m, c) => sheets((s) => s.matchForRebuild({ actorId: c.user.id, matchId: m[1] }))],
    ['POST', new RegExp(`^/api/scoresheets/${ID}/rebuild-vector$`), 'admin', (m, c) => sheets((s) => s.rebuildVector({ actorId: c.user.id, matchId: m[1], reason: isPlainObject(c.body) ? c.body.reason : undefined }))],
    ['POST', new RegExp(`^/api/scoresheets/${ID}/rebuild$`), 'admin', (m, c) => sheets((s) => s.rebuildPdf({ actorId: c.user.id, matchId: m[1], reason: isPlainObject(c.body) ? c.body.reason : undefined, fileBase64: isPlainObject(c.body) ? c.body.fileBase64 : undefined }))]
  ]

  // The Data tab (lib/dataAdmin.js): super admins only. A generic editor can
  // change any role (profiles.roles), so an admin who is not a super admin
  // could make itself one. Table names are not ids: matched here, not in routes.
  async function dataRoute ({ method, pathname, query, body, user, access }) {
    if (!access?.isSuperAdmin) return FORBIDDEN()
    if (!dataAdmin) return notFound()
    const m = DATA_PATH_RE.exec(pathname)
    if (!m) return notFound()
    const [, table, tail = ''] = m
    const actorId = user.id
    if (!table) return method === 'GET' ? dataAdmin.listTables() : METHOD_NOT_ALLOWED()
    if (tail === '') return method === 'GET' ? dataAdmin.listRows({ table, query }) : METHOD_NOT_ALLOWED()
    if (tail === '/rows') return method === 'POST' ? dataAdmin.insertRow({ actorId, table, body }) : METHOD_NOT_ALLOWED()
    if (tail === '/row') {
      if (method === 'GET') return dataAdmin.getRow({ table, key: q(query, 'key') })
      if (method === 'PATCH') return dataAdmin.updateRow({ actorId, table, body })
      return METHOD_NOT_ALLOWED()
    }
    if (tail === '/row/delete') return method === 'POST' ? dataAdmin.deleteRow({ actorId, table, body }) : METHOD_NOT_ALLOWED()
    return notFound()
  }

  // The SQL tab (lib/sqlWorkspace.js): super admins only, as the Data tab
  async function sqlRoute ({ method, pathname, query, body, user, access }) {
    if (!access?.isSuperAdmin) return FORBIDDEN()
    if (!sqlWorkspace) return notFound()
    if (pathname === '/api/admin/sql/schema') {
      return method === 'GET' ? sqlWorkspace.schema({ force: q(query, 'refresh') === '1' }) : METHOD_NOT_ALLOWED()
    }
    if (pathname === '/api/admin/sql') return method === 'POST' ? sqlWorkspace.run({ actorId: user.id, body }) : METHOD_NOT_ALLOWED()
    return notFound()
  }

  // The Errors tab (lib/errorTracker.js): super admins only, as the Data tab
  // (an event names the member: name, address, roles, clubs)
  async function errorsRoute ({ method, pathname, query, body, user, access }) {
    if (!access?.isSuperAdmin) return FORBIDDEN()
    if (!errors) return notFound()
    const m = ERRORS_PATH_RE.exec(pathname)
    if (!m) return notFound()
    const [, head = null, tail = null] = m
    const actorId = user.id
    if (head === null) return method === 'GET' ? errors.listGroups({ query }) : METHOD_NOT_ALLOWED()
    if (head === 'events') {
      if (tail) return notFound()
      if (method === 'GET') return errors.listEvents({ actorId, query })
      if (method === 'DELETE') return errors.deleteEvents({ actorId, query })
      return METHOD_NOT_ALLOWED()
    }
    const id = head.toLowerCase()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return notFound()
    if (tail) return method === 'GET' ? errors.listEvents({ actorId, groupId: id, query }) : METHOD_NOT_ALLOWED()
    if (method === 'GET') return errors.getGroup({ id })
    if (method === 'PATCH') return errors.updateGroup({ actorId, id, body })
    return METHOD_NOT_ALLOWED()
  }

  // "Send to support" logs: super admins only, as the Errors tab they sit in
  async function supportLogsRoute ({ method, pathname, query, user, access }) {
    if (!access?.isSuperAdmin) return FORBIDDEN()
    if (!supportLogs) return notFound()
    const m = SUPPORT_LOGS_PATH_RE.exec(pathname)
    if (!m) return notFound()
    const [, rawId = null, download = null] = m
    const actorId = user.id
    if (rawId === null) return method === 'GET' ? supportLogs.list({ actorId, query }) : METHOD_NOT_ALLOWED()
    const id = rawId.toLowerCase()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return notFound()
    if (download) return method === 'GET' ? supportLogs.download({ actorId, id }) : METHOD_NOT_ALLOWED()
    return method === 'DELETE' ? supportLogs.remove({ actorId, id }) : METHOD_NOT_ALLOWED()
  }

  /** The role check of a route: null when allowed, else the 403 answer. */
  function refuse (need, access) {
    switch (need) {
      case 'any': return null
      case 'score': return access?.canScore ? null : SCORER_REQUIRED()
      case 'admin': return access?.isAdmin ? null : FORBIDDEN()
      case 'readTeams': return access?.canReadTeams ? null : FORBIDDEN()
      case 'manageTeams': return access?.canManageTeams ? null : FORBIDDEN()
      default: return FORBIDDEN()
    }
  }

  /** The role a whole family needs before anything about the path is revealed (saved teams: in some sport). */
  function familyRefusal (family, method, access, pathname) {
    if (family === 'admin') {
      if (method === 'POST' && REOPEN_RE.test(pathname) && beachManager(access)) return null
      // db/067: a regional admin's routes (each checks its regions, adminOr)
      if (access?.isRegionAdmin && !access?.isAdmin && REGION_ADMIN_PATHS.some((re) => re.test(pathname))) return null
      return refuse('admin', access)
    }
    if (family === 'savedTeams') return sportsWith(access, method === 'GET' ? 'canReadTeams' : 'canManageTeams').length ? null : FORBIDDEN()
    // tournaments (lib/beachTournaments.js): some beach right first
    if (family === 'beach') return accessForSport(access, 'beach').canReadTeams ? null : FORBIDDEN()
    // scoresheets: a competition manager of some sport first
    if (family === 'scoresheets') return sportsWith(access, 'canManageTeams').length ? null : FORBIDDEN()
    return null
  }

  async function route ({ method, pathname, query, body, user, access, ip, lang }) {
    const family = manageFamilyOf(pathname)
    if (!family) return notFound()
    if (family === 'approvals') return APPROVAL_REMOVED()
    const early = familyRefusal(family, method, access, pathname)
    if (early) return early
    if (family === 'beach') return beach ? beach.route({ method, pathname, query, body, user, access }) : notFound()
    if (DATA_RE.test(pathname)) return dataRoute({ method, pathname, query, body, user, access })
    if (SQL_RE.test(pathname)) return sqlRoute({ method, pathname, query, body, user, access })
    if (ERRORS_RE.test(pathname)) return errorsRoute({ method, pathname, query, body, user, access })
    if (SUPPORT_LOGS_RE.test(pathname)) return supportLogsRoute({ method, pathname, query, user, access })
    let pathKnown = false
    for (const [m, re, need, handler] of routes) {
      const match = re.exec(pathname)
      if (!match) continue
      pathKnown = true
      if (m !== method) continue
      if (typeof need !== 'function') {
        const refusal = refuse(need, access)
        if (refusal) return refusal
      }
      // path ids are compared lower-case (uuid columns answer lower-case)
      const ids = match.map((v, i) => (i > 0 && typeof v === 'string' ? v.toLowerCase() : v))
      if (ids.slice(1).some((v) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v))) return notFound()
      const ctx = { user, access, body, query, ip, lang }
      if (typeof need === 'function') {
        const refusal = await need(ids, ctx)
        if (refusal) return refusal
      }
      return handler(ids, ctx)
    }
    return pathKnown ? METHOD_NOT_ALLOWED() : notFound()
  }

  return { route }
}
