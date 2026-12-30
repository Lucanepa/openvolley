/**
 * GET /api/referees and /api/referees/picked (lib/clubs.js): the referee picker
 * of Match setup. Every region's referees; the list never holds a full last
 * name, only the one picked does. Admins and indoor scorers only.
 *
 * Needs PG_TEST_URL (see tests/helpers/pgTestDb.js) or OV_E2E_DOCKER=1.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { SKIP, bootServer, api, provisionDatabase } from './helpers/e2eServer.js'
import { grantRoles } from './helpers/pgTestDb.js'

describe('the referee picker', { skip: SKIP }, () => {
  let db, srv, sql
  const tokens = {}
  async function account (name, roles) {
    const body = { email: `${name}@example.ch`, password: 'correct-horse-battery' }
    await api(srv.base, '/api/auth/sign-up', { body: { ...body, metadata: { first_name: name, last_name: 'Test' } } })
    const inn = await api(srv.base, '/api/auth/sign-in', { body })
    assert.equal(inn.status, 200, inn.text)
    if (roles) await grantRoles(sql, inn.json.data.user.id, roles)
    tokens[name] = inn.json.data.session.access_token
  }
  const get = (who, path) => api(srv.base, path, { method: 'GET', token: tokens[who] })
  const shown = (r) => r.json.data.referees.map((x) => `${x.first_name} ${x.last_initial}. (${x.licence ?? '-'})`)

  before(async () => {
    db = await provisionDatabase()
    sql = new pg.Client({ connectionString: db.url })
    await sql.connect()
    srv = await bootServer({ DATABASE_URL: db.url })
    await sql.query(`INSERT INTO public.svrz_games (game_number, team_home, team_away, datetime, region,
        referee_1_first_name, referee_1_last_name, referee_1_licence, referee_2_first_name, referee_2_last_name, referee_2_licence) VALUES
      ('940101', 'A', 'B', '2026-12-01T18:00:00', 'SVRZ', 'Rita', 'Muster', '90294', 'Tim', 'Beispiel', '90295'),
      ('940102', 'C', 'D', '2026-12-02T18:00:00', 'SVRV', 'Rita', 'Muster', '90294', 'Lea', 'Exemple', '80111'),
      ('940103', 'E', 'F', '2026-11-02T18:00:00', 'SVRV', 'Lea', 'Exemple', null, 'Ugo', 'Senzanumero', null)`)
    await account('scorer', ['scorer'])
    await account('nobody', null)
  })
  after(async () => {
    await sql?.end().catch(() => {})
    await srv?.stop()
    await db?.drop()
  })

  it('scorers only', async () => {
    assert.equal((await api(srv.base, '/api/referees', { method: 'GET' })).status, 401)
    assert.equal((await get('nobody', '/api/referees')).status, 403)
    assert.equal((await get('nobody', '/api/referees/picked?key=90294')).status, 403)
  })

  it('all regions, each referee once, never a full last name', async () => {
    const r = await get('scorer', '/api/referees')
    assert.equal(r.status, 200, r.text)
    assert.deepEqual(shown(r), ['Lea E. (80111)', 'Rita M. (90294)', 'Tim B. (90295)', 'Ugo S. (-)'])
    assert.doesNotMatch(r.text, /Muster|Beispiel|Exemple|Senzanumero/)
    assert.deepEqual([...r.json.data.referees[1].regions].sort(), ['SVRV', 'SVRZ'])
  })

  it('by region, by the start of either name or of the number', async () => {
    assert.deepEqual(shown(await get('scorer', '/api/referees?region=SVRZ')), ['Rita M. (90294)', 'Tim B. (90295)'])
    assert.deepEqual(shown(await get('scorer', '/api/referees?q=must')), ['Rita M. (90294)'])
    assert.deepEqual(shown(await get('scorer', '/api/referees?q=Muster%20Rita')), ['Rita M. (90294)'])
    assert.deepEqual(shown(await get('scorer', '/api/referees?q=9029')), ['Rita M. (90294)', 'Tim B. (90295)'])
  })

  it('the one picked: the full name for the sheet', async () => {
    const r = await get('scorer', '/api/referees/picked?key=90294')
    assert.deepEqual(r.json.data.referee, { first_name: 'Rita', last_name: 'Muster', licence: '90294', country: 'CHE' })
    const ugo = (await get('scorer', '/api/referees?q=ugo')).json.data.referees[0]
    assert.equal((await get('scorer', `/api/referees/picked?key=${encodeURIComponent(ugo.key)}`)).json.data?.referee?.last_name, 'Senzanumero')
    assert.equal((await get('scorer', '/api/referees/picked?key=11111')).status, 404)
  })
})
