/**
 * Tests for lib/auth.js.
 *
 * Unit tests (counters, token helpers, failure handling) always run.
 * The Postgres-backed suite runs only when PG_TEST_URL is set; it creates a
 * throwaway database next to the one in the URL, loads
 * tests/fixtures/synthetic_schema.sql + db/002_app_sessions.sql, and drops it
 * at the end. PG_TEST_URL needs a role that may CREATE DATABASE.
 *
 *   docker run -d --rm --name ov-test-auth -e POSTGRES_PASSWORD=test -p 127.0.0.1:0:5432 postgres:17-alpine
 *   PORT=$(docker port ov-test-auth 5432/tcp | head -1 | cut -d: -f2)
 *   PG_TEST_URL=postgres://postgres:test@127.0.0.1:$PORT/postgres npm test
 *   docker stop ov-test-auth
 */

import { describe, it, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import bcryptjs from 'bcryptjs'
import { createDatabase, testSchemaSql } from './helpers/pgTestDb.js'
import {
  createAuth, createRateLimiter, createLockout, createConcurrencyGate, ipBucketKey,
  sendAuthResult, hashToken, generateToken, isWellFormedToken, AUTH_ACTIONS
} from '../lib/auth.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BACKEND = path.resolve(HERE, '..')
const PG_TEST_URL = process.env.PG_TEST_URL
const silent = { error() {}, warn() {}, log() {} }
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

// Shape of a pre-migration Supabase JWT (header.payload.signature); not a real token.
const FAKE_SUPABASE_JWT = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJ4In0', 'c2ln'].join('.')

// Generated with Python's bcrypt 4.2 (an implementation independent of bcryptjs).
const PY_2B_PASSWORD = 'old-supabase-pw'
const PY_2B_HASH = '$2b$10$K2WRqFYWaZt0EwftvRmNcez7AOgzMxXzcKTTRc80mAIxg1FLEj14.'

function fakeRes() {
  return {
    status: null, headers: null, body: null,
    writeHead(s, h) { this.status = s; this.headers = h },
    end(b) { this.body = b ? JSON.parse(b) : null }
  }
}

// ---------------------------------------------------------------------------
// Unit tests (no database)
// ---------------------------------------------------------------------------

describe('auth counters', () => {
  it('rate limiter counts per key and window', () => {
    let t = 0
    const l = createRateLimiter({ max: 2, windowMs: 1000, now: () => t })
    assert.equal(l.hit('a').limited, false)
    assert.equal(l.hit('a').limited, false)
    const third = l.hit('a')
    assert.equal(third.limited, true)
    assert.equal(third.retryAfterSec, 1)
    assert.equal(l.hit('b').limited, false, 'keys are independent')
    t = 1000
    assert.equal(l.hit('a').limited, false, 'new window')
    t = 5000
    l.sweep()
    assert.equal(l.size, 0)
  })

  it('lockout locks after maxFailures and unlocks after lockMs', () => {
    let t = 0
    const lo = createLockout({ maxFailures: 3, windowMs: 10_000, lockMs: 60_000, now: () => t })
    lo.fail('x'); lo.fail('x')
    assert.equal(lo.check('x').locked, false)
    assert.equal(lo.fail('x').locked, true)
    t = 30_000
    const c = lo.check('x')
    assert.equal(c.locked, true)
    assert.equal(c.retryAfterSec, 30)
    t = 60_000
    assert.equal(lo.check('x').locked, false)
  })

  it('lockout.begin counts in-flight attempts towards the limit', () => {
    let t = 0
    const lo = createLockout({ maxFailures: 3, windowMs: 10_000, lockMs: 60_000, now: () => t })
    const a = lo.begin('x'); const b = lo.begin('x'); const c = lo.begin('x')
    assert.deepEqual([a.locked, b.locked, c.locked], [false, false, false])
    const d = lo.begin('x')
    assert.equal(d.locked, true, 'a fourth parallel attempt is refused before any failure is recorded')
    assert.ok(d.retryAfterSec > 0)
    lo.fail('x'); a.release()
    a.release() // idempotent
    assert.equal(lo.check('x').inFlight, 2)
    assert.equal(lo.begin('x').locked, true, '1 failure + 2 in flight = 3')
    b.release(); c.release()
    assert.equal(lo.check('x').inFlight, 0)
    const e = lo.begin('x')
    assert.equal(e.locked, false)
    e.release()
  })

  it('lockout failures outside the window do not add up', () => {
    let t = 0
    const lo = createLockout({ maxFailures: 2, windowMs: 1000, lockMs: 1000, now: () => t })
    lo.fail('x')
    t = 1500
    assert.equal(lo.fail('x').locked, false)
    lo.succeed('x')
    assert.equal(lo.check('x').failures, 0)
  })
})

describe('concurrency gate', () => {
  // The gate's wait timer is unref()'d (it must never hold the backend open). On
  // Node 22 a test that only waits for that timer lets the event loop end, and the
  // runner cancels this file's remaining tests; keep the loop alive meanwhile.
  let keepAlive
  beforeEach(() => { keepAlive = setInterval(() => {}, 1000) })
  afterEach(() => clearInterval(keepAlive))

  it('runs at most maxConcurrent jobs, queues maxQueue, rejects the rest at once', async () => {
    const gate = createConcurrencyGate({ maxConcurrent: 2, maxQueue: 3 })
    let running = 0
    let most = 0
    const job = () => gate.run(async () => {
      running++; most = Math.max(most, running)
      await sleep(20)
      running--
      return 'done'
    })
    const settled = await Promise.allSettled(Array.from({ length: 8 }, job))
    const ok = settled.filter(r => r.status === 'fulfilled')
    const busy = settled.filter(r => r.status === 'rejected')
    assert.equal(ok.length, 5)
    assert.equal(busy.length, 3)
    for (const b of busy) assert.equal(b.reason.code, 'AUTH_BUSY')
    assert.equal(most, 2)
    assert.equal(gate.peak, 2)
    assert.equal(gate.active, 0)
    assert.equal(gate.queued, 0)
    // A throwing job frees its slot.
    await assert.rejects(gate.run(async () => { throw new Error('boom') }), /boom/)
    assert.equal(gate.active, 0)
    assert.equal(await job(), 'done')
  })

  it('maxWaitMs: a job queued that long rejects AUTH_BUSY and leaves the queue', async () => {
    const gate = createConcurrencyGate({ maxConcurrent: 1, maxQueue: 5, maxWaitMs: 30 })
    let release
    const slow = gate.run(() => new Promise((resolve) => { release = resolve }))
    const waited = gate.run(async () => 'never')
    assert.equal(gate.queued, 1)
    await assert.rejects(waited, (err) => err.code === 'AUTH_BUSY')
    assert.equal(gate.queued, 0)
    release('slow')
    assert.equal(await slow, 'slow')
    assert.equal(gate.active, 0)
    // a queued job that gets its slot in time runs
    let release2
    const first = gate.run(() => new Promise((resolve) => { release2 = resolve }))
    const second = gate.run(async () => 'ran')
    setTimeout(() => release2('first'), 5)
    assert.deepEqual(await Promise.all([first, second]), ['first', 'ran'])
    assert.equal(gate.active, 0)
  })

  it('a job whose caller left while it waited is not run; the slot goes on', async () => {
    const gate = createConcurrencyGate({ maxConcurrent: 1, maxQueue: 5 })
    let release
    const slow = gate.run(() => new Promise((resolve) => { release = resolve }))
    let gone = false
    let ran = false
    const left = gate.run(async () => { ran = true }, { abandoned: () => gone })
    const next = gate.run(async () => 'next')
    gone = true
    release()
    await slow
    await assert.rejects(left, (err) => err.code === 'GATE_ABANDONED')
    assert.equal(ran, false)
    assert.equal(await next, 'next')
    assert.equal(gate.active, 0)
    assert.equal(gate.queued, 0)
  })
})

describe('ipBucketKey', () => {
  it('keys IPv6 on the /64 and leaves IPv4 alone', () => {
    assert.equal(ipBucketKey('203.0.113.7'), '203.0.113.7')
    assert.equal(ipBucketKey('::ffff:203.0.113.7'), '203.0.113.7')
    assert.equal(ipBucketKey('::ffff:cb00:7107'), '203.0.113.7')
    assert.equal(ipBucketKey('2001:db8:1:2::1'), '2001:db8:1:2::/64')
    assert.equal(ipBucketKey('2001:0db8:0001:0002:ffff:eeee:dddd:cccc'), '2001:db8:1:2::/64')
    assert.equal(ipBucketKey('[2001:db8:1:2::abcd]'), '2001:db8:1:2::/64')
    assert.equal(ipBucketKey('fe80::1%eth0'), 'fe80:0:0:0::/64')
    assert.equal(ipBucketKey('2001:db8::'), '2001:db8:0:0::/64')
    assert.equal(ipBucketKey('::1'), '0:0:0:0::/64')
    assert.notEqual(ipBucketKey('2001:db8:1:2::1'), ipBucketKey('2001:db8:1:3::1'))
    assert.equal(ipBucketKey('unknown'), 'unknown')
    assert.equal(ipBucketKey(undefined), 'unknown')
  })
})

describe('auth token helpers', () => {
  it('generates 43-char base64url tokens and hashes them with SHA-256', () => {
    const t = generateToken()
    assert.ok(isWellFormedToken(t))
    assert.notEqual(generateToken(), t)
    assert.equal(hashToken(t).length, 32)
    assert.deepEqual(hashToken(t), hashToken(t))
  })

  it('rejects JWT-shaped and junk tokens without a lookup', () => {
    assert.equal(isWellFormedToken(FAKE_SUPABASE_JWT), false)
    assert.equal(isWellFormedToken(''), false)
    assert.equal(isWellFormedToken(null), false)
    assert.equal(isWellFormedToken('a'.repeat(44)), false)
  })

  it('lists the supported actions', () => {
    assert.deepEqual([...AUTH_ACTIONS].sort(), [
      'change-password', 'confirm-email', 'delete-account', 'get-user',
      'manager-handover', 'manager-handover/exchange', 'manager-handover/peek',
      'passkey/delete', 'passkey/list', 'passkey/login', 'passkey/login-options', 'passkey/register', 'passkey/register-options', 'passkey/setup-code',
      'profile', 'reauth', 'resend-confirmation',
      'reset-password', 'reset-password/confirm', 'reset-password/details', 'session/list', 'sign-in', 'sign-out', 'sign-out-everywhere', 'sign-up', 'update-user'
    ])
  })
})

describe('auth without a working database', () => {
  const brokenPool = {
    query: async () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) },
    connect: async () => { throw new Error('connect ECONNREFUSED') }
  }
  const auth = createAuth({ pool: brokenPool, logger: silent, contactEmail: 'owner@example.ch' })

  it('get-user returns 503 auth_unavailable, never 401', async () => {
    const r = await auth.handleAuthRequest('get-user', { access_token: generateToken() }, { ip: '1.1.1.1' })
    assert.equal(r.status, 503)
    assert.equal(r.body.error.code, 'auth_unavailable')
  })

  it('verifyToken throws and requireUser answers 503', async () => {
    const req = { headers: { authorization: `Bearer ${generateToken()}` } }
    await assert.rejects(() => auth.verifyToken(req))
    const res = fakeRes()
    assert.equal(await auth.requireUser(req, res), null)
    assert.equal(res.status, 503)
  })

  it('malformed tokens are 401 invalid_token without touching the database', async () => {
    const r = await auth.handleAuthRequest('get-user', { access_token: FAKE_SUPABASE_JWT }, { ip: '1.1.1.1' })
    assert.equal(r.status, 401)
    assert.equal(r.body.error.code, 'invalid_token')
    const res = fakeRes()
    await auth.requireUser({ headers: { authorization: `Bearer ${FAKE_SUPABASE_JWT}` } }, res)
    assert.equal(res.status, 401)
    assert.equal(res.body.error.code, 'invalid_token')
  })

  it('missing token is 401 missing_token', async () => {
    const res = fakeRes()
    assert.equal(await auth.requireUser({ headers: {} }, res), null)
    assert.equal(res.status, 401)
    assert.equal(res.body.error.code, 'missing_token')
    assert.equal(await auth.verifyToken({ headers: {} }), null)
  })

  it('update-user is 501 and reset-password is temporarily unavailable', async () => {
    const u = await auth.handleAuthRequest('update-user', { email: 'x@y.ch' }, { ip: '1.1.1.1' })
    assert.equal(u.status, 501)
    assert.match(u.body.error.message, /not available/i)
    const r = await auth.handleAuthRequest('reset-password', { email: 'x@y.ch' }, { ip: '1.1.1.1' })
    assert.equal(r.status, 503)
    assert.match(r.body.error.message, /temporarily unavailable.*Contact owner@example\.ch/)
    const n = await auth.handleAuthRequest('nope', {}, { ip: '1.1.1.1' })
    assert.equal(n.status, 404)
  })

  it('the contact email defaults to CONTACT_EMAIL, then the server.js fallback', async () => {
    const saved = process.env.CONTACT_EMAIL
    try {
      process.env.CONTACT_EMAIL = 'env-contact@example.ch'
      const a = createAuth({ pool: brokenPool, logger: silent })
      assert.equal(a.config.contactEmail, 'env-contact@example.ch')
      delete process.env.CONTACT_EMAIL
      const b = createAuth({ pool: brokenPool, logger: silent })
      assert.equal(b.config.contactEmail, 'support@openvolley.app')
      const r = await b.handleAuthRequest('reset-password', {}, { ip: '1.1.1.1' })
      assert.match(r.body.error.message, /support@openvolley\.app/)
    } finally {
      if (saved === undefined) delete process.env.CONTACT_EMAIL
      else process.env.CONTACT_EMAIL = saved
    }
  })

  it('sendAuthResult writes JSON with no-store and extra headers', () => {
    const res = fakeRes()
    sendAuthResult(res, { status: 429, headers: { 'Retry-After': '9' }, body: { data: null, error: { message: 'x' } } })
    assert.equal(res.status, 429)
    assert.equal(res.headers['Cache-Control'], 'no-store')
    assert.equal(res.headers['Retry-After'], '9')
  })
})

