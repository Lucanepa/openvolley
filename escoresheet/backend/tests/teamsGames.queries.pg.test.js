// Speed pass: the club's games list reads the schedule and the rosters once
// however many teams the club has (it called teams.games() once per team: 3
// queries each), gives the same answer, and db/073's indexes serve the
// schedule's team and window lookups.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import pg from 'pg'
import { createTeams } from '../lib/teams.js'
import { SKIP_PG, createTestDatabase, quietLogger } from './helpers/pgTestDb.js'

const MIGRATION_073 = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'db', '073_schedule_indexes.sql'), 'utf8')
const TEAMS = 8

describe('club games: one set of queries for all teams', { skip: SKIP_PG }, () => {
  let tdb, pool, counted, teams, queries, teamList
  before(async () => {
    tdb = await createTestDatabase('teamsgames')
    pool = new pg.Pool({ connectionString: tdb.url })
    queries = 0
    counted = { query: (...a) => { queries++; return pool.query(...a) }, connect: (...a) => pool.connect(...a) }
    teams = createTeams({ pool: counted, audit: async () => {}, savedTeams: {}, clubs: {}, logger: quietLogger() })
    const { rows: [club] } = await pool.query("INSERT INTO public.clubs (name) VALUES ('VBC Speed') RETURNING id")
    for (let i = 1; i <= TEAMS; i++) {
      await pool.query('INSERT INTO public.club_teams (club_id, team_name) VALUES ($1, $2)', [club.id, `VBC Speed T${i}`])
      for (let j = 1; j <= 3; j++) {
        // home on odd games, away on even; a number per team and game
        const [home, away] = j % 2 ? [`VBC Speed T${i}`, 'VBC Else'] : ['VBC Else', ` vbc speed t${i} `]
        await pool.query(
          "INSERT INTO public.svrz_games (game_number, team_home, team_away, league, datetime) VALUES ($1, $2, $3, '2L', now() + ($4 || ' days')::interval)",
          [String(930000 + i * 10 + j), home, away, String(j)])
      }
    }
    ;({ rows: teamList } = await pool.query('SELECT id, team_name AS name FROM public.club_teams ORDER BY lower(team_name)'))
  })
  after(async () => { await pool?.end(); await tdb?.drop() })

  it('is the same answer as the per-team lists, in 3 queries for 8 teams', async () => {
    queries = 0
    const r = await teams.gamesOfClubTeams({ teamList })
    const used = queries
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.ok(used <= 3, `${used} queries for ${TEAMS} teams`)
    const want = []
    for (const t of teamList) for (const g of (await teams.games({ teamId: t.id })).body.data.games) want.push({ team_id: t.id, ...g })
    assert.equal(r.body.data.games.length, TEAMS * 3)
    assert.deepEqual(r.body.data.games, want)
    assert.deepEqual(r.body.data.games.filter((g) => g.team_id === teamList[0].id).map((g) => g.side), ['home', 'away', 'home'])
  })

  it('costs the same for one team as for all of them', async () => {
    queries = 0
    await teams.gamesOfClubTeams({ teamList: teamList.slice(0, 1) })
    const one = queries
    queries = 0
    await teams.gamesOfClubTeams({ teamList })
    assert.equal(queries, one)
    assert.deepEqual((await teams.gamesOfClubTeams({ teamList: [] })).body.data.games, [])
  })

  describe('db/073', () => {
    it('is idempotent and the planner uses the new indexes', async () => {
      await pool.query(MIGRATION_073)
      await pool.query(MIGRATION_073)
      await pool.query(`INSERT INTO public.svrz_games (game_number, team_home, team_away, datetime)
        SELECT (940000 + g)::text, 'Team ' || (g % 500), 'Team ' || ((g * 7) % 500), '2027-01-01T10:00:00'
        FROM generate_series(1, 5000) g`)
      await pool.query('ANALYZE public.svrz_games')
      const plan = async (sql) => (await pool.query('EXPLAIN ' + sql)).rows.map((r) => r['QUERY PLAN']).join('\n')
      const team = await plan("SELECT game_number FROM public.svrz_games WHERE (lower(btrim(team_home)) = 'team 7' OR lower(btrim(team_away)) = 'team 7') AND datetime >= '2026-01-01'")
      assert.match(team, /svrz_games_team_home_key_idx/)
      assert.match(team, /svrz_games_team_away_key_idx/)
      const day = await plan("SELECT game_number FROM public.svrz_games WHERE datetime >= '2027-01-01T00' AND datetime < '2027-01-01T01' ORDER BY datetime, game_number")
      assert.match(day, /svrz_games_datetime_idx/)
      assert.doesNotMatch(day, /Sort/)
    })
  })
})
