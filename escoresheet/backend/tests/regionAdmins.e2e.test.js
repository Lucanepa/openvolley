/**
 * Regional competition admins (db/067, lib/regionAdmins.js), end to end
 * (owner 2026-12-08: "regional competition admin that can do admin but for
 * the region only"): appointed by an admin; for the clubs and games of its
 * regions a club manager of every club, the clubs' managers and contact, the
 * accounts' club links, the official matches (release, reopen) and the scorer
 * role; nothing of another region, no other admin route.
 *
 * Needs PG_TEST_URL (see tests/helpers/pgTestDb.js) or OV_E2E_DOCKER=1.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { SKIP, bootServer, api, provisionDatabase, sleep } from './helpers/e2eServer.js'
import { grantRoles } from './helpers/pgTestDb.js'
import { regionCode, regionList } from '../lib/regionAdmins.js'

describe('regional admins (unit)', () => {
  it('a region list: unique upper-case codes, sorted; anything else refused', () => {
    assert.deepEqual(regionList(['svrbeso', 'SVRZ', 'SVRZ']), ['SVRBESO', 'SVRZ'])
    assert.deepEqual(regionList([]), [])
    assert.equal(regionList(['SVR Z']), undefined)
    assert.equal(regionList('SVRZ'), undefined)
    assert.equal(regionList([7]), undefined)
  })

  it('a region code: upper-case, trimmed; anything else undefined', () => {
    assert.equal(regionCode(' svrz '), 'SVRZ')
    assert.equal(regionCode('SVR Z'), undefined)
    assert.equal(regionCode(['SVRZ']), undefined)
    assert.equal(regionCode(undefined), undefined)
  })
})

describe('regional admins end to end', { skip: SKIP }, () => {
  let db, srv, sql
  let ipSeq = 1
  const users = {}
  const clubs = {}
  const matches = {}

  async function account (name, roles) {
    const email = `${name}-${randomBytes(3).toString('hex')}@example.ch`
    const password = 'correct-horse-battery'
    const ip = `198.51.100.${ipSeq++}`
    const up = await api(srv.base, '/api/auth/sign-up', { headers: { 'cf-connecting-ip': ip }, body: { email, password, metadata: { first_name: name, last_name: 'Test' } } })
    assert.equal(up.status, 200, up.text)
    let inn
    for (let attempt = 0; attempt < 10; attempt++) {
      inn = await api(srv.base, '/api/auth/sign-in', { headers: { 'cf-connecting-ip': ip }, body: { email, password } })
      if (!(inn.status === 503 && inn.json?.error?.code === 'auth_busy')) break
      await sleep(1100)
    }
    assert.equal(inn.status, 200, inn.text)
    const u = { id: inn.json.data.user.id, token: inn.json.data.session.access_token, email }
    if (roles) await grantRoles(sql, u.id, roles)
    users[name] = u
    return u
  }
  const call = (user, method, path, body) => api(srv.base, path, { method, token: user?.token, body, proto: method === 'GET' ? null : '2' })
  const expectCode = (r, status, code) => {
    assert.equal(r.status, status, r.text)
    if (code) assert.equal(r.json?.error?.code, code, r.text)
  }
  const replica = async (fn) => {
    await sql.query('SET session_replication_role = replica')
    try { return await fn() } finally { await sql.query('SET session_replication_role = origin') }
  }
  const closedMatch = (gameN) => replica(async () => {
    const { rows: [m] } = await sql.query(
      `INSERT INTO public.matches (external_id, status, game_n, scheduled_at, home_team, away_team, officials, closed_at, sport_type)
       VALUES ($1, 'final', $2, now() - interval '2 hours', '{"name":"Home"}', '{"name":"Away"}', '[]', now() - interval '1 hour', 'indoor') RETURNING id`,
      [`match_${randomBytes(6).toString('hex')}`, gameN])
    return m.id
  })

  before(async () => {
    db = await provisionDatabase()
    sql = new pg.Client({ connectionString: db.url })
    await sql.connect()
    srv = await bootServer({ DATABASE_URL: db.url, TRUST_PROXY: 'cloudflare', TRUST_PROXY_FROM: '127.0.0.1/32,::1/128' })
    for (const [key, name, number, region] of [['solothurn', 'Volley Solothurn', '907926', 'SVRBESO'], ['lyss', 'VBC Lyss', '907400', 'SVRBESO'], ['zurich', 'KSC Muster', '912999', 'SVRZ']]) {
      const { rows: [c] } = await sql.query('INSERT INTO public.clubs (name, sv_club_number, region) VALUES ($1, $2, $3) RETURNING id', [name, number, region])
      clubs[key] = c.id
    }
    await sql.query(`INSERT INTO public.svrz_games (game_number, team_home, team_away, league, datetime, region) VALUES
      ('970001', 'Volley Solothurn', 'VBC Lyss', '3L', '2026-12-05T14:00:00', 'SVRBESO'),
      ('970002', 'KSC Muster D1', 'Other D1', '2L', '2026-12-05T16:00:00', 'SVRZ')`)
    await account('admin', ['admin'])
    await account('ra')
    await account('member', ['referee'])
    await account('zh', ['referee'])
    await account('asker')
    await sql.query('INSERT INTO public.account_clubs (user_id, club_id) VALUES ($1, $2), ($1, $3), ($4, $3)', [users.member.id, clubs.solothurn, clubs.zurich, users.zh.id])
    await sql.query("INSERT INTO public.account_requests (user_id, kind, club_id) VALUES ($1, 'scorer', $2)", [users.asker.id, clubs.lyss])
    matches.be = await closedMatch(970001)
    matches.zh = await closedMatch(970002)
  })

  after(async () => {
    await sql?.end().catch(() => {})
    await srv?.stop()
    await db?.drop()
  })

  it('an admin appoints a regional admin on the account; nobody else can', async () => {
    const path = `/api/admin/accounts/${users.ra.id}/regions`
    expectCode(await call(users.ra, 'PUT', path, { regions: ['SVRBESO'] }), 403)
    expectCode(await call(users.admin, 'PUT', path, { regions: 'SVRBESO' }), 400, 'OV_INVALID_REQUEST')
    const set = await call(users.admin, 'PUT', path, { regions: ['svrbeso'] })
    assert.equal(set.status, 200, set.text + srv.output.join('').slice(-1500))
    assert.deepEqual(set.json.data.regions, ['SVRBESO'])
    const { rows: [p] } = await sql.query('SELECT roles FROM public.profiles WHERE user_id = $1', [users.ra.id])
    assert.ok(p.roles.includes('region_admin'))
    const { rows: logged } = await sql.query("SELECT details FROM public.audit_log WHERE action = 'account.regions'")
    assert.deepEqual(logged.map((r) => [r.details.before, r.details.after]), [[[], ['SVRBESO']]])
    const me = await call(users.ra, 'GET', '/api/me')
    assert.equal(me.status, 200, me.text)
    assert.deepEqual(me.json.data.adminRegions, ['SVRBESO'])
    assert.equal(me.json.data.isPending, false, 'not pending')
    assert.deepEqual(me.json.data.managedClubs.map((c) => c.name).sort(), ['VBC Lyss', 'Volley Solothurn'], 'manager of every club of its region')
  })

  it('is a club manager of every club of its region, of no other', async () => {
    const members = await call(users.ra, 'GET', `/api/club/${clubs.solothurn}/members`)
    assert.equal(members.status, 200, members.text)
    assert.deepEqual(members.json.data.members.map((m) => m.id), [users.member.id])
    expectCode(await call(users.ra, 'GET', `/api/club/${clubs.zurich}/members`), 403)
  })

  it('the Clubs tab: its region\'s clubs; the contact address and the managers of those; nothing else', async () => {
    const list = await call(users.ra, 'GET', '/api/admin/clubs')
    assert.equal(list.status, 200, list.text)
    assert.deepEqual(list.json.data.clubs.map((c) => c.name), ['VBC Lyss', 'Volley Solothurn'])
    const contact = await call(users.ra, 'PATCH', `/api/admin/clubs/${clubs.solothurn}`, { contact_email: 'club@example.ch' })
    assert.equal(contact.status, 200, contact.text)
    expectCode(await call(users.ra, 'PATCH', `/api/admin/clubs/${clubs.solothurn}`, { name: 'Renamed' }), 403, 'OV_FORBIDDEN')
    expectCode(await call(users.ra, 'PATCH', `/api/admin/clubs/${clubs.zurich}`, { contact_email: 'x@example.ch' }), 403, 'OV_NOT_YOUR_REGION')
    const picked = await call(users.ra, 'PUT', `/api/admin/clubs/${clubs.solothurn}/managers`, { user_ids: [users.member.id] })
    assert.equal(picked.status, 200, picked.text)
    expectCode(await call(users.ra, 'PUT', `/api/admin/clubs/${clubs.zurich}/managers`, { user_ids: [users.member.id] }), 403, 'OV_NOT_YOUR_REGION')
    expectCode(await call(users.ra, 'GET', `/api/admin/clubs/${clubs.zurich}/manager-candidates`), 403, 'OV_NOT_YOUR_REGION')
    expectCode(await call(users.ra, 'POST', '/api/admin/clubs', { name: 'New club' }), 403, 'OV_FORBIDDEN')
    expectCode(await call(users.ra, 'DELETE', `/api/admin/clubs/${clubs.solothurn}`), 403, 'OV_FORBIDDEN')
    expectCode(await call(users.ra, 'PUT', '/api/admin/club-rule', { enabled: false }), 403, 'OV_FORBIDDEN')
  })

  it('the Accounts tab: the accounts of its region\'s clubs; their links to those clubs and the scorer role only', async () => {
    const list = await call(users.ra, 'GET', '/api/admin/accounts?filter=all')
    assert.equal(list.status, 200, list.text)
    assert.deepEqual(list.json.data.accounts.map((a) => a.id).sort(), [users.asker.id, users.member.id].sort(), 'members and askers of its region, not the Zürich-only account')
    // the account's Zürich club stays, whatever the list says
    const links = await call(users.ra, 'PUT', `/api/admin/accounts/${users.member.id}/clubs`, { club_ids: [clubs.lyss], manager_club_ids: [clubs.lyss] })
    assert.equal(links.status, 200, links.text)
    assert.deepEqual(links.json.data.clubs.map((c) => c.name).sort(), ['KSC Muster', 'VBC Lyss'])
    assert.deepEqual(links.json.data.managed_clubs.map((c) => c.name), ['VBC Lyss'])
    const scorer = await call(users.ra, 'POST', `/api/admin/accounts/${users.member.id}/roles`, { add: ['scorer'] })
    assert.equal(scorer.status, 200, scorer.text)
    expectCode(await call(users.ra, 'POST', `/api/admin/accounts/${users.member.id}/roles`, { add: ['competition_manager'] }), 403, 'OV_FORBIDDEN')
    expectCode(await call(users.ra, 'POST', `/api/admin/accounts/${users.member.id}/roles`, { remove: ['referee'] }), 403, 'OV_FORBIDDEN')
    expectCode(await call(users.ra, 'POST', `/api/admin/accounts/${users.zh.id}/roles`, { add: ['scorer'] }), 403, 'OV_NOT_YOUR_REGION')
    expectCode(await call(users.ra, 'PATCH', `/api/admin/accounts/${users.member.id}`, { first_name: 'X' }), 403, 'OV_FORBIDDEN')
    expectCode(await call(users.ra, 'POST', `/api/admin/accounts/${users.member.id}/deactivate`), 403, 'OV_FORBIDDEN')
    expectCode(await call(users.ra, 'PUT', `/api/admin/accounts/${users.member.id}/regions`, { regions: ['SVRBESO'] }), 403, 'OV_FORBIDDEN')
  })

  it('the official matches of its region\'s games: listed, released, reopened; another region\'s not', async () => {
    const list = await call(users.ra, 'GET', '/api/admin/matches?state=all')
    assert.equal(list.status, 200, list.text)
    assert.deepEqual(list.json.data.matches.map((m) => m.id), [matches.be])
    const games = await call(users.ra, 'GET', '/api/admin/official-games?from=2026-12-01&to=2026-12-10')
    assert.equal(games.status, 200, games.text)
    assert.deepEqual(games.json.data.games.map((g) => g.game_number), ['970001'])
    const reopened = await call(users.ra, 'POST', `/api/admin/matches/${matches.be}/reopen`, { reason: 'wrong result' })
    assert.equal(reopened.status, 200, reopened.text)
    expectCode(await call(users.ra, 'POST', `/api/admin/matches/${matches.zh}/reopen`, { reason: 'wrong result' }), 403)
    const released = await call(users.ra, 'POST', `/api/admin/matches/${matches.be}/release-game`, { reason: 'played again' })
    assert.equal(released.status, 200, released.text)
    expectCode(await call(users.ra, 'POST', `/api/admin/matches/${matches.zh}/release-game`, { reason: 'played again' }), 403, 'OV_NOT_YOUR_REGION')
    // its game PIN (owner 30.12.2026), read only
    assert.equal((await call(users.ra, 'GET', `/api/admin/matches/${matches.be}/pin`)).status, 200)
    expectCode(await call(users.ra, 'GET', `/api/admin/matches/${matches.zh}/pin`), 403, 'OV_NOT_YOUR_REGION')
    expectCode(await call(users.ra, 'POST', `/api/admin/matches/${matches.be}/pin`), 403, 'OV_FORBIDDEN')
  })

  // owner 2026-12-08: every list's region drop-down (?region=)
  it('the lists take ?region=: an admin any region, a regional admin within its own', async () => {
    const ids = (r, key, field) => r.json.data[key].map((x) => x[field]).sort()
    const games = await call(users.admin, 'GET', '/api/admin/official-games?from=2026-12-01&to=2026-12-10&region=SVRZ')
    assert.deepEqual(ids(games, 'games', 'game_number'), ['970002'])
    // owner 2026-12-08 ("are they 1000 or no more than 1000?"): the list says how many the window holds
    assert.equal(games.json.data.total, 1)
    const matchesBe = await call(users.admin, 'GET', '/api/admin/matches?state=all&region=SVRBESO')
    assert.deepEqual(ids(matchesBe, 'matches', 'id'), [matches.be])
    const accountsZh = await call(users.admin, 'GET', '/api/admin/accounts?filter=all&region=SVRZ')
    assert.deepEqual(ids(accountsZh, 'accounts', 'id'), [users.member.id, users.zh.id].sort())
    assert.equal(accountsZh.json.data.can_delete, true, 'an admin\'s list stays an admin\'s')
    // a regional admin asking for another region gets nothing of it
    expectCode(await call(users.admin, 'PUT', `/api/admin/accounts/${users.ra.id}/regions`, { regions: ['SVRBESO'] }), 200)
    const other = await call(users.ra, 'GET', '/api/admin/official-games?from=2026-12-01&to=2026-12-10&region=SVRZ')
    assert.deepEqual(other.json.data.games, [])
    const own = await call(users.ra, 'GET', '/api/admin/accounts?filter=all&region=SVRBESO')
    assert.ok(own.json.data.accounts.every((a) => a.id !== users.zh.id))
  })

  // owner 2026-12-19: the manager site's games calendar
  it('GET /api/games/calendar: one region at a time: competition managers any, a regional admin its own, a scorer none', async () => {
    const nums = (r) => r.json.data.games.map((g) => g.game_number).sort()
    const cm = await account('cm', ['competition_manager'])
    expectCode(await call(cm, 'GET', '/api/games/calendar?from=2026-12-01&to=2026-12-10'), 400)
    const be = await call(cm, 'GET', '/api/games/calendar?from=2026-12-01&to=2026-12-10&region=SVRBESO')
    assert.equal(be.status, 200, be.text)
    assert.deepEqual(nums(be), ['970001'])
    assert.equal(be.json.data.regions, null)
    assert.equal('claim' in be.json.data.games[0], false, 'schedule columns only')
    assert.ok('hall_address' in be.json.data.games[0] && 'linesman_1' in be.json.data.games[0], 'the details window\'s columns')
    const zh = await call(cm, 'GET', '/api/games/calendar?from=2026-12-01&to=2026-12-10&region=SVRZ')
    assert.deepEqual(nums(zh), ['970002'])
    // a regional admin: its own region; another one answers nothing, with its regions for the picker
    const ra = await call(users.ra, 'GET', '/api/games/calendar?from=2026-12-01&to=2026-12-10&region=SVRBESO')
    assert.equal(ra.status, 200, ra.text)
    assert.deepEqual(nums(ra), ['970001'])
    assert.deepEqual(ra.json.data.regions, ['SVRBESO'])
    const raOther = await call(users.ra, 'GET', '/api/games/calendar?from=2026-12-01&to=2026-12-10&region=SVRZ')
    assert.deepEqual(raOther.json.data.games, [])
    assert.deepEqual(raOther.json.data.regions, ['SVRBESO'])
    expectCode(await call(users.member, 'GET', '/api/games/calendar?from=2026-12-01&to=2026-12-10&region=SVRZ'), 403)
    expectCode(await call(cm, 'GET', '/api/games/calendar?from=2026-12-01&to=2027-03-01&region=SVRZ'), 400)
  })
  // the Calendar tab shows no Swiss Volley national league (1L, NLA, NLB), only the region's own competitions
  it('GET /api/games/calendar: no national league (1L, NLA, NLB); a junior 1. Liga of the region stays', async () => {
    await sql.query(`INSERT INTO public.svrz_games (game_number, team_home, team_away, league, datetime, region, championship_type) VALUES
      ('970010', 'A', 'B', '1L D', '2026-12-20T10:00:00', 'SVRZ', 'national'),
      ('970011', 'C', 'D', 'NLA Men', '2026-12-20T12:00:00', 'SVRZ', 'regional'),
      ('970012', 'E', 'F', 'U23 1. Liga', '2026-12-20T14:00:00', 'SVRZ', 'regional')`)
    const r = await call(users.admin, 'GET', '/api/games/calendar?from=2026-12-20&to=2026-12-20&region=SVRZ')
    assert.equal(r.status, 200, r.text)
    assert.deepEqual(r.json.data.games.map((g) => g.game_number), ['970012'])
    await sql.query("DELETE FROM public.svrz_games WHERE game_number IN ('970010', '970011', '970012')")
  })

  // the escape of audit S1-2: a regional admin links an outsider to its club, then uses the link
  it('a regional admin: no outsider, no admin and no super admin changed; its region\'s join request is handled', async () => {
    expectCode(await call(users.ra, 'PUT', `/api/admin/accounts/${users.zh.id}/clubs`, { club_ids: [clubs.solothurn] }), 403, 'OV_NOT_YOUR_REGION')
    expectCode(await call(users.ra, 'POST', `/api/admin/accounts/${users.zh.id}/roles`, { add: ['scorer'] }), 403, 'OV_NOT_YOUR_REGION')
    const asked = await call(users.ra, 'PUT', `/api/admin/accounts/${users.asker.id}/clubs`, { club_ids: [clubs.lyss] })
    assert.equal(asked.status, 200, asked.text)
    assert.deepEqual(asked.json.data.clubs.map((c) => c.name), ['VBC Lyss'])
    const sup = await account('super', ['super_admin'])
    await sql.query('INSERT INTO public.account_clubs (user_id, club_id) VALUES ($1, $3), ($2, $3), ($4, $3) ON CONFLICT DO NOTHING', [users.admin.id, sup.id, clubs.solothurn, users.member.id])
    expectCode(await call(users.ra, 'PUT', `/api/admin/accounts/${users.admin.id}/clubs`, { club_ids: [] }), 403, 'OV_NOT_YOUR_REGION')
    expectCode(await call(users.ra, 'PUT', `/api/admin/accounts/${sup.id}/clubs`, { club_ids: [] }), 403, 'OV_NOT_YOUR_REGION')
    expectCode(await call(users.ra, 'POST', `/api/admin/accounts/${users.admin.id}/roles`, { remove: ['scorer'] }), 403, 'OV_NOT_YOUR_REGION')
    const adminPicked = await call(users.admin, 'PUT', `/api/admin/clubs/${clubs.solothurn}/managers`, { user_ids: [users.admin.id] })
    assert.equal(adminPicked.status, 200, adminPicked.text)
    // taking the admin off, or adding one to, the club's managers: an admin's only
    expectCode(await call(users.ra, 'PUT', `/api/admin/clubs/${clubs.solothurn}/managers`, { user_ids: [users.member.id] }), 403, 'OV_FORBIDDEN')
    const ownPick = await call(users.ra, 'PUT', `/api/admin/clubs/${clubs.solothurn}/managers`, { user_ids: [users.admin.id, users.member.id] })
    assert.equal(ownPick.status, 200, ownPick.text)
    expectCode(await call(users.ra, 'PUT', `/api/admin/clubs/${clubs.solothurn}/managers`, { user_ids: [users.member.id] }), 403, 'OV_FORBIDDEN')
    // the admins keep their rights
    const back = await call(users.admin, 'PUT', `/api/admin/accounts/${users.admin.id}/clubs`, { club_ids: [clubs.solothurn], manager_club_ids: [clubs.solothurn] })
    assert.equal(back.status, 200, back.text)
    const removed = await call(users.admin, 'POST', `/api/admin/accounts/${users.zh.id}/roles`, { add: ['scorer'] })
    assert.equal(removed.status, 200, removed.text)
  })

  it('official games: at most 5000 in one answer, with the total the window holds', async () => {
    await sql.query(`INSERT INTO public.svrz_games (game_number, team_home, team_away, league, datetime, region)
      SELECT (980000 + i)::text, 'Home', 'Away', '4L', '2027-01-10T10:00:00', 'SVRV' FROM generate_series(1, 5001) i`)
    const r = await call(users.admin, 'GET', '/api/admin/official-games?from=2027-01-10&to=2027-01-10&region=SVRV')
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.data.games.length, 5000)
    assert.equal(r.json.data.total, 5001)
    await sql.query("DELETE FROM public.svrz_games WHERE game_number::int BETWEEN 980001 AND 985001")
  })

  // db/069 (owner 2026-12-19: "Zurich games no, Innerschweiz yes")
  it('Sponsors on clothing per region: default SVRI, anyone reads it, a regional admin sets its own region only', async () => {
    const pub = async () => {
      const r = await api(srv.base, '/api/public/sponsor-regions', { method: 'GET', proto: null, headers: { 'cf-connecting-ip': '203.0.113.69' } })
      assert.equal(r.status, 200, r.text)
      assert.match(r.headers.get('cache-control') || '', /public/)
      return r.json.data.yes
    }
    // nothing set: the rule before db/069
    assert.deepEqual(await pub(), ['SVRI'])
    const own = await call(users.ra, 'GET', '/api/admin/region-settings')
    assert.equal(own.status, 200, own.text)
    assert.deepEqual(own.json.data, { yes: ['SVRI'], editable: ['SVRBESO'] })
    const all = await call(users.admin, 'GET', '/api/admin/region-settings')
    assert.deepEqual(all.json.data.editable, null)
    expectCode(await call(users.member, 'GET', '/api/admin/region-settings'), 403)
    expectCode(await call(users.member, 'PUT', '/api/admin/region-settings', { region: 'SVRBESO', sponsors_on_clothing: true }), 403)
    expectCode(await call(null, 'PUT', '/api/admin/region-settings', { region: 'SVRBESO', sponsors_on_clothing: true }), 401)

    // its own region: yes
    const yes = await call(users.ra, 'PUT', '/api/admin/region-settings', { region: 'svrbeso', sponsors_on_clothing: true })
    assert.equal(yes.status, 200, yes.text)
    assert.deepEqual(yes.json.data.yes, ['SVRBESO', 'SVRI'])
    assert.deepEqual(await pub(), ['SVRBESO', 'SVRI'])
    // another region (also spelled otherwise, or not a string): refused, nothing written
    for (const region of ['SVRZ', ' svrz ', 'SVRI', ['SVRBESO'], 'SVR BESO']) {
      expectCode(await call(users.ra, 'PUT', '/api/admin/region-settings', { region, sponsors_on_clothing: false }), 403, 'OV_NOT_YOUR_REGION')
    }
    expectCode(await call(users.ra, 'PUT', '/api/admin/region-settings', { region: 'SVRBESO', sponsors_on_clothing: 'yes' }), 400, 'OV_INVALID_REQUEST')
    // an admin: any region
    const zh = await call(users.admin, 'PUT', '/api/admin/region-settings', { region: 'SVRI', sponsors_on_clothing: false })
    assert.equal(zh.status, 200, zh.text)
    assert.deepEqual(await pub(), ['SVRBESO'])
    // the same answer again changes nothing and is not audited again
    assert.equal((await call(users.admin, 'PUT', '/api/admin/region-settings', { region: 'SVRI', sponsors_on_clothing: false })).status, 200)
    const { rows: logged } = await sql.query("SELECT actor_id, details FROM public.audit_log WHERE action = 'region.sponsors' ORDER BY at, id")
    assert.deepEqual(logged.map((r) => [r.actor_id, r.details]), [
      [users.ra.id, { region: 'SVRBESO', before: false, after: true }],
      [users.admin.id, { region: 'SVRI', before: true, after: false }]
    ])
    const { rows: stored } = await sql.query('SELECT region, sponsors_on_clothing, changed_by FROM public.region_settings ORDER BY region')
    assert.deepEqual(stored, [
      { region: 'SVRBESO', sponsors_on_clothing: true, changed_by: users.ra.id },
      { region: 'SVRI', sponsors_on_clothing: false, changed_by: users.admin.id }
    ])
  })

  it('without regions the account is an admin of nothing again', async () => {
    const off = await call(users.admin, 'PUT', `/api/admin/accounts/${users.ra.id}/regions`, { regions: [] })
    assert.equal(off.status, 200, off.text)
    const { rows: [p] } = await sql.query('SELECT roles FROM public.profiles WHERE user_id = $1', [users.ra.id])
    assert.ok(!p.roles.includes('region_admin'))
    expectCode(await call(users.ra, 'GET', '/api/admin/clubs'), 403)
    expectCode(await call(users.ra, 'GET', `/api/club/${clubs.solothurn}/members`), 403)
    expectCode(await call(users.ra, 'PUT', '/api/admin/region-settings', { region: 'SVRBESO', sponsors_on_clothing: false }), 403)
  })
})
