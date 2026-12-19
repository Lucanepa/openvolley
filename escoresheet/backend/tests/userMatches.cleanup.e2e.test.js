/**
 * Deleting a match through /api/db also deletes its user_matches links (My
 * matches), so the list never shows an empty "Unknown" row. Links of other
 * matches stay. Needs PG_TEST_URL (see tests/helpers/pgTestDb.js) or OV_E2E_DOCKER=1.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { SKIP, bootServer, api, provisionDatabase, sleep } from './helpers/e2eServer.js'
import { grantRoles } from './helpers/pgTestDb.js'

describe('deleting a match removes its My matches links', { skip: SKIP }, () => {
  let db, srv, sql, storageRoot
  let ipN = 60
  const nextIp = () => `198.51.100.${ipN++}`
  let gameN = 93000

  async function account (name, roles = ['scorer']) {
    const ip = nextIp()
    const email = `${name}-${randomBytes(3).toString('hex')}@example.ch`
    const password = 'correct-horse-battery'
    assert.equal((await api(srv.base, '/api/auth/sign-up', { headers: { 'cf-connecting-ip': ip }, body: { email, password, metadata: { first_name: name, last_name: 'Test' } } })).status, 200)
    let inn
    for (let attempt = 0; attempt < 10; attempt++) {
      inn = await api(srv.base, '/api/auth/sign-in', { headers: { 'cf-connecting-ip': ip }, body: { email, password } })
      if (!(inn.status === 503 && inn.json?.error?.code === 'auth_busy')) break
      await sleep(1100)
    }
    assert.equal(inn.status, 200, inn.text)
    const u = { id: inn.json.data.user.id, token: inn.json.data.session.access_token, ip }
    await grantRoles(sql, u.id, roles)
    return u
  }
  const dbCall = (user, action, params) =>
    api(srv.base, '/api/db', { token: user.token, proto: '2', headers: { 'cf-connecting-ip': user.ip }, body: { table: 'matches', action, params } })
  const known = async (user, ext) => {
    const r = await api(srv.base, '/api/match/known', { token: user.token, headers: { 'cf-connecting-ip': user.ip }, body: { external_id: ext } })
    assert.equal(r.status, 200, r.text)
    return r.json.data.state
  }
  const updateCode = async (user, ext) => (await dbCall(user, 'update', { data: { status: 'live' }, filters: [{ type: 'eq', column: 'external_id', value: ext }] })).json?.error?.code ?? null
  async function deletedMatch (owner, { editor } = {}) {
    const ext = `match_${Date.now()}_${randomBytes(3).toString('hex')}`
    const pin = String(100000 + Math.floor(Math.random() * 899999))
    assert.equal((await dbCall(owner, 'insert', { data: { external_id: ext, game_n: gameN++, status: 'live', game_pin: pin } })).status, 200)
    if (editor) {
      const c = await api(srv.base, '/api/match/claim', { token: editor.token, headers: { 'cf-connecting-ip': editor.ip }, body: { externalId: ext, pin } })
      assert.equal(c.status, 200, c.text)
    }
    assert.equal((await dbCall(owner, 'delete', { filters: [{ type: 'eq', column: 'external_id', value: ext }] })).status, 200)
    return ext
  }

  before(async () => {
    db = await provisionDatabase()
    sql = new pg.Client({ connectionString: db.url })
    await sql.connect()
    storageRoot = mkdtempSync(join(tmpdir(), 'ov-known-storage-'))
    writeFileSync(join(storageRoot, '.ovdata'), '')
    srv = await bootServer({ DATABASE_URL: db.appUrl(), STORAGE_ROOT: storageRoot, TRUST_PROXY: 'cloudflare', TRUST_PROXY_FROM: '127.0.0.1/32,::1/128' })
  })

  after(async () => {
    await sql?.end().catch(() => {})
    await srv?.stop()
    await db?.drop()
    if (storageRoot) rmSync(storageRoot, { recursive: true, force: true })
  })

  it('delete through /api/db removes every account\'s links of that match and keeps the others', async () => {
    const owner = await account('owner')
    const other = await account('other')
    const mk = async () => {
      const ext = `match_${Date.now()}_${randomBytes(3).toString('hex')}`
      assert.equal((await dbCall(owner, 'insert', { data: { external_id: ext, game_n: gameN++, status: 'live', game_pin: String(100000 + Math.floor(Math.random() * 899999)) } })).status, 200)
      return ext
    }
    const gone = await mk()
    const kept = await mk()
    for (const [u, ext] of [[owner, gone], [other, gone], [owner, kept]]) {
      await sql.query("INSERT INTO public.user_matches (user_id, match_external_id, role) VALUES ($1, $2, 'scorer')", [u.id, ext])
    }
    assert.equal((await dbCall(owner, 'delete', { filters: [{ type: 'eq', column: 'external_id', value: gone }] })).status, 200)
    const left = (await sql.query('SELECT match_external_id FROM public.user_matches WHERE match_external_id = ANY($1)', [[gone, kept]])).rows.map(r => r.match_external_id)
    assert.deepEqual(left, [kept])
  })
})
