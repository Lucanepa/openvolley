/**
 * Admin rights need a passkey, end to end: server.js with ADMIN_PASSKEY_REQUIRED=on
 * against a real Postgres (PG_TEST_URL, or OV_E2E_DOCKER=1; see tests/helpers/e2eServer.js).
 *
 *   1. an account adds a passkey while it has no admin role (as today)
 *   2. it is granted the admin role: a password sign-in is locked (/api/me says
 *      adminLocked and hasPasskey; an admin route answers 403)
 *   3. a passkey sign-in proves the session: the same account, unlocked, gets the route
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { SKIP, bootServer, api, provisionDatabase } from './helpers/e2eServer.js'
import { softAuthenticator } from './helpers/softAuthenticator.js'

const PIN_SECRET = randomBytes(32).toString('base64url')
const APP = 'https://app.openvolley.app'
const PW = 'correct-horse-battery'

describe('admin rights need a passkey (server.js, ADMIN_PASSKEY_REQUIRED=on)', { skip: SKIP }, () => {
  let db, srv, sql
  let ipSeq = 1
  const nextIp = () => `198.51.100.${ipSeq++}`
  const headers = () => ({ 'cf-connecting-ip': nextIp() })

  before(async () => {
    db = await provisionDatabase()
    sql = new pg.Client({ connectionString: db.url })
    await sql.connect()
    srv = await bootServer({
      DATABASE_URL: db.url,
      TRUST_PROXY: 'cloudflare',
      TRUST_PROXY_FROM: '127.0.0.1/32,::1/128',
      OV_PIN_SECRET: PIN_SECRET,
      ADMIN_PASSKEY_REQUIRED: 'on'
    })
  })
  after(async () => {
    await sql?.end().catch(() => {})
    await srv?.stop()
    await db?.drop()
  })

  async function signIn(email) {
    for (let attempt = 0; attempt < 10; attempt++) {
      const r = await api(srv.base, '/api/auth/sign-in', { headers: headers(), body: { email, password: PW } })
      if (!(r.status === 503 && r.json?.error?.code === 'auth_busy')) {
        assert.equal(r.status, 200, r.text)
        return r.json.data.session.access_token
      }
      await new Promise((res) => setTimeout(res, 1100))
    }
    assert.fail('sign-in kept answering auth_busy')
  }
  const me = (token) => api(srv.base, '/api/me', { method: 'GET', token, headers: headers() })
  const clubs = (token) => api(srv.base, '/api/admin/clubs', { method: 'GET', token, headers: headers() })

  it('an admin is locked on a password sign-in until a passkey signs in; then the same routes open', async () => {
    const email = `tomo-${randomBytes(3).toString('hex')}@example.ch`
    const up = await api(srv.base, '/api/auth/sign-up', { headers: headers(), body: { email, password: PW, metadata: { first_name: 'Tomo', last_name: 'Test' } } })
    assert.equal(up.status, 200, up.text)
    const userId = up.json.data.user.id

    // 1. a passkey while the account has no admin role (the rule starts with the role)
    const device = softAuthenticator()
    const token0 = await signIn(email)
    const opts = await api(srv.base, '/api/auth/passkey/register-options', { token: token0, body: { password: PW }, headers: headers() })
    assert.equal(opts.status, 200, opts.text)
    const reg = await api(srv.base, '/api/auth/passkey/register', {
      token: token0, headers: headers(), body: { challengeId: opts.json.data.challengeId, response: device.create(opts.json.data.options, APP) }
    })
    assert.equal(reg.status, 200, reg.text)

    // 2. granted the admin role
    const granted = await sql.query(`UPDATE public.profiles SET roles = ARRAY['admin']::text[] WHERE user_id = $1`, [userId])
    assert.equal(granted.rowCount, 1)
    const locked = await signIn(email)
    const m1 = await me(locked)
    assert.equal(m1.status, 200, m1.text)
    assert.equal(m1.json.data.adminLocked, true)
    assert.equal(m1.json.data.hasPasskey, true)
    assert.equal(m1.json.data.isAdmin, false)
    assert.deepEqual(m1.json.data.roles, [])
    assert.equal((await clubs(locked)).status, 403)

    // 3. a passkey sign-in proves its session
    const o = await api(srv.base, '/api/auth/passkey/login-options', { body: {}, headers: headers() })
    assert.equal(o.status, 200, o.text)
    const byKey = await api(srv.base, '/api/auth/passkey/login', {
      headers: headers(), body: { challengeId: o.json.data.challengeId, response: device.get(o.json.data.options, APP) }
    })
    assert.equal(byKey.status, 200, byKey.text)
    const proofed = byKey.json.data.session.access_token
    const m2 = await me(proofed)
    assert.equal(m2.json.data.adminLocked, false)
    assert.equal(m2.json.data.isAdmin, true)
    assert.equal((await clubs(proofed)).status, 200)
    // the password session stays locked next to it
    assert.equal((await clubs(locked)).status, 403)
  })
})
