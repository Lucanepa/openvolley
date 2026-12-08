/**
 * A club's Swiss Volley number (db/063, lib/clubs.js svClubs, lib/vmSync.js
 * attachClubTeams) and its teams' Swiss Volley ids (db/064), end to end: the schedule's clubs to pick from, the teams
 * of the number joining the club on save and after a sync (never a team of
 * another club), and the managers an admin picks on the account's page
 * (setAccountClubs manager_club_ids).
 *
 * Needs PG_TEST_URL (see tests/helpers/pgTestDb.js) or OV_E2E_DOCKER=1.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { SKIP, bootServer, api, provisionDatabase, sleep } from './helpers/e2eServer.js'
import { grantRoles } from './helpers/pgTestDb.js'
import { svClubNumber } from '../lib/clubs.js'
import { attachClubTeams, ensureSvClubs, gameCenterGameToRow } from '../lib/vmSync.js'

describe('Swiss Volley club numbers (unit)', () => {
  it('a number from a body: digits, null clears, anything else refused', () => {
    assert.equal(svClubNumber(' 907926 '), '907926')
    assert.equal(svClubNumber(907926), '907926')
    assert.equal(svClubNumber(null), null)
    assert.equal(svClubNumber(''), null)
    assert.equal(svClubNumber('90-7926'), undefined)
    assert.equal(svClubNumber('12345678901'), undefined)
    assert.equal(svClubNumber({}), undefined)
  })

  it('a Game Center game carries each side\'s club number and name; junk numbers are left out', () => {
    const row = gameCenterGameToRow({
      gameId: 1, playDateUtc: '2026-12-05T13:00:00Z', region: 'SVRBESO',
      teams: {
        home: { caption: 'VBC Lyss', clubId: '907400', clubCaption: 'VBC Lyss', teamId: 7870 },
        away: { caption: 'Volley Solothurn ', clubId: 907926, clubCaption: ' Volley Solothurn', teamId: '7644' }
      },
      league: { caption: 'U20 3' }, group: {}, hall: {}
    })
    assert.equal(row.club_home_number, '907400')
    assert.equal(row.club_home_name, 'VBC Lyss')
    assert.equal(row.club_away_number, '907926')
    assert.equal(row.club_away_name, 'Volley Solothurn')
    assert.equal(row.team_away, 'Volley Solothurn')
    assert.equal(row.team_home_sv_id, '7870')
    assert.equal(row.team_away_sv_id, '7644')
    const odd = gameCenterGameToRow({ gameId: 2, teams: { home: { caption: 'A', clubId: 'x1' }, away: { caption: 'B' } }, league: {}, group: {}, hall: {} })
    assert.equal(odd.club_home_number, null)
    assert.equal(odd.club_away_number, null)
    assert.equal(odd.club_away_name, null)
    assert.equal(odd.team_home_sv_id, null)
  })
})

describe('Swiss Volley club numbers end to end', { skip: SKIP }, () => {
  let db, srv, sql
  let ipSeq = 1
  const users = {}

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
    assert.equal(r.json?.error?.code, code, r.text)
  }
  // db/064: a team id per name and league ("Volley Solothurn" is two teams: 3L and U20)
  const TEAM_IDS = { 'VBC Lyss': '7870', 'Volley Solothurn|3L': '7644', 'Volley Solothurn|U20': '7424', 'Volley Solothurn a': '7011', 'Volley Solothurn b': '603', 'Volley Solothurn c': '15991' }
  const teamId = (name, league) => TEAM_IDS[`${name}|${league}`] ?? TEAM_IDS[name] ?? null
  const game = (n, home, homeNo, away, awayNo, day, league = '3L') => sql.query(
    `INSERT INTO public.svrz_games (game_number, team_home, club_home_number, club_home_name, team_home_sv_id, team_away, club_away_number, club_away_name, team_away_sv_id, league, gender, datetime)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'women', $11)`,
    [n, home, homeNo, homeNo === '907926' ? 'Volley Solothurn' : homeNo === '907400' ? 'VBC Lyss' : null, teamId(home, league),
      away, awayNo, awayNo === '907926' ? 'Volley Solothurn' : awayNo === '907400' ? 'VBC Lyss' : null, teamId(away, league), league, day])

  before(async () => {
    db = await provisionDatabase()
    sql = new pg.Client({ connectionString: db.url })
    await sql.connect()
    srv = await bootServer({ DATABASE_URL: db.url, TRUST_PROXY: 'cloudflare', TRUST_PROXY_FROM: '127.0.0.1/32,::1/128' })
    await game('960001', 'VBC Lyss', '907400', 'Volley Solothurn', '907926', '2026-12-05T14:00:00')
    await game('960002', 'Volley Solothurn a', '907926', 'VBC Lyss', '907400', '2026-12-06T14:00:00')
    await game('960003', 'Volley Solothurn b', '907926', 'Volley Solothurn', '907926', '2026-12-07T14:00:00')
    await game('960006', 'Volley Solothurn', '907926', 'VBC Lyss', '907400', '2026-12-09T14:00:00', 'U20')
    // cup games are not a team's league, even when it plays more of them
    for (const n of ['960007', '960008']) {
      await sql.query(`INSERT INTO public.svrz_games (game_number, team_home, club_home_number, club_home_name, team_home_sv_id, team_away, league, gender, match_type, datetime)
        VALUES ($1, 'Volley Solothurn a', '907926', 'Volley Solothurn', '7011', 'VBC Cup', 'Züri Cup', 'women', 'cup', '2026-12-10T14:00:00')`, [n])
    }
    // a game of before db/063: no numbers
    await sql.query("INSERT INTO public.svrz_games (game_number, team_home, team_away, league, datetime) VALUES ('960004', 'VBC Old', 'Volley Solothurn', '3L', '2026-10-01T14:00:00')")
    await account('admin', ['admin'])
    await account('member', ['scorer'])
    await account('outsider', ['referee'])
    await account('cm', ['competition_manager'])
  })

  after(async () => {
    await sql?.end().catch(() => {})
    await srv?.stop()
    await db?.drop()
  })

  let other, solothurn
  it('lists the schedule\'s Swiss Volley clubs by name or number, admins only', async () => {
    // "Volley Solothurn b" plays for a club here already
    other = (await call(users.admin, 'POST', '/api/admin/clubs', { name: 'SG Grenchen', teams: ['Volley Solothurn b'] })).json.data.club
    const found = await call(users.admin, 'GET', '/api/admin/sv-clubs?q=soloth')
    assert.equal(found.status, 200, found.text)
    assert.deepEqual(found.json.data.clubs, [{
      number: '907926', name: 'Volley Solothurn', region: null, teams: ['Volley Solothurn', 'Volley Solothurn a', 'Volley Solothurn b'],
      // db/064: one name, two teams (3L and U20), each with its id
      sv_teams: [
        { id: '7644', name: 'Volley Solothurn', league: '3L', gender: 'women', region: null },
        { id: '7424', name: 'Volley Solothurn', league: 'U20', gender: 'women', region: null },
        { id: '7011', name: 'Volley Solothurn a', league: '3L', gender: 'women', region: null },
        { id: '603', name: 'Volley Solothurn b', league: '3L', gender: 'women', region: null }
      ],
      club_id: null, club_name: null
    }])
    const byNumber = await call(users.admin, 'GET', '/api/admin/sv-clubs?q=907400')
    assert.deepEqual(byNumber.json.data.clubs.map((c) => [c.number, c.name, c.teams]), [['907400', 'VBC Lyss', ['VBC Lyss']]])
    const all = await call(users.admin, 'GET', '/api/admin/sv-clubs')
    assert.deepEqual(all.json.data.clubs.map((c) => c.number), ['907400', '907926'], 'by name; a game without numbers adds none')
    expectCode(await call(users.cm, 'GET', '/api/admin/sv-clubs'), 403, 'OV_FORBIDDEN')
    expectCode(await call(users.admin, 'GET', `/api/admin/sv-clubs?q=${'x'.repeat(81)}`), 400, 'OV_INVALID_REQUEST')
  })

  it('a new club with a number gets that club\'s teams, never one of another club', async () => {
    const made = await call(users.admin, 'POST', '/api/admin/clubs', { name: 'Volley Solothurn', sv_club_number: '907926' })
    assert.equal(made.status, 201, made.text)
    const { rows: [c] } = await sql.query('SELECT id FROM public.clubs WHERE name = $1', ['Volley Solothurn'])
    const list = await call(users.admin, 'GET', '/api/admin/clubs')
    solothurn = list.json.data.clubs.find((x) => x.id === c.id)
    assert.equal(solothurn.sv_club_number, '907926')
    assert.deepEqual(solothurn.teams, ['Volley Solothurn', 'Volley Solothurn a'])
    assert.deepEqual(solothurn.team_ids, {
      'Volley Solothurn': [{ id: '7424', league: 'U20', gender: 'women', region: null }, { id: '7644', league: '3L', gender: 'women', region: null }],
      'Volley Solothurn a': [{ id: '7011', league: '3L', gender: 'women', region: null }]
    }, 'db/064, by number; the usual league, not the cup')
    assert.deepEqual(list.json.data.clubs.find((x) => x.id === other.id).teams, ['Volley Solothurn b'], 'stays with its club')
    const { rows } = await sql.query("SELECT details FROM public.audit_log WHERE action = 'club.update' AND details ? 'teams_added'")
    assert.deepEqual(rows.map((r) => [r.details.club_id, r.details.teams_added, r.details.by]), [[c.id, ['Volley Solothurn', 'Volley Solothurn a'], 'admin']])
    const picked = await call(users.admin, 'GET', '/api/admin/sv-clubs?q=907926')
    assert.equal(picked.json.data.clubs[0].club_id, c.id)

    expectCode(await call(users.admin, 'POST', '/api/admin/clubs', { name: 'Twin', sv_club_number: '907926' }), 409, 'OV_SV_CLUB_TAKEN')
    expectCode(await call(users.admin, 'PATCH', `/api/admin/clubs/${other.id}`, { sv_club_number: '907926' }), 409, 'OV_SV_CLUB_TAKEN')
    expectCode(await call(users.admin, 'POST', '/api/admin/clubs', { name: 'Bad', sv_club_number: 'abc' }), 400, 'OV_INVALID_REQUEST')
  })

  it('after a sync a new team of the number joins; the list cannot drop one while the number is set', async () => {
    await game('960005', 'Volley Solothurn c', '907926', 'VBC Lyss', '907400', '2026-12-08T14:00:00')
    assert.equal(await attachClubTeams(sql), 1)
    assert.equal(await attachClubTeams(sql), 0, 'idempotent')
    const { rows: [{ by }] } = await sql.query("SELECT details ->> 'by' AS by FROM public.audit_log WHERE action = 'club.update' AND details -> 'teams_added' ? 'Volley Solothurn c'")
    assert.equal(by, 'vm-sync')

    const kept = await call(users.admin, 'PATCH', `/api/admin/clubs/${solothurn.id}`, { teams: ['Volley Solothurn'] })
    assert.equal(kept.status, 200, kept.text)
    assert.deepEqual(kept.json.data.club.teams, ['Volley Solothurn', 'Volley Solothurn a', 'Volley Solothurn c'])

    // without the number the list is the admin's again
    const cleared = await call(users.admin, 'PATCH', `/api/admin/clubs/${solothurn.id}`, { sv_club_number: null, teams: ['Volley Solothurn'] })
    assert.equal(cleared.status, 200, cleared.text)
    assert.equal(cleared.json.data.club.sv_club_number, null)
    assert.deepEqual(cleared.json.data.club.teams, ['Volley Solothurn'])
    assert.equal(await attachClubTeams(sql), 0)
    const back = await call(users.admin, 'PATCH', `/api/admin/clubs/${solothurn.id}`, { sv_club_number: 907926 })
    assert.equal(back.status, 200, back.text)
    assert.deepEqual(back.json.data.club.teams, ['Volley Solothurn', 'Volley Solothurn a', 'Volley Solothurn c'])
  })

  it('the account\'s page picks the clubs it manages, of its clubs', async () => {
    const path = `/api/admin/accounts/${users.member.id}/clubs`
    expectCode(await call(users.admin, 'PUT', path, { club_ids: [], manager_club_ids: [solothurn.id] }), 400, 'OV_INVALID_REQUEST')
    expectCode(await call(users.admin, 'PUT', path, { club_ids: [solothurn.id], manager_club_ids: 'all' }), 400, 'OV_INVALID_REQUEST')

    const made = await call(users.admin, 'PUT', path, { club_ids: [solothurn.id], manager_club_ids: [solothurn.id] })
    assert.equal(made.status, 200, made.text)
    assert.deepEqual(made.json.data.managed_clubs, [{ id: solothurn.id, name: 'Volley Solothurn', region: null }])
    const { rows: [p] } = await sql.query('SELECT roles FROM public.profiles WHERE user_id = $1', [users.member.id])
    assert.ok(p.roles.includes('club_manager'), 'db/030 role')
    const { rows: audits } = await sql.query("SELECT details FROM public.audit_log WHERE action = 'club.managers'")
    assert.deepEqual(audits.map((r) => [r.details.club_id, r.details.before, r.details.after]), [[solothurn.id, [], [users.member.id]]])

    // without the field the managers stay as they are
    const same = await call(users.admin, 'PUT', path, { club_ids: [solothurn.id] })
    assert.deepEqual(same.json.data.managed_clubs, [{ id: solothurn.id, name: 'Volley Solothurn', region: null }])

    // no longer manager: still a member, as the admin kept the club ticked
    const off = await call(users.admin, 'PUT', path, { club_ids: [solothurn.id], manager_club_ids: [] })
    assert.equal(off.status, 200, off.text)
    assert.deepEqual(off.json.data.managed_clubs, [])
    assert.deepEqual(off.json.data.clubs.map((c) => c.id), [solothurn.id])
  })

  it('a membership the manager tick alone made goes with it (db/058)', async () => {
    const path = `/api/admin/accounts/${users.outsider.id}/clubs`
    // a club manager link makes a 'manager' membership (db/058 trigger)
    await sql.query('INSERT INTO public.club_managers (club_id, user_id) VALUES ($1, $2)', [other.id, users.outsider.id])
    const { rows: [via] } = await sql.query('SELECT granted_via FROM public.account_clubs WHERE user_id = $1 AND club_id = $2', [users.outsider.id, other.id])
    assert.equal(via.granted_via, 'manager')
    const gone = await call(users.admin, 'PUT', path, { club_ids: [], manager_club_ids: [] })
    assert.equal(gone.status, 200, gone.text)
    assert.deepEqual(gone.json.data.clubs, [])
    assert.deepEqual(gone.json.data.managed_clubs, [])
  })

  // db/065 (owner 2026-12-08): "All clubs are there automatically, no more manual club name"
  it('every member club of the schedule becomes a club in its region; older clubs are matched; placeholders are not clubs', async () => {
    const side = (n, team, teamId, no, name, region, day) => sql.query(
      `INSERT INTO public.svrz_games (game_number, team_home, team_home_sv_id, club_home_number, club_home_name, team_away, region, league, gender, datetime)
       VALUES ($1, $2, $3, $4, $5, 'Somebody', $6, '4L', 'men', $7)`, [n, team, teamId, no, name, region, day])
    // an older club whose team plays for 907100, one named like 907200, and a placeholder "999…" team named like VBC Lyss
    await side('961001', 'VBC Biel H1', '8001', '907100', 'VBC Biel-Bienne', 'SVRJS', '2026-12-11T19:00:00')
    await side('961002', 'VBC Seeland H1', '8002', '907200', 'VBC Seeland', 'SVRJS', '2026-12-11T20:00:00')
    await side('961003', 'VBC Lyss', '8003', '999123', 'VBC Lyss', 'SVRBESO', '2026-12-12T20:00:00')
    await side('961004', 'VBC Lyss H2', '8004', '907400', 'VBC Lyss', 'SVRBESO', '2026-12-12T21:00:00')
    const biel = (await call(users.admin, 'POST', '/api/admin/clubs', { name: 'Biel old', teams: ['VBC Biel H1'] })).json.data.club
    const seeland = (await call(users.admin, 'POST', '/api/admin/clubs', { name: 'vbc seeland' })).json.data.club

    const made = await ensureSvClubs(sql)
    assert.deepEqual({ matched: made.matched, created: made.created }, { matched: 2, created: 1 }, 'Biel by its team, Seeland by its name, VBC Lyss created; 999123 not')
    const { rows } = await sql.query('SELECT name, sv_club_number, region FROM public.clubs ORDER BY sv_club_number NULLS LAST, name')
    // (the earlier games of this file carry no region: Volley Solothurn has none)
    assert.deepEqual(rows.map((r) => [r.name, r.sv_club_number, r.region]), [
      ['Biel old', '907100', 'SVRJS'],
      ['vbc seeland', '907200', 'SVRJS'],
      ['VBC Lyss', '907400', 'SVRBESO'],
      ['Volley Solothurn', '907926', null],
      ['SG Grenchen', null, null]
    ])
    const { rows: logged } = await sql.query("SELECT action, details ->> 'matched' AS how FROM public.audit_log WHERE details ->> 'by' = 'vm-sync' AND action IN ('club.create', 'club.update') AND details ? 'sv_club_number' ORDER BY action, how")
    assert.deepEqual(logged.map((r) => [r.action, r.how]), [['club.create', null], ['club.update', 'name'], ['club.update', 'teams']])
    assert.deepEqual(await ensureSvClubs(sql), { matched: 0, created: 0, regions: 0 }, 'idempotent')

    // the teams follow: VBC Lyss gets its teams, not the placeholder's game (same name, other number, newer)
    await attachClubTeams(sql)
    const list = (await call(users.admin, 'GET', '/api/admin/clubs')).json.data.clubs
    const lyss = list.find((c) => c.sv_club_number === '907400')
    assert.deepEqual([lyss.name, lyss.region, lyss.teams], ['VBC Lyss', 'SVRBESO', ['VBC Lyss', 'VBC Lyss H2']])
    assert.equal(list.find((c) => c.id === biel.id).region, 'SVRJS')
    assert.equal(list.find((c) => c.id === seeland.id).sv_club_number, '907200')
    const found = (await call(users.admin, 'GET', '/api/admin/sv-clubs?q=907400')).json.data.clubs[0]
    assert.equal(found.region, 'SVRBESO')
    assert.equal(found.sv_teams.find((x) => x.id === '8004').region, 'SVRBESO', 'each team with its region')
  })
})
