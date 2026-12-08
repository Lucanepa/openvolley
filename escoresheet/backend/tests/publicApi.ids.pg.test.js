/**
 * Swiss Volley ids in the public and club API (owner 08.12.2026): a club by
 * its OpenVolley id or Swiss Volley club number, a team by its Swiss Volley
 * team id, and each side's ids on every match. One club plays several teams of
 * the same name (one per league): the schedule's ids (db/063, db/064) tell
 * them apart where the names cannot. Needs PG_TEST_URL.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { SKIP_PG, createTestDatabase, quietLogger } from './helpers/pgTestDb.js'
import { createPublicApi } from '../lib/publicApi.js'
import { createClubApi } from '../lib/clubApi.js'
import { createTeams } from '../lib/teams.js'
import { createClubs } from '../lib/clubs.js'

describe('public and club API: Swiss Volley club numbers and team ids', { skip: SKIP_PG }, () => {
  let tdb, pool, adminPool, api, solothurn, nord
  const soon = new Date(Date.now() + 3 * 86400e3).toISOString().slice(0, 19)
  const ids = (r) => (r.body?.data?.matches ?? r.body?.matches ?? []).map((m) => m.id).sort()
  const list = (q = {}) => api.list({ from: new Date(Date.now() - 3600e3).toISOString(), ...q })

  before(async () => {
    tdb = await createTestDatabase('publicids')
    pool = new pg.Pool({ connectionString: await tdb.createAppRole() })
    // lib/clubs.js and lib/teams.js read the managers' accounts (auth.users), which the test app role cannot
    adminPool = new pg.Pool({ connectionString: tdb.url })
    api = createPublicApi({ pool, logger: quietLogger() })
    const admin = new pg.Client({ connectionString: tdb.url })
    await admin.connect()
    // one Swiss Volley club with one OpenVolley team name for two of its teams;
    // a club on OpenVolley without its number
    ;({ rows: [{ id: solothurn }] } = await admin.query("INSERT INTO public.clubs (name, sv_club_number) VALUES ('Volley Solothurn', '907926') RETURNING id"))
    ;({ rows: [{ id: nord }] } = await admin.query("INSERT INTO public.clubs (name) VALUES ('VBC Nord') RETURNING id"))
    await admin.query("INSERT INTO public.club_teams (club_id, team_name) VALUES ($1, 'Volley Solothurn'), ($2, 'VBC Nord H1')", [solothurn, nord])
    const game = (n, home, away, ids = null) => admin.query(
      `INSERT INTO public.svrz_games (game_number, datetime, league, team_home, team_away, club_home_number, team_home_sv_id, club_away_number, team_away_sv_id)
       VALUES ($1, $2, '2. Liga', $3, $4, $5, $6, $7, $8)`, [n, soon, home, away, ...(ids || [null, null, null, null])])
    await game('990001', 'Volley Solothurn', 'VBC Nord H1', ['907926', '7644', '912345', '8001'])
    await game('990002', 'Volley Solothurn', 'VBC Third', ['907926', '7645', '913000', '8100'])
    // another Swiss Volley club's team of the same name
    await game('990003', 'Volley Solothurn', 'VBC Third', ['999999', '9999', '913000', '8101'])
    // a row synced before db/063: no ids
    await game('990004', 'Volley Solothurn', 'VBC Third')
    const match = (ext, n, home, away, sport = 'indoor') => admin.query(
      `INSERT INTO public.matches (external_id, status, game_n, scheduled_at, sport_type, home_team, away_team)
       VALUES ($1, 'live', $2, now(), $3, $4, $5)`, [ext, n, sport, JSON.stringify({ name: home }), JSON.stringify({ name: away })])
    await match('ids_m1', 990001, 'Volley Solothurn', 'VBC Nord H1')
    await match('ids_m2', 990002, 'Volley Solothurn', 'VBC Third')
    await match('ids_m3', 990003, 'Volley Solothurn', 'VBC Third')
    await match('ids_m4', 990004, 'Volley Solothurn', 'VBC Third')
    // no schedule row (a friendly): by its names
    await match('ids_m5', null, 'Volley Solothurn', 'VBC Fourth')
    // OpenBeach numbers its games per tournament: its game 990001 is not the schedule's
    await match('ids_beach', 990001, 'Beach A', 'Beach B', 'beach')
    await admin.end()
  })
  after(async () => { await pool?.end(); await adminPool?.end(); await tdb?.drop() })

  it('?club= by OpenVolley id or Swiss Volley number: by the schedule\'s number, by name where it has none', async () => {
    assert.deepEqual(ids(await list({ club: solothurn })), ['ids_m1', 'ids_m2', 'ids_m4', 'ids_m5'], 'not the other club\'s team of the same name')
    assert.deepEqual(ids(await list({ club: '907926' })), ['ids_m1', 'ids_m2', 'ids_m4', 'ids_m5'])
    // a club without its number: its names, as before
    assert.deepEqual(ids(await list({ club: nord })), ['ids_m1'])
    // a Swiss Volley club no OpenVolley club has: the schedule's number alone
    assert.deepEqual(ids(await list({ club: '999999' })), ['ids_m3'])
    assert.deepEqual(ids(await list({ club: '913000' })), ['ids_m2', 'ids_m3'])
    assert.deepEqual(ids(await list({ club: '123' })), [])
    assert.deepEqual(ids(await list({ club: '00000000-0000-4000-8000-000000000000' })), [])
    assert.equal((await list({ club: 'Volley Solothurn' })).status, 400)
    assert.equal((await list({ club: '12345678901' })).status, 400)
  })

  it('?team= a Swiss Volley team id: that team only, with or without the club', async () => {
    assert.deepEqual(ids(await list({ team: '7644' })), ['ids_m1'])
    assert.deepEqual(ids(await list({ team: '7645' })), ['ids_m2'])
    assert.deepEqual(ids(await list({ team: '8001' })), ['ids_m1'])
    assert.deepEqual(ids(await list({ team: '7644', club: '907926' })), ['ids_m1'])
    assert.deepEqual(ids(await list({ team: '7644', club: '913000' })), [])
    assert.deepEqual(ids(await list({ team: '1' })), [])
    assert.equal((await list({ team: '76 44' })).status, 400)
    assert.equal((await list({ team: solothurn })).status, 400)
  })

  it('every match carries each side\'s OpenVolley club id, Swiss Volley club number and team id', async () => {
    const byId = Object.fromEntries((await list()).body.matches.map((m) => [m.id, m]))
    const side = (m) => ({ clubId: m.clubId, svClubNumber: m.svClubNumber, svTeamId: m.svTeamId })
    assert.deepEqual(side(byId.ids_m1.home), { clubId: solothurn, svClubNumber: '907926', svTeamId: '7644' })
    // a club without its number: by its team's name
    assert.deepEqual(side(byId.ids_m1.away), { clubId: nord, svClubNumber: '912345', svTeamId: '8001' })
    // the same name, another club's number: not the OpenVolley club of that name
    assert.deepEqual(side(byId.ids_m3.home), { clubId: null, svClubNumber: '999999', svTeamId: '9999' })
    assert.deepEqual(side(byId.ids_m4.home), { clubId: solothurn, svClubNumber: null, svTeamId: null })
    assert.deepEqual(side(byId.ids_m5.home), { clubId: solothurn, svClubNumber: null, svTeamId: null })
    assert.deepEqual(side(byId.ids_m5.away), { clubId: null, svClubNumber: null, svTeamId: null })
    assert.deepEqual(side(byId.ids_beach.home), { clubId: null, svClubNumber: null, svTeamId: null })
    // the match info and the live snapshot too
    assert.deepEqual(side((await api.info('ids_m2')).body.home), { clubId: solothurn, svClubNumber: '907926', svTeamId: '7645' })
    const live = (await api.live('ids_m1')).body
    assert.deepEqual([side(live.home), side(live.away)], [
      { clubId: solothurn, svClubNumber: '907926', svTeamId: '7644' }, { clubId: nord, svClubNumber: '912345', svTeamId: '8001' }])
  })

  describe('the club API', () => {
    let rosterTeam
    const call = (method, path, { teamId = null, scopes = ['read', 'rosters:write', 'teams:write'], query = '', club = solothurn } = {}) => {
      const clubs = createClubs({ pool: adminPool, audit: async () => {}, logger: quietLogger() })
      const teams = createTeams({ pool: adminPool, audit: async () => {}, savedTeams: {}, clubs, logger: quietLogger() })
      const capi = createClubApi({ pool, audit: async () => {}, clubs, teams, publicApi: api, logger: quietLogger() })
      const principal = { tokenId: '00000000-0000-4000-8000-0000000000a1', clubId: club, userId: '00000000-0000-4000-8000-0000000000b1', teamId, scopes }
      return capi.handle({ principal, method, pathname: '/api/club/v1' + path, query: new URLSearchParams(query) })
    }
    before(async () => {
      ;({ rows: [{ id: rosterTeam }] } = await pool.query("SELECT id FROM public.club_teams WHERE team_name = 'Volley Solothurn'"))
    })

    it('the club and its teams carry their Swiss Volley ids', async () => {
      const club = await call('GET', '/club')
      assert.equal(club.status, 200, JSON.stringify(club.body))
      assert.equal(club.body.data.club.sv_club_number, '907926')
      const teams = await call('GET', '/teams')
      // not 9999: the same name, another club's number
      assert.deepEqual(teams.body.data.teams, [{ id: rosterTeam, name: 'Volley Solothurn', sv_team_ids: ['7644', '7645'] }])
    })

    it('/matches by the club\'s number, ?team=, and one match only when it is the club\'s', async () => {
      assert.deepEqual(ids(await call('GET', '/matches')), ['ids_m1', 'ids_m2', 'ids_m4', 'ids_m5'])
      assert.deepEqual(ids(await call('GET', '/matches', { query: 'team=7645' })), ['ids_m2'])
      assert.deepEqual(ids(await call('GET', '/matches', { teamId: rosterTeam })), ['ids_m1', 'ids_m2', 'ids_m4', 'ids_m5'])
      assert.equal((await call('GET', '/matches/ids_m3')).status, 404, 'another club\'s team of the same name')
      assert.equal((await call('GET', '/matches/ids_m3/live', { teamId: rosterTeam })).status, 404)
      const one = await call('GET', '/matches/ids_m1/live')
      assert.equal(one.status, 200)
      assert.equal(one.body.home.svTeamId, '7644')
      assert.equal((await call('GET', '/matches/ids_m1', { club: nord })).status, 200)
      assert.equal((await call('GET', '/matches/ids_m2', { club: nord })).status, 404)
    })

    it(':team takes a Swiss Volley team id: its games and rosters only; the squad wants the OpenVolley id', async () => {
      const all = await call('GET', `/teams/${rosterTeam}/games`)
      assert.equal(all.status, 200, JSON.stringify(all.body))
      assert.deepEqual(all.body.data.games.map((g) => g.game_number).sort(), ['990001', '990002', '990003', '990004'], 'by name, as before')
      const one = await call('GET', '/teams/7644/games')
      assert.equal(one.status, 200, JSON.stringify(one.body))
      assert.deepEqual(one.body.data.games.map((g) => g.game_number), ['990001'])
      assert.equal((await call('GET', '/teams/7644/games/990001/roster')).status, 200)
      assert.equal((await call('GET', '/teams/7644/games/990002/roster')).body.error.code, 'OV_GAME_NOT_YOURS')
      assert.equal((await call('PUT', '/teams/7644/games/990002/roster', { })).body.error.code, 'OV_GAME_NOT_YOURS')
      // another club's team of the same name, a team the schedule does not know, another club's team
      assert.equal((await call('GET', '/teams/9999/games')).status, 404)
      assert.equal((await call('GET', '/teams/12345/games')).status, 404)
      assert.equal((await call('GET', '/teams/8001/games')).status, 404)
      // a team token: its own team by either id
      assert.equal((await call('GET', '/teams/7645/games', { teamId: rosterTeam })).status, 200)
      assert.equal((await call('GET', '/teams/7645/games', { teamId: '00000000-0000-4000-8000-0000000000c1' })).body.error.code, 'OV_TOKEN_TEAM_ONLY')
      assert.equal((await call('GET', '/teams/7644/squad')).body.error.code, 'OV_TEAM_ID_REQUIRED')
      assert.equal((await call('PUT', '/teams/7644/squad')).body.error.code, 'OV_TEAM_ID_REQUIRED')
    })
  })
})
