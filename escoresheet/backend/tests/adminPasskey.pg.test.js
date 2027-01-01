/**
 * Admin rights need a passkey (ADMIN_PASSKEY_REQUIRED, db/072) against Postgres,
 * through lib/auth.js: the proof on the session (sign-in with a passkey, reauth,
 * the manager handover), the rules for adding a passkey (a proven session, or
 * the mailed one-time code with no passkey yet), the way the password-only
 * actions (change-password, passkey removal) leave an admin, the switch off,
 * and a database without the column.
 *
 *   PG_TEST_URL=postgres://... npm test   (skipped without it)
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAuth } from '../lib/auth.js'
import { createDatabase, testSchemaSql } from './helpers/pgTestDb.js'
import { softAuthenticator } from './helpers/softAuthenticator.js'

const BACKEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PG_TEST_URL = process.env.PG_TEST_URL
const APP = 'https://app.openvolley.app'
const PW = 'pw-correct-horse-1'
const PW_NEW = 'pw-new-correct-horse-2'

describe('admin rights need a passkey (Postgres)', { skip: PG_TEST_URL ? false : 'PG_TEST_URL not set' }, () => {
  let pg, admin, pool
  const dbName = `ov_admin_passkey_${process.pid}_${Date.now()}`
  const silent = { log() {}, warn: (...a) => process.env.DEBUG_ADMIN_PASSKEY && console.error(...a), error: (...a) => process.env.DEBUG_ADMIN_PASSKEY && console.error(...a) }
  let ipSeq = 0
  const ctx = () => ({ ip: `10.7.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`, headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15' } })
  const sent = []
  const mailer = { enabled: true, async send(kind, msg) { sent.push({ kind, ...msg }); return { sent: true } } }
  /** A fresh auth (its own limiters, so each test starts with its budgets) with the switch on or off. */
  const makeAuth = (adminPasskeyRequired) => createAuth({ pool, logger: silent, mailer, limits: { signInGlobal: false }, adminPasskeyRequired })

  async function account(name, roles = []) {
    const email = `${name}-${randomBytes(3).toString('hex')}@example.ch`
    const { rows } = await pool.query(
      `INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_user_meta_data)
       VALUES (gen_random_uuid(), $1, crypt($2, gen_salt('bf', 10)), now(), '{}'::jsonb) RETURNING id`,
      [email, PW]
    )
    await pool.query(`INSERT INTO public.profiles (user_id, first_name, last_name, roles) VALUES ($1, 'Test', 'Account', $2::text[])`, [rows[0].id, roles])
    return { id: rows[0].id, email }
  }
  async function signIn(auth, email, password = PW) {
    const r = await auth.handleAuthRequest('sign-in', { email, password }, ctx())
    assert.equal(r.status, 200, JSON.stringify(r.body))
    return r.body.data.session.access_token
  }
  async function passkeyLogin(auth, device) {
    const o = await auth.handleAuthRequest('passkey/login-options', {}, ctx())
    const r = await auth.handleAuthRequest('passkey/login', { challengeId: o.body.data.challengeId, response: device.get(o.body.data.options, APP) }, ctx())
    assert.equal(r.status, 200, JSON.stringify(r.body))
    return r.body.data.session.access_token
  }
  /** Adds a key with the password (the rules of the switch as the auth instance has them). */
  async function addKey(auth, token, device, extra = {}) {
    const opts = await auth.handleAuthRequest('passkey/register-options', { access_token: token, password: PW, ...extra }, ctx())
    assert.equal(opts.status, 200, JSON.stringify(opts.body))
    const reg = await auth.handleAuthRequest('passkey/register', {
      access_token: token, challengeId: opts.body.data.challengeId, response: device.create(opts.body.data.options, APP)
    }, ctx())
    assert.equal(reg.status, 200, JSON.stringify(reg.body))
    return reg.body.data.passkey
  }
  const proven = async (auth, token) => (await auth.verifyAccessToken(token)).user.passkeyProven
  /** The code mailed to this address by the last setup-code request. */
  async function mailedCode(auth, email) {
    await auth.settle()
    const mails = sent.filter((m) => m.kind === 'passkey_code' && m.to === email)
    assert.ok(mails.length, 'the code is mailed')
    return mails[mails.length - 1].vars.code
  }
  const wrongCodeOf = (code) => String((Number(code) + 1) % 1000000).padStart(6, '0')

  before(async () => {
    pg = (await import('pg')).default
    admin = new pg.Client({ connectionString: PG_TEST_URL })
    await admin.connect()
    await createDatabase(admin, dbName)
    const u = new URL(PG_TEST_URL)
    u.pathname = '/' + dbName
    pool = new pg.Pool({ connectionString: u.toString(), max: 5 })
    pool.on('connect', (client) => client.on('error', () => {}))
    pool.on('error', () => {})
    await pool.query(testSchemaSql())
    for (const f of ['002_app_sessions.sql', '010_auth_tokens.sql', '022_passkeys.sql', '071_manager_handover.sql', '072_admin_passkey.sql']) {
      await pool.query(await readFile(path.join(BACKEND, 'db', f), 'utf8')) // idempotent
    }
  })
  after(async () => {
    await pool?.end()
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`)
      await admin.end()
    }
  })

  describe('the proof on the session', () => {
    it('a passkey sign-in proves its session; a password sign-in does not; both at once differ', async () => {
      const legacy = makeAuth(false)
      const auth = makeAuth(true)
      const anna = await account('anna', ['admin'])
      const device = softAuthenticator()
      const first = await signIn(legacy, anna.email)
      await addKey(legacy, first, device)
      const byPassword = await signIn(auth, anna.email)
      const byKey = await passkeyLogin(auth, device)
      assert.equal(await proven(auth, byPassword), false)
      assert.equal(await proven(auth, byKey), true)
      assert.equal(await proven(auth, byPassword), false, 'the other session is not changed')
    })

    it('reauth: a passkey answer proves the session, the password does not', async () => {
      const legacy = makeAuth(false)
      const auth = makeAuth(true)
      const ben = await account('ben', ['admin'])
      const device = softAuthenticator()
      await addKey(legacy, await signIn(legacy, ben.email), device)
      const token = await signIn(auth, ben.email)
      const byPassword = await auth.handleAuthRequest('reauth', { access_token: token, password: PW }, ctx())
      assert.equal(byPassword.status, 200, JSON.stringify(byPassword.body))
      assert.equal(await proven(auth, token), false, 'the password confirms the action, it is no proof')
      const o = await auth.handleAuthRequest('passkey/login-options', {}, ctx())
      const byKey = await auth.handleAuthRequest('reauth', {
        access_token: token, passkey: { challengeId: o.body.data.challengeId, response: device.get(o.body.data.options, APP) }
      }, ctx())
      assert.equal(byKey.status, 200, JSON.stringify(byKey.body))
      assert.equal(await proven(auth, token), true)
    })

    it('the manager handover copies the proof: from a proven session the Manager session is proven, from a locked one it is not', async () => {
      const legacy = makeAuth(false)
      const auth = makeAuth(true)
      const cora = await account('cora', ['admin'])
      const device = softAuthenticator()
      await addKey(legacy, await signIn(legacy, cora.email), device)
      const handover = async (token) => {
        const h = await auth.handleAuthRequest('manager-handover', { access_token: token }, ctx())
        assert.equal(h.status, 200, JSON.stringify(h.body))
        const e = await auth.handleAuthRequest('manager-handover/exchange', { token: h.body.data.token }, ctx())
        assert.equal(e.status, 200, JSON.stringify(e.body))
        return e.body.data.session.access_token
      }
      assert.equal(await proven(auth, await handover(await passkeyLogin(auth, device))), true)
      assert.equal(await proven(auth, await handover(await signIn(auth, cora.email))), false)
    })
  })

  describe('adding a passkey as an admin (switch on)', () => {
    it('an admin with a passkey adds another one only on a proven session', async () => {
      const legacy = makeAuth(false)
      const auth = makeAuth(true)
      const dora = await account('dora', ['super_admin'])
      const device = softAuthenticator()
      await addKey(legacy, await signIn(legacy, dora.email), device)
      const locked = await signIn(auth, dora.email)
      const refused = await auth.handleAuthRequest('passkey/register-options', { access_token: locked, password: PW }, ctx())
      assert.equal(refused.status, 403)
      assert.equal(refused.body.data ?? refused.body.error?.code ?? refused.body.code, 'passkey_proof_required')
      const proofed = await passkeyLogin(auth, device)
      const o = await auth.handleAuthRequest('passkey/register-options', { access_token: proofed, password: PW }, ctx())
      assert.equal(o.status, 200, JSON.stringify(o.body))
    })

    it('an admin with no passkey gets the mailed code: none, a wrong one, the right one once, then never again', async () => {
      const auth = makeAuth(true)
      const erik = await account('erik', ['admin'])
      const token = await signIn(auth, erik.email)
      const none = await auth.handleAuthRequest('passkey/register-options', { access_token: token, password: PW }, ctx())
      assert.equal(none.status, 401)
      assert.equal(none.body.error?.code ?? none.body.code, 'passkey_code_invalid')
      const asked = await auth.handleAuthRequest('passkey/setup-code', { access_token: token, password: PW }, ctx())
      assert.equal(asked.status, 200, JSON.stringify(asked.body))
      const code = await mailedCode(auth, erik.email)
      assert.match(code, /^[0-9]{6}$/)
      const wrong = await auth.handleAuthRequest('passkey/register-options', { access_token: token, password: PW, code: wrongCodeOf(code) }, ctx())
      assert.equal(wrong.status, 401)
      const right = await auth.handleAuthRequest('passkey/register-options', { access_token: token, password: PW, code }, ctx())
      assert.equal(right.status, 200, JSON.stringify(right.body))
      const reused = await auth.handleAuthRequest('passkey/register-options', { access_token: token, password: PW, code }, ctx())
      assert.equal(reused.status, 401, 'a used code is spent')
    })

    it('a code lives 10 minutes: an expired one is refused', async () => {
      const auth = makeAuth(true)
      const finn = await account('finn', ['admin'])
      const token = await signIn(auth, finn.email)
      await auth.handleAuthRequest('passkey/setup-code', { access_token: token, password: PW }, ctx())
      const code = await mailedCode(auth, finn.email)
      await pool.query(`UPDATE auth.app_tokens SET created_at = now() - interval '20 minutes', expires_at = now() - interval '1 second' WHERE user_id = $1 AND purpose = 'passkey_code'`, [finn.id])
      const late = await auth.handleAuthRequest('passkey/register-options', { access_token: token, password: PW, code }, ctx())
      assert.equal(late.status, 401)
    })

    it('few tries: after five tries of the code the account waits', async () => {
      const auth = makeAuth(true)
      const gina = await account('gina', ['admin'])
      const token = await signIn(auth, gina.email)
      await auth.handleAuthRequest('passkey/setup-code', { access_token: token, password: PW }, ctx())
      const code = await mailedCode(auth, gina.email)
      for (let i = 0; i < 5; i++) {
        const r = await auth.handleAuthRequest('passkey/register-options', { access_token: token, password: PW, code: wrongCodeOf(code) }, ctx())
        assert.equal(r.status, 401)
      }
      const blocked = await auth.handleAuthRequest('passkey/register-options', { access_token: token, password: PW, code }, ctx())
      assert.equal(blocked.status, 429, 'the right code is refused for now too')
    })

    it('an admin whose passkey does not work on this device adds one there with the mailed code', async () => {
      const legacy = makeAuth(false)
      const auth = makeAuth(true)
      const jana = await account('jana', ['admin'])
      const broken = softAuthenticator()
      await addKey(legacy, await signIn(legacy, jana.email), broken)
      const token = await signIn(auth, jana.email)
      const asked = await auth.handleAuthRequest('passkey/setup-code', { access_token: token, password: PW }, ctx())
      assert.equal(asked.status, 200, JSON.stringify(asked.body))
      const code = await mailedCode(auth, jana.email)
      const wrong = await auth.handleAuthRequest('passkey/register-options', { access_token: token, password: PW, code: wrongCodeOf(code) }, ctx())
      assert.equal(wrong.status, 401)
      const right = await auth.handleAuthRequest('passkey/register-options', { access_token: token, password: PW, code }, ctx())
      assert.equal(right.status, 200, JSON.stringify(right.body))
      assert.deepEqual(right.body.data.options.excludeCredentials, [], 'the store that holds the broken key may replace it')
      const phone = softAuthenticator()
      const reg = await auth.handleAuthRequest('passkey/register', {
        access_token: token, challengeId: right.body.data.challengeId, response: phone.create(right.body.data.options, APP)
      }, ctx())
      assert.equal(reg.status, 200, JSON.stringify(reg.body))
      assert.equal(await proven(auth, token), true)
      assert.equal(await proven(auth, await passkeyLogin(auth, phone)), true)
      assert.equal(await proven(auth, await passkeyLogin(auth, broken)), true, 'the other passkey stays')
    })

    it('the code is only for an admin on a locked session: a scorer, a proven session, a wrong password are refused', async () => {
      const legacy = makeAuth(false)
      const auth = makeAuth(true)
      const sam = await account('sam', ['scorer'])
      const tamara = await account('tamara', ['admin'])
      const device = softAuthenticator()
      await addKey(legacy, await signIn(legacy, tamara.email), device)
      const scorer = await auth.handleAuthRequest('passkey/setup-code', { access_token: await signIn(auth, sam.email), password: PW }, ctx())
      assert.equal(scorer.status, 400)
      assert.equal(scorer.body.error?.code ?? scorer.body.code, 'code_not_needed')
      const keyed = await auth.handleAuthRequest('passkey/setup-code', { access_token: await passkeyLogin(auth, device), password: PW }, ctx())
      assert.equal(keyed.status, 400)
      const adminWithKey = await signIn(auth, tamara.email)
      const badPw = await auth.handleAuthRequest('passkey/setup-code', { access_token: adminWithKey, password: 'not-the-password' }, ctx())
      assert.equal(badPw.status, 401)
    })

    it('a passkey added with the code proves the session', async () => {
      const auth = makeAuth(true)
      const hana = await account('hana', ['admin'])
      const token = await signIn(auth, hana.email)
      await auth.handleAuthRequest('passkey/setup-code', { access_token: token, password: PW }, ctx())
      const code = await mailedCode(auth, hana.email)
      await addKey(auth, token, softAuthenticator(), { code })
      assert.equal(await proven(auth, token), true)
    })

    it('change-password removes the passkeys: the new session needs the code again', async () => {
      const legacy = makeAuth(false)
      const auth = makeAuth(true)
      const ivo = await account('ivo', ['admin'])
      const device = softAuthenticator()
      await addKey(legacy, await signIn(legacy, ivo.email), device)
      const proofed = await passkeyLogin(auth, device)
      const changed = await auth.handleAuthRequest('change-password', { access_token: proofed, password: PW, new_password: PW_NEW }, ctx())
      assert.equal(changed.status, 200, JSON.stringify(changed.body))
      const fresh = changed.body.data.session.access_token
      assert.equal(await proven(auth, fresh), false)
      const again = await auth.handleAuthRequest('passkey/register-options', { access_token: fresh, password: PW_NEW }, ctx())
      assert.equal(again.status, 401)
      assert.equal(again.body.error?.code ?? again.body.code, 'passkey_code_invalid')
    })

    it('removing the last passkey with the password alone leaves the mailed code as the way back, not the password', async () => {
      const legacy = makeAuth(false)
      const auth = makeAuth(true)
      const jana = await account('jana', ['admin'])
      const device = softAuthenticator()
      const key = await addKey(legacy, await signIn(legacy, jana.email), device)
      const token = await passkeyLogin(auth, device)
      const removed = await auth.handleAuthRequest('passkey/delete', { access_token: token, id: key.id, password: PW }, ctx())
      assert.equal(removed.status, 200, JSON.stringify(removed.body))
      const again = await auth.handleAuthRequest('passkey/register-options', { access_token: token, password: PW }, ctx())
      assert.equal(again.status, 401)
      assert.equal(again.body.error?.code ?? again.body.code, 'passkey_code_invalid')
    })

    it('a scorer is not asked for a proof: adding a passkey stays as it was', async () => {
      const auth = makeAuth(true)
      const kurt = await account('kurt', ['scorer'])
      const token = await signIn(auth, kurt.email)
      await addKey(auth, token, softAuthenticator())
      assert.equal(await proven(auth, token), true)
    })
  })

  describe('the switch off: today', () => {
    it('the password alone adds a passkey, for an admin with none and with one', async () => {
      const legacy = makeAuth(false)
      const lea = await account('lea', ['admin'])
      const token = await signIn(legacy, lea.email)
      await addKey(legacy, token, softAuthenticator())
      await addKey(legacy, token, softAuthenticator())
    })
    it('the sessions still record the proof', async () => {
      const legacy = makeAuth(false)
      const mia = await account('mia', ['admin'])
      const device = softAuthenticator()
      await addKey(legacy, await signIn(legacy, mia.email), device)
      assert.equal(await proven(legacy, await passkeyLogin(legacy, device)), true)
    })
  })

  describe('a database without the column', () => {
    before(async () => {
      await pool.query('ALTER TABLE auth.app_sessions DROP COLUMN IF EXISTS passkey_at')
    })
    after(async () => {
      await pool.query('ALTER TABLE auth.app_sessions ADD COLUMN IF NOT EXISTS passkey_at timestamptz')
    })
    it('sign-in and the passkey still work; no session is proven (fail closed)', async () => {
      const legacy = makeAuth(false)
      const noc = await account('noc', ['admin'])
      const device = softAuthenticator()
      await addKey(legacy, await signIn(legacy, noc.email), device)
      const auth = makeAuth(true)
      const byKey = await passkeyLogin(auth, device)
      const byPassword = await signIn(auth, noc.email)
      assert.equal(await proven(auth, byKey), false)
      assert.equal(await proven(auth, byPassword), false)
    })
  })
})