// ---------------------------------------------------------------------------
// Postgres-backed suite
// ---------------------------------------------------------------------------

describe('auth against Postgres', { skip: PG_TEST_URL ? false : 'PG_TEST_URL not set' }, () => {
  let pg, admin, pool, dbUrl
  const dbName = `ov_auth_test_${process.pid}_${Date.now()}`
  let ipSeq = 0
  const nextIp = () => `10.0.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`
  // a fresh /24 each time (the sign-up budget per network, signUpNet)
  let netSeq = 0
  const nextNet = () => `10.${100 + Math.floor(++netSeq / 250)}.${netSeq % 250}.1`

  // The global sign-in bucket (5/s) is off by default here because tests sign
  // in back to back; one test below checks it explicitly.
  const makeAuth = (opts = {}) => createAuth({
    pool, logger: silent, ...opts, limits: { signInGlobal: false, ...(opts.limits || {}) }
  })

  async function insertUser(email, password, { hashSql = "crypt($3, gen_salt('bf', 10))", meta = {}, confirmed = true } = {}) {
    const { rows } = await pool.query(
      `INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_user_meta_data)
       VALUES (gen_random_uuid(), $1, ${hashSql}, ${confirmed ? 'now()' : 'NULL'}, $2::jsonb)
       RETURNING id, encrypted_password`,
      password === undefined ? [email, JSON.stringify(meta)] : [email, JSON.stringify(meta), password]
    )
    return rows[0]
  }

  async function signIn(auth, email, password, ip = nextIp()) {
    return auth.handleAuthRequest('sign-in', { email, password }, { ip })
  }

  async function sessionRows(userId) {
    const { rows } = await pool.query(
      `SELECT token_hash, extract(epoch FROM expires_at)::bigint AS exp,
              extract(epoch FROM created_at)::bigint AS created
         FROM auth.app_sessions WHERE user_id = $1`, [userId])
    return rows
  }

  before(async () => {
    pg = (await import('pg')).default
    admin = new pg.Client({ connectionString: PG_TEST_URL })
    await admin.connect()
    await createDatabase(admin, dbName)
    const u = new URL(PG_TEST_URL)
    u.pathname = '/' + dbName
    dbUrl = u.toString()
    pool = new pg.Pool({ connectionString: dbUrl, max: 5 })
    // pool.end() resolves before every client socket has closed, so the final
    // DROP DATABASE ... WITH (FORCE) can still terminate one ("terminating
    // connection due to administrator command"). That error must not become an
    // uncaught exception of whichever test created the client.
    pool.on('connect', (client) => client.on('error', () => {}))
    // pg-pool re-emits an idle client's error on the pool itself, which throws
    // when the pool has no 'error' listener (CI run 37452520361).
    pool.on('error', () => {})
    await pool.query(testSchemaSql())
    const migration = await readFile(path.join(BACKEND, 'db/002_app_sessions.sql'), 'utf8')
    await pool.query(migration)
    await pool.query(migration) // idempotent
  })

  after(async () => {
    await pool?.end()
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`)
      await admin.end()
    }
  })

  describe('sign-in with migrated Supabase hashes', () => {
    it('accepts a $2a$10$ hash made by another bcrypt implementation (pgcrypto)', async () => {
      const u = await insertUser('Old.User@Example.ch', 'hunter22')
      assert.match(u.encrypted_password, /^\$2a\$10\$/)
      const auth = makeAuth()
      const r = await signIn(auth, '  old.user@EXAMPLE.ch ', 'hunter22')
      assert.equal(r.status, 200, JSON.stringify(r.body))
      const { user, session } = r.body.data
      assert.equal(r.body.error, null)
      assert.equal(user.id, u.id, 'Supabase UUID is kept')
      assert.equal(user.email, 'Old.User@Example.ch')
      assert.equal(user.encrypted_password, undefined)
      assert.ok(user.last_sign_in_at)
      assert.ok(isWellFormedToken(session.access_token))
      assert.equal(session.token_type, 'bearer')
      assert.equal(session.user.id, u.id)
      const now = Date.now() / 1000
      assert.ok(Math.abs(session.expires_at - (now + 30 * 86400)) < 60, 'expires in 30 days (seconds)')
      assert.ok(Math.abs(session.expires_in - 30 * 86400) < 60)

      // Only the SHA-256 is stored.
      const rows = await sessionRows(u.id)
      assert.equal(rows.length, 1)
      assert.deepEqual(rows[0].token_hash, hashToken(session.access_token))
      const raw = await pool.query(
        `SELECT count(*)::int AS n FROM auth.app_sessions WHERE encode(token_hash, 'escape') LIKE '%' || $1 || '%'`,
        [session.access_token])
      assert.equal(raw.rows[0].n, 0)
    })

    it('accepts $2b$ (Python bcrypt) and $2y$ hashes', async () => {
      const b = await insertUser('py2b@example.ch', PY_2B_HASH, { hashSql: '$3' })
      const y = await insertUser('py2y@example.ch', PY_2B_HASH.replace('$2b$', '$2y$'), { hashSql: '$3' })
      const auth = makeAuth()
      assert.equal((await signIn(auth, 'py2b@example.ch', PY_2B_PASSWORD)).status, 200)
      assert.equal((await signIn(auth, 'py2y@example.ch', PY_2B_PASSWORD)).status, 200)
      assert.ok(b.id && y.id)
    })

    it('rejects a wrong password and an unknown email with the same answer', async () => {
      await insertUser('wrongpw@example.ch', 'correct-horse')
      const auth = makeAuth()
      const wrong = await signIn(auth, 'wrongpw@example.ch', 'battery-staple')
      const unknown = await signIn(auth, 'nobody@example.ch', 'battery-staple')
      assert.equal(wrong.status, 400)
      assert.deepEqual(wrong.body, unknown.body)
      assert.deepEqual(wrong.body.error, { message: 'Invalid login credentials', code: 'invalid_credentials' })
      assert.equal(wrong.body.data, null)
    })

    it('rejects users without a password hash', async () => {
      await insertUser('nohash@example.ch', undefined, { hashSql: 'NULL' })
      const r = await signIn(makeAuth(), 'nohash@example.ch', '')
      assert.equal(r.status, 400)
      const r2 = await signIn(makeAuth(), 'nohash@example.ch', 'anything')
      assert.equal(r2.body.error.code, 'invalid_credentials')
    })
  })

  describe('timing-safe comparisons', () => {
    it('runs exactly one same-cost bcrypt comparison whether or not the account exists', async (t) => {
      await insertUser('timing@example.ch', 'right-password')
      await insertUser('timing-nohash@example.ch', undefined, { hashSql: 'NULL' })
      await insertUser('timing-bad@example.ch', 'not-a-bcrypt-hash', { hashSql: '$3' })
      const calls = []
      const spy = {
        hash: bcryptjs.hash,
        compare: async (pw, h) => { calls.push(h); return bcryptjs.compare(pw, h) }
      }
      const auth = makeAuth({ bcrypt: spy, limits: { signInIp: false, signInEmail: false } })
      await signIn(auth, 'warmup@example.ch', 'x') // builds the dummy hash

      const scenarios = {
        wrongPassword: 'timing@example.ch',
        unknownEmail: 'timing-unknown@example.ch',
        noHash: 'timing-nohash@example.ch',
        malformedHash: 'timing-bad@example.ch'
      }
      const times = {}
      for (const [name, email] of Object.entries(scenarios)) {
        const samples = []
        for (let i = 0; i < 5; i++) {
          calls.length = 0
          const t0 = process.hrtime.bigint()
          const r = await signIn(auth, email, 'wrong-password')
          samples.push(Number(process.hrtime.bigint() - t0) / 1e6)
          assert.equal(r.status, 400)
          assert.equal(calls.length, 1, `${name}: exactly one bcrypt compare`)
          assert.match(calls[0], /^\$2[aby]\$10\$.{53}$/, `${name}: compared against a cost-10 hash`)
        }
        times[name] = samples.sort((a, b) => a - b)[2]
        auth.lockout.clear()
      }
      // The compare-count assertions above are the guarantee. Wall-clock time
      // is only a gross check (skipping bcrypt would be a >10x gap), so a busy
      // CI runner does not make this flaky.
      const vals = Object.values(times)
      const ratio = Math.max(...vals) / Math.min(...vals)
      if (ratio >= 2) t.diagnostic(`median sign-in times differ by ${ratio.toFixed(2)}x: ${JSON.stringify(times)}`)
      assert.ok(ratio < 5, `median sign-in times should be close: ${JSON.stringify(times)}`)
    })
  })

  describe('get-user, expiry and sliding sessions', () => {
    it('returns the user and session expiry for a valid token', async () => {
      const u = await insertUser('getuser@example.ch', 'pw12345678')
      const auth = makeAuth()
      const { access_token } = (await signIn(auth, 'getuser@example.ch', 'pw12345678')).body.data.session
      const r = await auth.handleAuthRequest('get-user', { access_token }, { ip: nextIp() })
      assert.equal(r.status, 200)
      assert.equal(r.body.data.user.id, u.id)
      assert.equal(r.body.data.user.email, 'getuser@example.ch')
      assert.ok(r.body.data.session.expires_at > Date.now() / 1000)
      const viaHeader = await auth.verifyToken({ headers: { authorization: `Bearer ${access_token}` } })
      assert.equal(viaHeader.id, u.id)
    })

    it('gives 401 invalid_token for unknown, old-Supabase and expired tokens', async () => {
      const u = await insertUser('expiry@example.ch', 'pw12345678')
      const auth = makeAuth()
      const ip = nextIp()
      for (const token of [generateToken(), FAKE_SUPABASE_JWT]) {
        const r = await auth.handleAuthRequest('get-user', { access_token: token }, { ip })
        assert.equal(r.status, 401)
        assert.equal(r.body.error.code, 'invalid_token')
      }
      const { access_token } = (await signIn(auth, 'expiry@example.ch', 'pw12345678')).body.data.session
      await pool.query(`UPDATE auth.app_sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [u.id])
      const r = await auth.handleAuthRequest('get-user', { access_token }, { ip })
      assert.equal(r.status, 401)
      assert.equal(r.body.error.code, 'invalid_token')
      assert.equal((await sessionRows(u.id)).length, 0, 'expired row is removed')
      const missing = await auth.handleAuthRequest('get-user', {}, { ip })
      assert.equal(missing.status, 401)
    })

    it('slides the expiry to 30 days once fewer than 15 days remain', async () => {
      const u = await insertUser('slide@example.ch', 'pw12345678')
      const auth = makeAuth()
      const { access_token } = (await signIn(auth, 'slide@example.ch', 'pw12345678')).body.data.session
      // 20 days left: no slide
      await pool.query(`UPDATE auth.app_sessions SET expires_at = now() + interval '20 days', created_at = now() - interval '10 days' WHERE user_id = $1`, [u.id])
      const r1 = await auth.handleAuthRequest('get-user', { access_token }, { ip: nextIp() })
      assert.ok(Math.abs(r1.body.data.session.expires_at - (Date.now() / 1000 + 20 * 86400)) < 60)
      // 2 days left: slides to now + 30 days
      await pool.query(`UPDATE auth.app_sessions SET expires_at = now() + interval '2 days' WHERE user_id = $1`, [u.id])
      const r2 = await auth.handleAuthRequest('get-user', { access_token }, { ip: nextIp() })
      assert.equal(r2.status, 200)
      const want = Date.now() / 1000 + 30 * 86400
      assert.ok(Math.abs(r2.body.data.session.expires_at - want) < 60)
      assert.ok(Math.abs((await sessionRows(u.id))[0].exp - want) < 60, 'stored expiry moved too')
    })

    it('never slides past created_at + 90 days and rejects sessions past the cap', async () => {
      const u = await insertUser('cap@example.ch', 'pw12345678')
      const auth = makeAuth()
      const { access_token } = (await signIn(auth, 'cap@example.ch', 'pw12345678')).body.data.session
      await pool.query(`UPDATE auth.app_sessions SET created_at = now() - interval '85 days', expires_at = now() + interval '1 day' WHERE user_id = $1`, [u.id])
      const r = await auth.handleAuthRequest('get-user', { access_token }, { ip: nextIp() })
      assert.equal(r.status, 200)
      const row = (await sessionRows(u.id))[0]
      assert.equal(Number(row.exp), Number(row.created) + 90 * 86400, 'capped at created_at + 90 days')
      assert.ok(Math.abs(r.body.data.session.expires_at - (Date.now() / 1000 + 5 * 86400)) < 60)

      // A row edited beyond the cap is still refused.
      await pool.query(`UPDATE auth.app_sessions SET created_at = now() - interval '91 days', expires_at = now() + interval '10 days' WHERE user_id = $1`, [u.id])
      const r2 = await auth.handleAuthRequest('get-user', { access_token }, { ip: nextIp() })
      assert.equal(r2.status, 401)
      assert.equal(r2.body.error.code, 'invalid_token')
    })

    it('sweepExpiredSessions deletes expired rows only', async () => {
      const u = await insertUser('sweep@example.ch', 'pw12345678')
      const auth = makeAuth()
      await signIn(auth, 'sweep@example.ch', 'pw12345678')
      await signIn(auth, 'sweep@example.ch', 'pw12345678')
      await pool.query(`UPDATE auth.app_sessions SET expires_at = now() - interval '1 minute'
                         WHERE token_hash = (SELECT token_hash FROM auth.app_sessions WHERE user_id = $1 LIMIT 1)`, [u.id])
      assert.ok(await auth.sweepExpiredSessions() >= 1)
      assert.equal((await sessionRows(u.id)).length, 1)
    })
  })

  describe('revocation', () => {
    it('sign-out deletes the session; signing out again is harmless', async () => {
      const u = await insertUser('signout@example.ch', 'pw12345678')
      const auth = makeAuth()
      const { access_token } = (await signIn(auth, 'signout@example.ch', 'pw12345678')).body.data.session
      const other = (await signIn(auth, 'signout@example.ch', 'pw12345678')).body.data.session.access_token
      const out = await auth.handleAuthRequest('sign-out', { access_token }, { ip: nextIp() })
      assert.equal(out.status, 200)
      assert.deepEqual(out.body, { data: null, error: null })
      const r = await auth.handleAuthRequest('get-user', { access_token }, { ip: nextIp() })
      assert.equal(r.status, 401)
      assert.equal(r.body.error.code, 'invalid_token')
      assert.equal((await auth.handleAuthRequest('get-user', { access_token: other }, { ip: nextIp() })).status, 200,
        'other devices stay signed in')
      assert.equal((await auth.handleAuthRequest('sign-out', { access_token }, { ip: nextIp() })).status, 200)
      // Bearer header works for sign-out as well
      const viaHeader = await auth.handleAuthRequest('sign-out', {}, { ip: nextIp(), headers: { authorization: `Bearer ${other}` } })
      assert.equal(viaHeader.status, 200)
      assert.equal((await sessionRows(u.id)).length, 0)
    })

    it('a password change revokes every session and swaps the password', async () => {
      const u = await insertUser('pwchange@example.ch', 'old-password')
      const auth = makeAuth()
      const t1 = (await signIn(auth, 'pwchange@example.ch', 'old-password')).body.data.session.access_token
      await signIn(auth, 'pwchange@example.ch', 'old-password')
      const r = await auth.setPassword('PWChange@example.ch', 'new-password')
      assert.deepEqual({ ...r }, { userId: u.id, email: 'pwchange@example.ch', revokedSessions: 2, emailConfirmed: true })
      assert.equal((await auth.handleAuthRequest('get-user', { access_token: t1 }, { ip: nextIp() })).status, 401)
      assert.equal((await signIn(auth, 'pwchange@example.ch', 'old-password')).status, 400)
      assert.equal((await signIn(auth, 'pwchange@example.ch', 'new-password')).status, 200)
      const { rows } = await pool.query('SELECT encrypted_password FROM auth.users WHERE id = $1', [u.id])
      assert.match(rows[0].encrypted_password, /^\$2b\$10\$/)
      await assert.rejects(() => auth.setPassword('pwchange@example.ch', '123'), /at least 10/)
      await assert.rejects(() => auth.setPassword('ghost@example.ch', 'whatever123'), /User not found/)
    })

    it('new passwords: at least 10 characters, an admin at least 14', async () => {
      const u = await insertUser('pwadmin@example.ch', 'old-password')
      await pool.query(`DELETE FROM public.profiles WHERE user_id = $1`, [u.id])
      await pool.query(`INSERT INTO public.profiles (user_id, roles) VALUES ($1, '{admin}')`, [u.id])
      const auth = makeAuth()
      const r = await auth.handleAuthRequest('sign-up', { email: 'pwshort@example.ch', password: 'volley123' }, { ip: nextIp() })
      assert.equal(r.status, 422)
      assert.equal(r.body.error.code, 'weak_password')
      await assert.rejects(() => auth.setPassword('pwadmin@example.ch', 'twelve-chars'), /at least 14/)
      await auth.setPassword('pwadmin@example.ch', 'fourteen-chars')
    })

    it('delete-account removes the user, profile, user_matches and sessions', async () => {
      const auth = makeAuth()
      const ip = nextIp()
      const su = await auth.handleAuthRequest('sign-up', { email: 'deleteme@example.ch', password: 'pw12345678', metadata: { first_name: 'Del' } }, { ip })
      assert.equal(su.status, 200)
      const id = su.body.data.user.id
      await pool.query(`INSERT INTO public.user_matches (user_id, match_external_id, role) VALUES ($1, 'm1', 'scorer')`, [id])
      const t1 = (await signIn(auth, 'deleteme@example.ch', 'pw12345678')).body.data.session.access_token
      await signIn(auth, 'deleteme@example.ch', 'pw12345678')
      const bad = await auth.handleAuthRequest('delete-account', { access_token: generateToken() }, { ip })
      assert.equal(bad.status, 401)
      const bare = await auth.handleAuthRequest('delete-account', { access_token: t1 }, { ip })
      assert.equal(bare.status, 403, 'the session alone is not enough')
      assert.equal(bare.body.error.code, 'reauth_required')
      const wrong = await auth.handleAuthRequest('delete-account', { access_token: t1, password: 'not-it-123' }, { ip })
      assert.equal(wrong.status, 401)
      assert.equal(wrong.body.error.code, 'invalid_password')
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM auth.users WHERE id = $1', [id])).rows[0].n, 1, 'nothing deleted')
      const r = await auth.handleAuthRequest('delete-account', { access_token: t1, password: 'pw12345678' }, { ip })
      assert.equal(r.status, 200)
      assert.deepEqual(r.body, { data: null, error: null })
      for (const [sql, label] of [
        ['SELECT count(*)::int AS n FROM auth.users WHERE id = $1', 'user'],
        ['SELECT count(*)::int AS n FROM public.profiles WHERE user_id = $1', 'profile'],
        ['SELECT count(*)::int AS n FROM public.user_matches WHERE user_id = $1', 'user_matches'],
        ['SELECT count(*)::int AS n FROM auth.app_sessions WHERE user_id = $1', 'sessions']
      ]) {
        assert.equal((await pool.query(sql, [id])).rows[0].n, 0, `${label} deleted`)
      }
      assert.equal((await auth.handleAuthRequest('get-user', { access_token: t1 }, { ip })).status, 401)
    })

    it('delete-account also drops match_editors and the account\'s files; its matches stay with created_by NULL', async () => {
      const calls = []
      const auth = makeAuth({ onAccountDeleted: async (uid) => { calls.push(uid); return { objectsRemoved: 0 } } })
      const ip = nextIp()
      const su = await auth.handleAuthRequest('sign-up', { email: 'scorer-del@example.ch', password: 'pw12345678' }, { ip })
      const id = su.body.data.user.id
      const other = await insertUser('other-del@example.ch', 'pw12345678')
      const { rows: [m1] } = await pool.query(`INSERT INTO public.matches (external_id, status, created_by) VALUES ('del-m1', 'final', $1) RETURNING id`, [id])
      const { rows: [m2] } = await pool.query(`INSERT INTO public.matches (external_id, status, created_by) VALUES ('del-m2', 'final', $1) RETURNING id`, [other.id])
      await pool.query(`INSERT INTO public.match_editors (match_id, user_id) VALUES ($1, $2), ($3, $2), ($3, $4)`, [m1.id, id, m2.id, other.id])
      const token = (await signIn(auth, 'scorer-del@example.ch', 'pw12345678')).body.data.session.access_token
      const r = await auth.handleAuthRequest('delete-account', { access_token: token, password: 'pw12345678' }, { ip })
      assert.equal(r.status, 200, JSON.stringify(r.body))
      assert.deepEqual(calls, [id, id], 'files removed before the rows and once more after the commit')
      const { rows: matches } = await pool.query(`SELECT external_id, created_by FROM public.matches WHERE external_id IN ('del-m1', 'del-m2') ORDER BY external_id`)
      assert.deepEqual(matches.map((m) => [m.external_id, m.created_by]), [['del-m1', null], ['del-m2', other.id]], 'matches are kept; only the deleted account is forgotten')
      const { rows: editors } = await pool.query('SELECT user_id FROM public.match_editors WHERE match_id = ANY($1)', [[m1.id, m2.id]])
      assert.deepEqual(editors.map((e) => e.user_id), [other.id])
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM auth.users WHERE id = $1', [id])).rows[0].n, 0)
    })

    it('delete-account deletes nothing when the account\'s files cannot be removed (503, retry)', async () => {
      const auth = makeAuth({ onAccountDeleted: async () => { throw new Error('storage down') } })
      const ip = nextIp()
      const su = await auth.handleAuthRequest('sign-up', { email: 'keepme-del@example.ch', password: 'pw12345678' }, { ip })
      const id = su.body.data.user.id
      const token = (await signIn(auth, 'keepme-del@example.ch', 'pw12345678')).body.data.session.access_token
      const r = await auth.handleAuthRequest('delete-account', { access_token: token, password: 'pw12345678' }, { ip })
      assert.equal(r.status, 503)
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM auth.users WHERE id = $1', [id])).rows[0].n, 1)
      assert.equal((await auth.handleAuthRequest('get-user', { access_token: token }, { ip })).status, 200, 'the session still works, so the user can retry')
      assert.equal(auth.config.onAccountDeleted, undefined, 'the hook is not exposed in config')
    })

    it('a refusal under the locks (inTransaction) comes before any file is removed', async () => {
      const calls = []
      const auth = makeAuth({ onAccountDeleted: async (uid) => { calls.push(uid); return {} } })
      const u = await insertUser('refused-del@example.ch', 'pw12345678')
      const refusal = Object.assign(new Error('abort'), { __result: { status: 409, body: { data: null, error: { message: 'no', code: 'OV_LAST_SUPER_ADMIN' } } } })
      await assert.rejects(() => auth.eraseAccount(u.id, { inTransaction: async () => { throw refusal } }), (err) => err === refusal)
      assert.deepEqual(calls, [], 'no file pass before the refusal')
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM auth.users WHERE id = $1', [u.id])).rows[0].n, 1)
    })

    it('the own delete-account runs the selfDelete hook in its transaction and answers its refusal', async () => {
      const calls = []
      const seen = []
      const auth = makeAuth({
        onAccountDeleted: async (uid) => { calls.push(uid); return {} },
        selfDelete: async (client, uid) => {
          seen.push(uid)
          throw Object.assign(new Error('abort'), { __result: { status: 409, body: { data: null, error: { message: 'The last super admin cannot be deleted', code: 'OV_LAST_SUPER_ADMIN' } } } })
        }
      })
      const ip = nextIp()
      const su = await auth.handleAuthRequest('sign-up', { email: 'lastsuper-del@example.ch', password: 'pw12345678' }, { ip })
      const id = su.body.data.user.id
      const token = (await signIn(auth, 'lastsuper-del@example.ch', 'pw12345678')).body.data.session.access_token
      const r = await auth.handleAuthRequest('delete-account', { access_token: token, password: 'pw12345678' }, { ip })
      assert.equal(r.status, 409)
      assert.equal(r.body.error.code, 'OV_LAST_SUPER_ADMIN')
      assert.deepEqual(seen, [id])
      assert.deepEqual(calls, [], 'no file went')
      assert.equal((await auth.handleAuthRequest('get-user', { access_token: token }, { ip })).status, 200)
    })

    it('change-password: the current password, then every other session and passkey go and this device gets a new session', async () => {
      const u = await insertUser('changepw@example.ch', 'old-password-1')
      const auth = makeAuth()
      const ip = nextIp()
      const t1 = (await signIn(auth, 'changepw@example.ch', 'old-password-1')).body.data.session.access_token
      const t2 = (await signIn(auth, 'changepw@example.ch', 'old-password-1')).body.data.session.access_token
      const listed = await auth.handleAuthRequest('session/list', { access_token: t1 }, { ip })
      assert.equal(listed.body.data.sessions.length, 2)
      const none = await auth.handleAuthRequest('change-password', { access_token: t1, new_password: 'new-password-1' }, { ip })
      assert.equal(none.body.error.code, 'password_required')
      const wrong = await auth.handleAuthRequest('change-password', { access_token: t1, password: 'nope-nope-1', new_password: 'new-password-1' }, { ip })
      assert.equal(wrong.body.error.code, 'invalid_password')
      const weak = await auth.handleAuthRequest('change-password', { access_token: t1, password: 'old-password-1', new_password: 'short' }, { ip })
      assert.equal(weak.body.error.code, 'weak_password')
      const r = await auth.handleAuthRequest('change-password', { access_token: t1, password: 'old-password-1', new_password: 'new-password-1' }, { ip })
      assert.equal(r.status, 200, JSON.stringify(r.body))
      const fresh = r.body.data.session.access_token
      assert.notEqual(fresh, t1)
      for (const t of [t1, t2]) assert.equal((await auth.handleAuthRequest('get-user', { access_token: t }, { ip })).status, 401)
      assert.equal((await auth.handleAuthRequest('get-user', { access_token: fresh }, { ip })).status, 200)
      assert.equal((await signIn(auth, 'changepw@example.ch', 'new-password-1')).status, 200)
      assert.equal((await sessionRows(u.id)).length, 2)
    })
  })

  describe('lockout and rate-limit buckets', () => {
    it('locks an account for 15 minutes after 10 failures from one source, even with the right password', async () => {
      await insertUser('lockme@example.ch', 'right-password')
      const auth = makeAuth()
      const ip = nextIp()
      for (let i = 0; i < 10; i++) {
        const r = await signIn(auth, 'lockme@example.ch', `wrong-${i}`, ip)
        assert.equal(r.status, 400)
      }
      const r = await signIn(auth, 'LockMe@example.ch', 'right-password', ip)
      assert.equal(r.status, 429)
      assert.equal(r.body.error.code, 'account_locked')
      const retry = Number(r.headers['Retry-After'])
      assert.ok(retry > 14 * 60 && retry <= 15 * 60, `Retry-After ${retry}`)
      // The owner elsewhere is not locked out by them
      assert.equal((await signIn(auth, 'lockme@example.ch', 'right-password', nextIp())).status, 200)
      // Unknown accounts lock exactly the same way (no account probing).
      const ghostIp = nextIp()
      for (let i = 0; i < 10; i++) await signIn(auth, 'ghost-lock@example.ch', 'x', ghostIp)
      assert.equal((await signIn(auth, 'ghost-lock@example.ch', 'x', ghostIp)).body.error.code, 'account_locked')
      // Other accounts are unaffected.
      await insertUser('notlocked@example.ch', 'pw12345678')
      assert.equal((await signIn(auth, 'notlocked@example.ch', 'pw12345678')).status, 200)
    })

    it('wrong passwords from many sources do not lock the owner out; past the account-wide ceiling a source that signed in before gets in', async () => {
      await insertUser('official@example.ch', 'right-password')
      const auth = makeAuth({ accountLockout: { maxFailures: 30, windowMs: 60_000, lockMs: 60_000 } })
      const home = nextIp()
      assert.equal((await signIn(auth, 'official@example.ch', 'right-password', home)).status, 200)
      for (let i = 0; i < 10; i++) assert.equal((await signIn(auth, 'official@example.ch', `wrong-${i}`, `192.0.2.${i}`)).status, 400)
      assert.equal((await signIn(auth, 'official@example.ch', 'right-password', nextIp())).status, 200, 'ten strangers lock nobody out')
      for (let i = 0; i < 25; i++) await signIn(auth, 'official@example.ch', `wrong-${i}`, `198.51.100.${i}`)
      const fresh = nextIp()
      for (let i = 0; i < 3; i++) await signIn(auth, 'official@example.ch', `guess-${i}`, fresh)
      assert.equal((await signIn(auth, 'official@example.ch', 'right-password', fresh)).body.error.code, 'account_locked', 'a new source past the ceiling gets only a few tries')
      assert.equal((await signIn(auth, 'official@example.ch', 'right-password', home)).status, 200, 'a source that signed in before passes the ceiling')
    })

    it('past the account-wide ceiling a new source still gets a few tries, then is locked', async () => {
      await insertUser('official2@example.ch', 'right-password')
      const auth = makeAuth({ accountLockout: { maxFailures: 30, windowMs: 60_000, lockMs: 60_000, newSourceTries: 3 } })
      for (let i = 0; i < 30; i++) await signIn(auth, 'official2@example.ch', `wrong-${i}`, `198.51.100.${i}`)
      const venue = nextIp()
      assert.equal((await signIn(auth, 'official2@example.ch', 'typo', venue)).status, 400)
      assert.equal((await signIn(auth, 'official2@example.ch', 'right-password', venue)).status, 200, 'the owner on a new network gets in')
      const stranger = nextIp()
      for (let i = 0; i < 3; i++) assert.equal((await signIn(auth, 'official2@example.ch', `guess-${i}`, stranger)).status, 400)
      assert.equal((await signIn(auth, 'official2@example.ch', 'right-password', stranger)).body.error.code, 'account_locked')
    })

    it('unlocks after the lock period, and a success resets the failure count', async () => {
      await insertUser('unlock@example.ch', 'right-password')
      const auth = makeAuth({ lockout: { maxFailures: 3, windowMs: 60_000, lockMs: 300 } })
      const ip = nextIp()
      for (let i = 0; i < 2; i++) await signIn(auth, 'unlock@example.ch', 'nope', ip)
      assert.equal((await signIn(auth, 'unlock@example.ch', 'right-password', ip)).status, 200)
      assert.equal(auth.lockout.check(`unlock@example.ch|${ip}`).failures, 0)
      for (let i = 0; i < 3; i++) await signIn(auth, 'unlock@example.ch', 'nope', ip)
      assert.equal((await signIn(auth, 'unlock@example.ch', 'right-password', ip)).status, 429)
      await sleep(350)
      assert.equal((await signIn(auth, 'unlock@example.ch', 'right-password', ip)).status, 200)
    })

    it('a password reset by the owner clears the lockout', async () => {
      await insertUser('lockreset@example.ch', 'old-password')
      const auth = makeAuth({ lockout: { maxFailures: 2, windowMs: 60_000, lockMs: 60_000 } })
      const ip = nextIp()
      await signIn(auth, 'lockreset@example.ch', 'x', ip)
      await signIn(auth, 'lockreset@example.ch', 'x', ip)
      assert.equal((await signIn(auth, 'lockreset@example.ch', 'old-password', ip)).status, 429)
      await auth.setPassword('lockreset@example.ch', 'new-password')
      assert.equal((await signIn(auth, 'lockreset@example.ch', 'new-password', ip)).status, 200)
    })

    it('sign-in, sign-up and session checks use separate per-IP buckets', async () => {
      await insertUser('buckets@example.ch', 'pw12345678')
      const auth = makeAuth({ limits: { signInIp: { max: 2, windowMs: 60_000 } } })
      const ip = nextIp()
      const { access_token } = (await signIn(auth, 'buckets@example.ch', 'pw12345678', ip)).body.data.session
      await signIn(auth, 'buckets@example.ch', 'pw12345678', ip)
      const limited = await signIn(auth, 'buckets@example.ch', 'pw12345678', ip)
      assert.equal(limited.status, 429)
      assert.equal(limited.body.error.code, 'rate_limited')
      assert.ok(Number(limited.headers['Retry-After']) > 0)
      // Session checks from the same NAT address keep working.
      assert.equal((await auth.handleAuthRequest('get-user', { access_token }, { ip })).status, 200)
      // Another address can still sign in.
      assert.equal((await signIn(auth, 'buckets@example.ch', 'pw12345678', nextIp())).status, 200)
    })

    it('limits sign-up to 5 per hour per IP', async () => {
      const auth = makeAuth()
      const ip = nextIp()
      for (let i = 0; i < 5; i++) {
        const r = await auth.handleAuthRequest('sign-up', { email: `bulk${i}@example.ch`, password: 'pw12345678' }, { ip })
        assert.equal(r.status, 200, JSON.stringify(r.body))
      }
      const r = await auth.handleAuthRequest('sign-up', { email: 'bulk5@example.ch', password: 'pw12345678' }, { ip })
      assert.equal(r.status, 429)
      const other = await auth.handleAuthRequest('sign-up', { email: 'bulk5@example.ch', password: 'pw12345678' }, { ip: nextIp() })
      assert.equal(other.status, 200)
    })

    it('limits sign-up per email address across IPs, and all sign-ups together', async () => {
      const auth = makeAuth({ limits: { signUpIp: false } })
      for (let i = 0; i < 3; i++) {
        const r = await auth.handleAuthRequest('sign-up', { email: 'Same.Address@example.ch', password: 'pw12345678' }, { ip: nextIp() })
        assert.equal(r.status, i === 0 ? 200 : 422, JSON.stringify(r.body)) // then: already registered
      }
      const r = await auth.handleAuthRequest('sign-up', { email: 'same.address@EXAMPLE.ch', password: 'pw12345678' }, { ip: nextIp() })
      assert.equal(r.status, 429)
      assert.equal(r.body.error.code, 'rate_limited')

      const capped = makeAuth({ limits: { signUpIp: false, signUpGlobal: { max: 2, windowMs: 60_000 } } })
      for (let i = 0; i < 2; i++) {
        assert.equal((await capped.handleAuthRequest('sign-up', { email: `global${i}@example.ch`, password: 'pw12345678' }, { ip: nextNet() })).status, 200)
      }
      assert.equal((await capped.handleAuthRequest('sign-up', { email: 'global2@example.ch', password: 'pw12345678' }, { ip: nextNet() })).status, 429)
      // An invalid request does not use up the global budget
      const fresh = makeAuth({ limits: { signUpIp: false, signUpGlobal: { max: 1, windowMs: 60_000 } } })
      assert.equal((await fresh.handleAuthRequest('sign-up', { email: 'not-an-email', password: 'pw12345678' }, { ip: nextNet() })).status, 422)
      assert.equal((await fresh.handleAuthRequest('sign-up', { email: 'global3@example.ch', password: 'pw12345678' }, { ip: nextNet() })).status, 200)
    })

    it('the global sign-up budget counts created accounts only; plus-tags share the per-address bucket', async () => {
      // Requests for existing addresses cannot use up everyone's budget
      const capped = makeAuth({ limits: { signUpIp: false, signUpEmail: false, signUpGlobal: { max: 1, windowMs: 60_000 } } })
      assert.equal((await capped.handleAuthRequest('sign-up', { email: 'budget0@example.ch', password: 'pw12345678' }, { ip: nextNet() })).status, 200)
      const capped2 = makeAuth({ limits: { signUpIp: false, signUpEmail: false, signUpGlobal: { max: 1, windowMs: 60_000 } } })
      for (let i = 0; i < 5; i++) {
        assert.equal((await capped2.handleAuthRequest('sign-up', { email: 'budget0@example.ch', password: 'pw12345678' }, { ip: nextNet() })).status, 422)
      }
      assert.equal((await capped2.handleAuthRequest('sign-up', { email: 'budget1@example.ch', password: 'pw12345678' }, { ip: nextNet() })).status, 200)
      assert.equal((await capped2.handleAuthRequest('sign-up', { email: 'budget2@example.ch', password: 'pw12345678' }, { ip: nextNet() })).status, 429)

      const auth = makeAuth({ limits: { signUpIp: false } })
      const statuses = []
      for (const email of ['tagged@example.ch', 'tagged+a@example.ch', 'tagged+b@example.ch', 'tagged+c@example.ch']) {
        statuses.push((await auth.handleAuthRequest('sign-up', { email, password: 'pw12345678' }, { ip: nextIp() })).status)
      }
      assert.deepEqual(statuses, [200, 200, 200, 429])
    })

    // chaos test 2026-12-18 F6: 62 IPv4 addresses used up the whole hour
    it('limits sign-ups per /24 or /48, and keeps half the hour for networks that signed up none', async () => {
      const up = (auth, ip) => auth.handleAuthRequest('sign-up', { email: `net-${Math.random().toString(36).slice(2)}@example.ch`, password: 'pw12345678' }, { ip })
      const perNet = makeAuth({ limits: { signUpIp: false, signUpEmail: false } })
      for (let i = 1; i <= 30; i++) assert.equal((await up(perNet, `10.77.1.${i}`)).status, 200)
      assert.equal((await up(perNet, '10.77.1.200')).status, 429, 'the /24 is used up')
      assert.equal((await up(perNet, '2001:db8:77:1::1')).status, 200)
      for (let i = 2; i <= 30; i++) assert.equal((await up(perNet, `2001:db8:77:${i.toString(16)}::1`)).status, 200, 'other /64s of the /48')
      assert.equal((await up(perNet, '2001:db8:77:99::1')).status, 429, 'the /48 is used up')
      assert.equal((await up(perNet, '10.77.2.1')).status, 200, 'another /24 goes on')

      const reserve = makeAuth({ limits: { signUpIp: false, signUpEmail: false, signUpGlobal: { max: 10, windowMs: 60_000 } } })
      for (let i = 1; i <= 5; i++) assert.equal((await up(reserve, `10.78.1.${i}`)).status, 200)
      assert.equal((await up(reserve, '10.78.1.6')).status, 429, 'past half the budget a network that signed up waits')
      for (let n = 2; n <= 6; n++) {
        assert.equal((await up(reserve, `10.78.${n}.1`)).status, 200, 'a network\'s first account still goes')
        assert.equal((await up(reserve, `10.78.${n}.2`)).status, 429)
      }
      assert.equal((await up(reserve, '10.78.9.1')).status, 429, 'the hour\'s budget is used up')
    })

    it('the per-email bucket caps attempts on one address from one source', async () => {
      await insertUser('emailbucket@example.ch', 'pw12345678')
      const auth = makeAuth({ limits: { signInEmail: { max: 3, windowMs: 60_000 } } })
      const ip = nextIp()
      for (let i = 0; i < 3; i++) assert.equal((await signIn(auth, 'emailbucket@example.ch', 'pw12345678', ip)).status, 200)
      const r = await signIn(auth, 'emailbucket@example.ch', 'pw12345678', ip)
      assert.equal(r.status, 429)
      assert.equal(r.body.error.code, 'rate_limited')
      assert.equal((await signIn(auth, 'emailbucket@example.ch', 'pw12345678')).status, 200, 'another source has its own bucket')
    })
  })

  describe('sign-up', () => {
    it('creates auth.users + profiles in one go, strips roles and a date of birth, keeps the licence number', async () => {
      const auth = makeAuth()
      const r = await auth.handleAuthRequest('sign-up', {
        email: ' New.Scorer@Example.ch ',
        password: 'pw12345678',
        metadata: {
          // an older app still sends dob (db/048: dropped, never stored)
          first_name: 'Ada', last_name: 'Lovelace', dob: '1990-02-03', license_number: ' 123456 ',
          roles: ['admin', 'super_admin'], role: 'service_role', sport_type: 'indoor'
        }
      }, { ip: nextIp() })
      assert.equal(r.status, 200, JSON.stringify(r.body))
      assert.equal(r.body.error, null)
      const { user } = r.body.data
      assert.equal(r.body.data.session, undefined, 'no session: the user signs in afterwards')
      assert.equal(user.email, 'new.scorer@example.ch')
      assert.equal(user.user_metadata.roles, undefined)
      assert.equal(user.user_metadata.role, undefined)
      assert.equal(user.user_metadata.dob, undefined)
      assert.equal(user.role, 'authenticated')

      const { rows: [dbUser] } = await pool.query('SELECT * FROM auth.users WHERE id = $1', [user.id])
      assert.match(dbUser.encrypted_password, /^\$2b\$10\$/)
      assert.ok(dbUser.email_confirmed_at, 'auto-confirmed')
      assert.equal(dbUser.raw_user_meta_data.roles, undefined)
      assert.equal(dbUser.raw_user_meta_data.dob, undefined)
      assert.equal(dbUser.raw_user_meta_data.first_name, 'Ada')
      assert.deepEqual(dbUser.raw_app_meta_data, { provider: 'email', providers: ['email'] })

      const { rows: [p] } = await pool.query(
        `SELECT first_name, last_name, country, to_jsonb(p) ->> 'dob' AS dob, license_number, roles, sport_type::text AS sport_type
           FROM public.profiles p WHERE user_id = $1`, [user.id])
      assert.deepEqual({ ...p }, {
        first_name: 'Ada', last_name: 'Lovelace', country: 'CHE', dob: null, license_number: '123456',
        roles: [], sport_type: 'indoor' // new accounts are pending (db/007)
      })

      assert.equal((await signIn(auth, 'new.scorer@example.ch', 'pw12345678')).status, 200)
    })

    it('rejects duplicates (case-insensitive), weak passwords and bad emails', async () => {
      const auth = makeAuth({ limits: { signUpIp: false } })
      const ip = nextIp()
      assert.equal((await auth.handleAuthRequest('sign-up', { email: 'dupe@example.ch', password: 'pw12345678' }, { ip })).status, 200)
      const dupe = await auth.handleAuthRequest('sign-up', { email: 'DUPE@example.ch', password: 'pw12345678' }, { ip })
      assert.equal(dupe.status, 422)
      assert.equal(dupe.body.error.code, 'user_already_exists')
      const weak = await auth.handleAuthRequest('sign-up', { email: 'weak@example.ch', password: '12345' }, { ip })
      assert.equal(weak.status, 422)
      assert.equal(weak.body.error.code, 'weak_password')
      const long = await auth.handleAuthRequest('sign-up', { email: 'long@example.ch', password: 'x'.repeat(73) }, { ip })
      assert.equal(long.status, 422)
      const bad = await auth.handleAuthRequest('sign-up', { email: 'not-an-email', password: 'pw12345678' }, { ip })
      assert.equal(bad.status, 422)
      assert.equal(bad.body.error.code, 'email_address_invalid')
    })

    it('rolls back the user when the profile insert fails', async () => {
      const auth = makeAuth({ limits: { signUpIp: false } })
      const ip = nextIp()
      const r = await auth.handleAuthRequest('sign-up', {
        email: 'badenum@example.ch', password: 'pw12345678', metadata: { sport_type: 'snow' }
      }, { ip })
      assert.equal(r.status, 422)
      const { rows } = await pool.query(`SELECT count(*)::int AS n FROM auth.users WHERE email = 'badenum@example.ch'`)
      assert.equal(rows[0].n, 0, 'no half-created account')
      // the licence number: 4 to 7 digits, else 422 and no account; empty is none
      for (const [i, license_number] of ['12a456', '123', '12345678', 123.5, { n: 1 }].entries()) {
        const bad = await auth.handleAuthRequest('sign-up', {
          email: `badlicence${i}@example.ch`, password: 'pw12345678', metadata: { license_number }
        }, { ip })
        assert.equal(bad.status, 422, JSON.stringify(license_number))
        assert.equal(bad.body.error.code, 'validation_failed')
      }
      assert.equal((await pool.query(`SELECT count(*)::int AS n FROM auth.users WHERE email LIKE 'badlicence%'`)).rows[0].n, 0)
      const none = await auth.handleAuthRequest('sign-up', {
        email: 'nolicence@example.ch', password: 'pw12345678', metadata: { license_number: '', dob: '31.12.1990' }
      }, { ip })
      assert.equal(none.status, 200, 'an empty licence number and an older app\'s date of birth in any form are fine: dropped')
      const { rows: [np] } = await pool.query(
        "SELECT p.license_number, to_jsonb(p) ->> 'dob' AS dob, u.raw_user_meta_data FROM public.profiles p JOIN auth.users u ON u.id = p.user_id WHERE u.email = 'nolicence@example.ch'")
      assert.deepEqual([np.license_number, np.dob, np.raw_user_meta_data.dob, np.raw_user_meta_data.license_number], [null, null, undefined, undefined])
    })

    // owner 23.11.2026: production needs the licence number at sign-up (server.js
    // licenceRequired unless OV_SIGNUP_LICENCE=optional)
    it('licenceRequired: no licence number, no account; with one it signs up', async () => {
      const auth = makeAuth({ limits: { signUpIp: false }, licenceRequired: true })
      const ip = nextIp()
      for (const [i, metadata] of [{ first_name: 'Nolic' }, { license_number: '' }, { license_number: null }, { license_number: '   ' }].entries()) {
        const r = await auth.handleAuthRequest('sign-up', { email: `required${i}@example.ch`, password: 'pw12345678', metadata }, { ip })
        assert.equal(r.status, 422, JSON.stringify(metadata))
        assert.equal(r.body.error.code, JSON.stringify(metadata).includes('   ') ? 'validation_failed' : 'licence_required', JSON.stringify(metadata))
      }
      assert.equal((await pool.query(`SELECT count(*)::int AS n FROM auth.users WHERE email LIKE 'required%'`)).rows[0].n, 0)
      const bad = await auth.handleAuthRequest('sign-up', { email: 'requiredbad@example.ch', password: 'pw12345678', metadata: { license_number: '12' } }, { ip })
      assert.deepEqual([bad.status, bad.body.error.code], [422, 'validation_failed'])
      const good = await auth.handleAuthRequest('sign-up', { email: 'requiredok@example.ch', password: 'pw12345678', metadata: { license_number: '1234567' } }, { ip })
      assert.equal(good.status, 200, JSON.stringify(good.body))
      const { rows: [p] } = await pool.query("SELECT p.license_number FROM public.profiles p JOIN auth.users u ON u.id = p.user_id WHERE u.email = 'requiredok@example.ch'")
      assert.equal(p.license_number, '1234567')
    })

    it('profile is read-only: updates (including roles) are ignored', async () => {
      const auth = makeAuth()
      const su = await auth.handleAuthRequest('sign-up', { email: 'profile@example.ch', password: 'pw12345678', metadata: { first_name: 'Pat' } }, { ip: nextIp() })
      const { access_token } = (await signIn(auth, 'profile@example.ch', 'pw12345678')).body.data.session
      const r = await auth.handleAuthRequest('profile', { access_token, updates: { roles: ['super_admin'], first_name: 'Hax' } }, { ip: nextIp() })
      assert.equal(r.status, 200)
      assert.equal(r.body.data.user_id, su.body.data.user.id)
      assert.equal(r.body.data.first_name, 'Pat')
      assert.deepEqual(r.body.data.roles, [])
      const { rows } = await pool.query('SELECT roles FROM public.profiles WHERE user_id = $1', [su.body.data.user.id])
      assert.deepEqual(rows[0].roles, [])
      const noTok = await auth.handleAuthRequest('profile', { access_token: generateToken() }, { ip: nextIp() })
      assert.equal(noTok.status, 401)
    })
  })

  describe('requireUser on protected routes', () => {
    it('returns the user for a valid bearer token and 401 invalid_token otherwise', async () => {
      const u = await insertUser('route@example.ch', 'pw12345678')
      const auth = makeAuth()
      const { access_token } = (await signIn(auth, 'route@example.ch', 'pw12345678')).body.data.session
      const ok = await auth.requireUser({ headers: { authorization: `Bearer ${access_token}` } }, fakeRes())
      assert.equal(ok.id, u.id)
      const res = fakeRes()
      assert.equal(await auth.requireUser({ headers: { authorization: `Bearer ${generateToken()}` } }, res), null)
      assert.equal(res.status, 401)
      assert.equal(res.body.error.code, 'invalid_token')
    })
  })

  describe('least-privilege app role (grants as in roles.sql)', () => {
    const role = `ov_app_test_${process.pid}`
    let appPool

    before(async () => {
      await pool.query(`CREATE ROLE ${role} LOGIN PASSWORD 'test'`)
      await pool.query(`GRANT USAGE ON SCHEMA public, auth TO ${role}`)
      await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`)
      await pool.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role}`)
      await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON auth.users, auth.app_sessions TO ${role}`)
      const u = new URL(dbUrl)
      u.username = role
      u.password = 'test'
      appPool = new pg.Pool({ connectionString: u.toString(), max: 3 })
      appPool.on('error', () => {}) // see the main pool: teardown may terminate idle clients
    })

    after(async () => {
      await appPool?.end()
      await pool.query(`DROP OWNED BY ${role}`)
      await pool.query(`DROP ROLE IF EXISTS ${role}`)
    })

    it('signs up, signs in, verifies, signs out and deletes without owner rights', async () => {
      const auth = createAuth({ pool: appPool, logger: silent })
      const ip = nextIp()
      const su = await auth.handleAuthRequest('sign-up', { email: 'approle@example.ch', password: 'pw12345678', metadata: { sport_type: 'indoor' } }, { ip })
      assert.equal(su.status, 200, JSON.stringify(su.body))
      const si = await auth.handleAuthRequest('sign-in', { email: 'approle@example.ch', password: 'pw12345678' }, { ip })
      assert.equal(si.status, 200, JSON.stringify(si.body))
      const { access_token } = si.body.data.session
      await appPool.query(`UPDATE auth.app_sessions SET expires_at = now() + interval '1 day' WHERE user_id = $1`,
        [si.body.data.user.id])
      assert.equal((await auth.handleAuthRequest('get-user', { access_token }, { ip })).status, 200)
      assert.equal((await auth.handleAuthRequest('profile', { access_token }, { ip })).status, 200)
      assert.ok(await auth.sweepExpiredSessions() >= 0)
      const del = await auth.handleAuthRequest('delete-account', { access_token, password: 'pw12345678' }, { ip })
      assert.equal(del.status, 200, JSON.stringify(del.body))
      const { rows } = await pool.query(`SELECT count(*)::int AS n FROM auth.users WHERE email = 'approle@example.ch'`)
      assert.equal(rows[0].n, 0)
    })
  })

  describe('CPU guard: bcrypt gate and global sign-in bucket', () => {
    function countingBcrypt({ delayMs = 0 } = {}) {
      const stats = { running: 0, most: 0, compares: 0 }
      return {
        stats,
        hash: bcryptjs.hash,
        compare: async (pw, h) => {
          stats.compares++
          stats.running++
          stats.most = Math.max(stats.most, stats.running)
          try {
            if (delayMs) await sleep(delayMs)
            return await bcryptjs.compare(pw, h)
          } finally {
            stats.running--
          }
        }
      }
    }

    it('never runs more than bcryptMaxConcurrent compares at once', async () => {
      // each compare lasts at least 40 ms: since the sign-in reads db/057's
      // tables before its compare, 12 requests can reach a bare compare one
      // after another (it ends before the next starts) and none overlap
      const spy = countingBcrypt({ delayMs: 40 })
      const auth = makeAuth({ bcrypt: spy, bcryptMaxConcurrent: 2, bcryptMaxQueue: 64 })
      await signIn(auth, 'gate-warmup@example.ch', 'x') // builds the dummy hash
      const rs = await Promise.all(Array.from({ length: 12 }, (_, i) =>
        signIn(auth, `gate-${i}@example.ch`, 'wrong-password')))
      for (const r of rs) assert.equal(r.status, 400)
      assert.equal(spy.stats.most, 2, 'two compares overlapped, never more')
      assert.ok(auth.bcryptGate.peak <= 2)
      assert.equal(auth.bcryptGate.active, 0)
    })

    it('answers 503 auth_busy at once when the queue is full, without counting a failure', async () => {
      const spy = countingBcrypt({ delayMs: 150 })
      const auth = makeAuth({ bcrypt: spy, bcryptMaxConcurrent: 1, bcryptMaxQueue: 2 })
      await signIn(auth, 'busy-warmup@example.ch', 'x')
      spy.stats.compares = 0
      const emails = Array.from({ length: 8 }, (_, i) => `busy-${i}@example.ch`)
      const ip = nextIp()
      const rs = await Promise.all(emails.map(e => signIn(auth, e, 'wrong-password', ip)))
      const busy = rs.filter(r => r.status === 503)
      assert.equal(rs.filter(r => r.status === 400).length, 3, 'one running + two queued')
      assert.equal(busy.length, 5)
      for (const r of busy) {
        assert.equal(r.body.error.code, 'auth_busy')
        assert.ok(Number(r.headers['Retry-After']) > 0)
      }
      assert.equal(spy.stats.compares, 3)
      const failures = emails.map(e => auth.lockout.check(`${e}|${ip}`).failures).sort()
      assert.deepEqual(failures, [0, 0, 0, 0, 0, 1, 1, 1], 'busy answers are not counted as failed sign-ins')
      // Sign-up hashing goes through the same gate.
      assert.equal(auth.bcryptGate.active, 0)
    })

    it('the global sign-in bucket caps sign-ins from sources that failed lately, not the others', async () => {
      await insertUser('global@example.ch', 'pw12345678')
      const auth = makeAuth({ limits: { signInGlobal: { max: 3, windowMs: 60_000 } } })
      const strangers = Array.from({ length: 6 }, () => nextIp())
      for (const ip of strangers) assert.equal((await signIn(auth, `made-up-${ip}@example.ch`, 'whatever', ip)).status, 400)
      const r = await signIn(auth, 'made-up-again@example.ch', 'whatever', strangers[0])
      for (const ip of strangers.slice(1, 4)) await signIn(auth, 'made-up-again@example.ch', 'whatever', ip)
      const busy = await signIn(auth, 'made-up-again@example.ch', 'whatever', strangers[4])
      assert.equal(busy.status, 503)
      assert.equal(busy.body.error.code, 'auth_busy')
      assert.equal(r.status, 400)
      // The real user, from a source without failures, is never turned away by them
      for (let i = 0; i < 4; i++) assert.equal((await signIn(auth, 'global@example.ch', 'pw12345678', nextIp())).status, 200)
      // Locked accounts and bad input are refused before the global bucket.
      assert.equal((await signIn(auth, '', '')).status, 400)
    })

    it('per-IP buckets treat one IPv6 /64 as one client', async () => {
      await insertUser('v6@example.ch', 'pw12345678')
      const auth = makeAuth({ limits: { signInIp: { max: 2, windowMs: 60_000 } } })
      assert.equal((await signIn(auth, 'v6@example.ch', 'pw12345678', '2001:db8:aa:1::1')).status, 200)
      assert.equal((await signIn(auth, 'v6@example.ch', 'pw12345678', '2001:db8:aa:1:dead:beef:0:7')).status, 200)
      const r = await signIn(auth, 'v6@example.ch', 'pw12345678', '2001:db8:aa:1::ffff:9')
      assert.equal(r.status, 429)
      assert.equal(r.body.error.code, 'rate_limited')
      assert.equal((await signIn(auth, 'v6@example.ch', 'pw12345678', '2001:db8:aa:2::1')).status, 200)
    })
  })

  describe('concurrency races', () => {
    it('parallel wrong passwords cannot exceed the lockout, even without the per-email bucket', async () => {
      const u = await insertUser('parallel@example.ch', 'right-password')
      let realCompares = 0
      const spy = {
        hash: bcryptjs.hash,
        compare: async (pw, h) => { if (h === u.encrypted_password) realCompares++; return bcryptjs.compare(pw, h) }
      }
      const auth = makeAuth({ bcrypt: spy, bcryptMaxQueue: 64, limits: { signInIp: false, signInEmail: false } })
      const ip = nextIp()
      const rs = await Promise.all(Array.from({ length: 20 }, (_, i) =>
        signIn(auth, 'parallel@example.ch', `wrong-${i}`, ip)))
      assert.ok(realCompares <= 10, `at most maxFailures compares, got ${realCompares}`)
      assert.equal(rs.filter(r => r.status === 400).length, realCompares)
      for (const r of rs.filter(r => r.status !== 400)) {
        assert.equal(r.status, 429)
        assert.equal(r.body.error.code, 'account_locked')
      }
      assert.equal((await signIn(auth, 'parallel@example.ch', 'right-password', ip)).body.error.code, 'account_locked')
    })

    it('a sign-in that passed bcrypt before a password change gets no session', async () => {
      const u = await insertUser('race@example.ch', 'old-password')
      let hook = null
      const spy = {
        hash: bcryptjs.hash,
        compare: async (pw, h) => {
          const match = await bcryptjs.compare(pw, h)
          const fn = hook; hook = null
          if (fn) await fn()
          return match
        }
      }
      const auth = makeAuth({ bcrypt: spy })

      // 1. The owner's reset commits between the compare and the insert.
      hook = async () => { await makeAuth().setPassword('race@example.ch', 'new-password') }
      const r1 = await signIn(auth, 'race@example.ch', 'old-password')
      assert.equal(r1.status, 400)
      assert.deepEqual(r1.body.error, { message: 'Invalid login credentials', code: 'invalid_credentials' })
      assert.equal((await sessionRows(u.id)).length, 0)

      // 2. The reset is still uncommitted when the insert runs: the insert
      //    waits for it, then sees the new hash and creates nothing.
      let resetDone
      hook = async () => {
        const client = await pool.connect()
        await client.query('BEGIN')
        await client.query(`UPDATE auth.users SET encrypted_password = crypt('third-password', gen_salt('bf', 4)) WHERE id = $1`, [u.id])
        await client.query('DELETE FROM auth.app_sessions WHERE user_id = $1', [u.id])
        resetDone = sleep(300).then(() => client.query('COMMIT')).finally(() => client.release())
      }
      const t0 = Date.now()
      const r2 = await signIn(auth, 'race@example.ch', 'new-password')
      await resetDone
      assert.equal(r2.status, 400)
      assert.ok(Date.now() - t0 >= 250, 'the insert waited for the concurrent transaction')
      assert.equal((await sessionRows(u.id)).length, 0)

      // 3. Deleting the account mid-sign-in is handled the same way.
      hook = async () => { await pool.query('DELETE FROM auth.users WHERE id = $1', [u.id]) }
      const r3 = await signIn(auth, 'race@example.ch', 'third-password')
      assert.equal(r3.status, 400)
      assert.equal(r3.body.error.code, 'invalid_credentials')
    })
  })

  describe('blocked and unconfirmed users', () => {
    it('refuses banned and soft-deleted users and drops their sessions', async () => {
      // banned_until is in the schema since db/027 (account deactivation)
      await pool.query('ALTER TABLE auth.users ADD COLUMN deleted_at timestamptz, ADD COLUMN IF NOT EXISTS banned_until timestamptz')
      try {
        const banned = await insertUser('banned@example.ch', 'pw12345678')
        const deleted = await insertUser('deleted@example.ch', 'pw12345678')
        const auth = makeAuth()
        auth.refreshCatalog()
        const tb = (await signIn(auth, 'banned@example.ch', 'pw12345678')).body.data.session.access_token
        const td = (await signIn(auth, 'deleted@example.ch', 'pw12345678')).body.data.session.access_token
        await pool.query(`UPDATE auth.users SET banned_until = now() + interval '1 day' WHERE id = $1`, [banned.id])
        await pool.query('UPDATE auth.users SET deleted_at = now() WHERE id = $1', [deleted.id])

        for (const [tok, u] of [[tb, banned], [td, deleted]]) {
          const r = await auth.handleAuthRequest('get-user', { access_token: tok }, { ip: nextIp() })
          assert.equal(r.status, 401)
          assert.equal(r.body.error.code, 'invalid_token')
          assert.equal((await sessionRows(u.id)).length, 0, 'session deleted')
        }
        for (const email of ['banned@example.ch', 'deleted@example.ch']) {
          const r = await signIn(auth, email, 'pw12345678')
          assert.equal(r.status, 400)
          assert.equal(r.body.error.code, 'invalid_credentials')
        }
        await pool.query(`UPDATE auth.users SET banned_until = now() - interval '1 hour' WHERE id = $1`, [banned.id])
        assert.equal((await signIn(auth, 'banned@example.ch', 'pw12345678')).status, 200, 'an expired ban no longer applies')
      } finally {
        await pool.query('ALTER TABLE auth.users DROP COLUMN IF EXISTS deleted_at')
        await pool.query('UPDATE auth.users SET banned_until = NULL')
      }
    })

    it('refuses users who never confirmed their email, with the usual answer', async () => {
      const u = await insertUser('unconfirmed@example.ch', 'pw12345678', { confirmed: false })
      const auth = makeAuth()
      const r = await signIn(auth, 'unconfirmed@example.ch', 'pw12345678')
      const wrong = await signIn(auth, 'unconfirmed@example.ch', 'wrong-password')
      assert.equal(r.status, 400)
      assert.deepEqual(r.body, wrong.body)
      assert.equal((await sessionRows(u.id)).length, 0)

      // A plain owner reset does not confirm the address ...
      const p1 = await auth.setPassword('unconfirmed@example.ch', 'pw65432100')
      assert.equal(p1.emailConfirmed, false)
      assert.equal((await signIn(auth, 'unconfirmed@example.ch', 'pw65432100')).status, 400)
      // ... confirmEmail does.
      const p2 = await auth.setPassword('unconfirmed@example.ch', 'pw65432100', { confirmEmail: true })
      assert.equal(p2.emailConfirmed, true)
      assert.equal((await signIn(auth, 'unconfirmed@example.ch', 'pw65432100')).status, 200)

      await insertUser('unconfirmed-ok@example.ch', 'pw12345678', { confirmed: false })
      const lax = makeAuth({ requireConfirmedEmail: false })
      assert.equal((await signIn(lax, 'unconfirmed-ok@example.ch', 'pw12345678')).status, 200)
    })
  })

  describe('session bookkeeping', () => {
    const lastSeenAge = async (token) => Number((await pool.query(
      'SELECT extract(epoch FROM now() - last_seen_at) AS age FROM auth.app_sessions WHERE token_hash = $1',
      [hashToken(token)])).rows[0].age)

    it('moves last_seen_at only once touchIntervalSec has passed', async () => {
      await insertUser('touch@example.ch', 'pw12345678')
      const auth = makeAuth()
      const { access_token } = (await signIn(auth, 'touch@example.ch', 'pw12345678')).body.data.session
      const setAge = (sql) => pool.query(`UPDATE auth.app_sessions SET last_seen_at = now() - interval '${sql}' WHERE token_hash = $1`,
        [hashToken(access_token)])
      await setAge('1 minute')
      assert.equal((await auth.handleAuthRequest('get-user', { access_token }, { ip: nextIp() })).status, 200)
      assert.ok(Math.abs(await lastSeenAge(access_token) - 60) < 5, 'within 5 minutes: not rewritten')
      await setAge('10 minutes')
      assert.equal((await auth.handleAuthRequest('get-user', { access_token }, { ip: nextIp() })).status, 200)
      assert.ok(await lastSeenAge(access_token) < 5, 'older than 5 minutes: touched')
    })

    it('a session revoked between lookup and touch is invalid', async () => {
      await insertUser('revoked-race@example.ch', 'pw12345678')
      const { access_token } = (await signIn(makeAuth(), 'revoked-race@example.ch', 'pw12345678')).body.data.session
      await pool.query(`UPDATE auth.app_sessions SET last_seen_at = now() - interval '1 hour' WHERE token_hash = $1`,
        [hashToken(access_token)])
      const racing = {
        connect: () => pool.connect(),
        async query(sql, params) {
          if (/SET last_seen_at/.test(sql)) {
            await pool.query('DELETE FROM auth.app_sessions WHERE token_hash = $1', [params[0]])
          }
          return pool.query(sql, params)
        }
      }
      const auth = createAuth({ pool: racing, logger: silent })
      const r = await auth.handleAuthRequest('get-user', { access_token }, { ip: nextIp() })
      assert.equal(r.status, 401)
      assert.equal(r.body.error.code, 'invalid_token')
    })
  })

  describe('db/002_app_sessions.sql guards', () => {
    it('refuses case-only email collisions and a non-unique users_email_lower', async () => {
      const name = `${dbName}_mig`
      await admin.query(`CREATE DATABASE ${name}`)
      const u = new URL(dbUrl)
      u.pathname = '/' + name
      const c = new pg.Client({ connectionString: u.toString() })
      await c.connect()
      try {
        const migration = await readFile(path.join(BACKEND, 'db/002_app_sessions.sql'), 'utf8')
        // Supabase's auth.users.email is varchar(255).
        await c.query(`CREATE SCHEMA auth;
          CREATE TABLE auth.users (id uuid PRIMARY KEY, email varchar(255), encrypted_password text)`)
        await c.query(`INSERT INTO auth.users (id, email) VALUES
          (gen_random_uuid(), 'Dup@Example.ch'), (gen_random_uuid(), 'dup@example.ch'), (gen_random_uuid(), 'solo@example.ch')`)
        await assert.rejects(c.query(migration), /differ only in case: dup@example\.ch$/)

        await c.query(`DELETE FROM auth.users WHERE email = 'Dup@Example.ch'`)
        await c.query('CREATE INDEX users_email_lower ON auth.users (lower(email))')
        await assert.rejects(c.query(migration), /not UNIQUE on lower\(email\)/)

        await c.query('DROP INDEX auth.users_email_lower')
        await c.query('CREATE UNIQUE INDEX users_email_lower ON auth.users (lower(email::text))')
        await c.query(migration)
        await c.query(migration)
        const { rows } = await c.query(`SELECT to_regclass('auth.app_sessions') IS NOT NULL AS ok`)
        assert.equal(rows[0].ok, true)
      } finally {
        await c.end()
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      }
    })
  })

  describe('scripts/set-password.mjs', () => {
    function runCli(args, stdin) {
      return new Promise((resolve) => {
        const child = spawn(process.execPath, ['scripts/set-password.mjs', ...args], {
          cwd: BACKEND,
          env: { ...process.env, DATABASE_URL: dbUrl },
          stdio: ['pipe', 'pipe', 'pipe']
        })
        let out = ''
        let err = ''
        child.stdout.on('data', d => { out += d })
        child.stderr.on('data', d => { err += d })
        child.on('close', code => resolve({ code, out, err }))
        child.stdin.end(stdin ?? '')
      })
    }

    it('sets the password from stdin and revokes all sessions', async () => {
      const u = await insertUser('cli@example.ch', 'old-password')
      const auth = makeAuth()
      const tok = (await signIn(auth, 'cli@example.ch', 'old-password')).body.data.session.access_token
      const r = await runCli(['CLI@example.ch'], 'brand-new-pw\n')
      assert.equal(r.code, 0, r.err)
      assert.match(r.out, /revoked 1 session/)
      assert.equal((await auth.handleAuthRequest('get-user', { access_token: tok }, { ip: nextIp() })).status, 401)
      assert.equal((await signIn(auth, 'cli@example.ch', 'brand-new-pw')).status, 200)
      assert.equal((await sessionRows(u.id)).length, 1)
    })

    it('--revoke-only signs the user out without changing the password', async () => {
      await insertUser('cli-revoke@example.ch', 'keep-password')
      const auth = makeAuth()
      const tok = (await signIn(auth, 'cli-revoke@example.ch', 'keep-password')).body.data.session.access_token
      const r = await runCli(['cli-revoke@example.ch', '--revoke-only'])
      assert.equal(r.code, 0, r.err)
      assert.equal((await auth.handleAuthRequest('get-user', { access_token: tok }, { ip: nextIp() })).status, 401)
      assert.equal((await signIn(auth, 'cli-revoke@example.ch', 'keep-password')).status, 200)
    })

    it('warns about unconfirmed emails and --confirm-email confirms them', async () => {
      await insertUser('cli-unconfirmed@example.ch', 'old-password', { confirmed: false })
      const r = await runCli(['cli-unconfirmed@example.ch'], 'brand-new-pw\n')
      assert.equal(r.code, 0, r.err)
      assert.match(r.err, /never confirmed/)
      assert.equal((await signIn(makeAuth(), 'cli-unconfirmed@example.ch', 'brand-new-pw')).status, 400)
      const r2 = await runCli(['cli-unconfirmed@example.ch', '--confirm-email'], 'brand-new-pw\n')
      assert.equal(r2.code, 0, r2.err)
      assert.doesNotMatch(r2.err, /never confirmed/)
      assert.equal((await signIn(makeAuth(), 'cli-unconfirmed@example.ch', 'brand-new-pw')).status, 200)
      assert.equal((await runCli(['a@b.ch', '--revoke-only', '--confirm-email'])).code, 2)
    })

    it('--generate prints a new password; unknown users and bad usage fail', async () => {
      await insertUser('cli-gen@example.ch', 'old-password')
      const r = await runCli(['cli-gen@example.ch', '--generate'])
      assert.equal(r.code, 0, r.err)
      const pw = /Generated password: (\S+)/.exec(r.out)?.[1]
      assert.equal(pw?.length, 20)
      assert.equal((await signIn(makeAuth(), 'cli-gen@example.ch', pw)).status, 200)
      assert.equal((await runCli(['ghost@example.ch'], 'whatever123\n')).code, 1)
      assert.equal((await runCli([])).code, 2)
      assert.equal((await runCli(['a@b.ch', '--bogus'])).code, 2)
      const short = await runCli(['cli-gen@example.ch'], '123\n')
      assert.equal(short.code, 1)
      assert.match(short.err, /at least 10/)
    })
  })
})
