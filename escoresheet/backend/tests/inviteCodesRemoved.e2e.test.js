/**
 * Invite codes and links were removed (owner decision 19.12.2026: sign-up
 * requests and approval only). Their old paths answer 410 OV_INVITES_REMOVED,
 * signed in or not, and write nothing; the tables are gone (db/070); a signed-in
 * account asks for roles with POST /api/account/requests, which grants nothing.
 *
 * Needs PG_TEST_URL (a throwaway Postgres, see tests/helpers/pgTestDb.js) or
 * OV_E2E_DOCKER=1.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { SKIP, bootServer, api, provisionDatabase, sleep } from './helpers/e2eServer.js'

const PIN_SECRET = 'x'.repeat(40)
const PASSWORD = 'correct-horse-battery'
const ID = '6f1c2a9b-0000-4000-8000-000000000001'

describe('invite codes are removed end to end', { skip: SKIP }, () => {
  let db, srv, sql, storageRoot, statusDir
  let ipSeq = 10
  const nextIp = () => `203.0.113.${ipSeq++}`
  const users = {}

  const env = () => ({
    DATABASE_URL: db.url,
    STORAGE_ROOT: storageRoot,
    STATUS_DIR: statusDir,
    TRUST_PROXY: 'cloudflare',
    TRUST_PROXY_FROM: '127.0.0.1/32,::1/128',
    STORAGE_BACKUP_MIN_FREE_MB: '1',
    STORAGE_SCORESHEETS_MIN_FREE_MB: '1'
  })

  async function account (name) {
    const email = `${name}-${randomBytes(3).toString('hex')}@example.ch`
    const ip = nextIp()
    const up = await api(srv.base, '/api/auth/sign-up', { headers: { 'cf-connecting-ip': ip }, body: { email, password: PASSWORD, metadata: { first_name: name, last_name: 'Test' } } })
    assert.equal(up.status, 200, up.text)
    let inn
    for (let attempt = 0; attempt < 10; attempt++) {
      inn = await api(srv.base, '/api/auth/sign-in', { headers: { 'cf-connecting-ip': ip }, body: { email, password: PASSWORD } })
      if (!(inn.status === 503 && inn.json?.error?.code === 'auth_busy')) break
      await sleep(1100)
    }
    assert.equal(inn.status, 200, inn.text)
    const u = { id: inn.json.data.user.id, token: inn.json.data.session.access_token, ip }
    users[name] = u
    return u
  }
  const call = (user, method, path, body, headers = {}) =>
    api(srv.base, path, { method, token: user?.token, body, proto: null, headers: { 'cf-connecting-ip': user?.ip || '203.0.113.250', ...headers } })

  before(async () => {
    db = await provisionDatabase()
    sql = new pg.Client({ connectionString: db.url })
    await sql.connect()
    storageRoot = mkdtempSync(join(tmpdir(), 'ov-invites-storage-'))
    writeFileSync(join(storageRoot, '.ovdata'), '')
    statusDir = mkdtempSync(join(tmpdir(), 'ov-invites-status-'))
    writeFileSync(join(statusDir, 'last_backup'), new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') + '\n')
    srv = await bootServer({ ...env(), OV_PIN_SECRET: PIN_SECRET })
    await account('newcomer')
    await account('admin')
  })

  after(async () => {
    await sql?.end().catch(() => {})
    await srv?.stop()
    await db?.drop()
    if (storageRoot) rmSync(storageRoot, { recursive: true, force: true })
    if (statusDir) rmSync(statusDir, { recursive: true, force: true })
  })

  it('the tables are gone (db/070)', async () => {
    const { rows: [t] } = await sql.query("SELECT to_regclass('public.invite_codes') AS c, to_regclass('public.invite_redemptions') AS r")
    assert.equal(t.c, null)
    assert.equal(t.r, null)
  })

  it('every old invite path answers 410 OV_INVITES_REMOVED, signed in or not, and writes nothing', async () => {
    const { newcomer, admin } = users
    const calls = [
      ['POST', '/api/account/redeem-invite', { code: 'ABCD-EFGH-JKMN' }],
      ['POST', '/api/account/invite-preview', { code: 'ABCD-EFGH-JKMN' }],
      ['GET', '/api/admin/invites'],
      ['POST', '/api/admin/invites', { label: 'x', role: 'scorer' }],
      ['POST', `/api/admin/invites/${ID}/revoke`],
      ['POST', `/api/admin/clubs/${ID}/manager-invites`, { email: 'a@example.ch' }],
      ['GET', `/api/club/${ID}/invites`],
      ['POST', `/api/club/${ID}/invites`, { label: 'x', role: 'scorer' }],
      ['POST', `/api/club/${ID}/invites/${ID}/revoke`],
      ['POST', `/api/club/${ID}/teams/${ID}/invites`, { label: 'x' }]
    ]
    for (const who of [newcomer, admin, null]) {
      for (const [method, path, body] of calls) {
        const r = await call(who, method, path, body)
        assert.equal(r.status, 410, `${method} ${path}: ${r.text}`)
        assert.equal(r.json?.error?.code, 'OV_INVITES_REMOVED', r.text)
      }
    }
  })

  it('a signed-in account asks for roles (nothing is granted), and a bad request is refused', async () => {
    const { newcomer } = users
    const r = await call(newcomer, 'POST', '/api/account/requests', { requests: [{ kind: 'referee' }] })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.data.added, 1)
    assert.deepEqual(r.json.data.requests.map((x) => x.kind), ['referee'])
    const { rows: [roles] } = await sql.query('SELECT roles FROM public.profiles WHERE user_id = $1', [newcomer.id])
    assert.ok(!roles || !(roles.roles || []).includes('referee'), 'no role is granted by asking')
    const again = await call(newcomer, 'POST', '/api/account/requests', { requests: [{ kind: 'referee' }] })
    assert.equal(again.status, 200, again.text)
    assert.equal(again.json.data.requests.length, 1, 'an open part is not doubled')
    const bad = await call(newcomer, 'POST', '/api/account/requests', { requests: [{ kind: 'scorer' }] })
    assert.equal(bad.status, 400, bad.text)
    const none = await call(newcomer, 'POST', '/api/account/requests', { requests: [] })
    assert.equal(none.status, 400, none.text)
    const anon = await call(null, 'POST', '/api/account/requests', { requests: [{ kind: 'referee' }] })
    assert.equal(anon.status, 401, anon.text)
  })
})
