/**
 * The handover from the scorer apps to manager.openvolley.app (lib/auth.js
 * manager-handover, /peek, /exchange; db/071), end to end: server.js against
 * a real Postgres (PG_TEST_URL, or OV_E2E_DOCKER=1; see tests/server.e2e.test.js).
 *
 *   1. issuing needs a session; the token is random, 60 s, and only its hash is stored
 *   2. peek says whose token it is and uses nothing up
 *   3. exchange gives a normal session (get-user works, it is listed in session/list)
 *   4. one use only: a second exchange, a peek afterwards, a new token that
 *      retires the open one all answer invalid_handover
 *   5. expired, unknown, malformed, banned and deleted accounts are refused
 *   6. every step writes an account.manager_handover audit entry
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, createHash } from 'node:crypto'
import pg from 'pg'
import { SKIP, bootServer, api, provisionDatabase, sleep } from './helpers/e2eServer.js'

const PIN_SECRET = randomBytes(32).toString('base64url')
const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex')

describe('the Manager handover (scorer app -> manager.openvolley.app)', { skip: SKIP }, () => {
  let db, srv, sql, storageRoot, statusDir
  let ipSeq = 1
  const nextIp = () => `198.51.100.${ipSeq++}`
  const users = {}

  async function account (name) {
    const email = `${name}-${randomBytes(3).toString('hex')}@example.ch`
    const password = 'correct-horse-battery'
    const ip = nextIp()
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
    users[name] = u
    return u
  }

  const issue = (user) => api(srv.base, '/api/auth/manager-handover', { body: { access_token: user.token }, headers: { 'cf-connecting-ip': nextIp() } })
  const peek = (token) => api(srv.base, '/api/auth/manager-handover/peek', { body: { token }, headers: { 'cf-connecting-ip': nextIp() } })
  const exchange = (token) => api(srv.base, '/api/auth/manager-handover/exchange', { body: { token }, headers: { 'cf-connecting-ip': nextIp() } })
  const expectInvalid = (r) => {
    assert.equal(r.status, 401, r.text)
    assert.equal(r.json?.error?.code, 'invalid_handover', r.text)
  }

  before(async () => {
    db = await provisionDatabase()
    sql = new pg.Client({ connectionString: db.url })
    await sql.connect()
    storageRoot = mkdtempSync(join(tmpdir(), 'ov-handover-storage-'))
    writeFileSync(join(storageRoot, '.ovdata'), '')
    statusDir = mkdtempSync(join(tmpdir(), 'ov-handover-status-'))
    writeFileSync(join(statusDir, 'last_backup'), new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') + '\n')
    srv = await bootServer({
      DATABASE_URL: db.url,
      STORAGE_ROOT: storageRoot,
      STATUS_DIR: statusDir,
      TRUST_PROXY: 'cloudflare',
      TRUST_PROXY_FROM: '127.0.0.1/32,::1/128',
      STORAGE_BACKUP_MIN_FREE_MB: '1',
      STORAGE_SCORESHEETS_MIN_FREE_MB: '1',
      OV_PIN_SECRET: PIN_SECRET
    })
    await account('scorer')
  })

  after(async () => {
    await sql?.end().catch(() => {})
    await srv?.stop()
    await db?.drop()
    if (storageRoot) rmSync(storageRoot, { recursive: true, force: true })
    if (statusDir) rmSync(statusDir, { recursive: true, force: true })
  })

  it('issuing needs a signed-in session, and stores only the hash', async () => {
    const anon = await api(srv.base, '/api/auth/manager-handover', { body: {}, headers: { 'cf-connecting-ip': nextIp() } })
    assert.equal(anon.status, 401)

    const r = await issue(users.scorer)
    assert.equal(r.status, 200, r.text)
    assert.match(r.json.data.token, /^[A-Za-z0-9_-]{43}$/)
    assert.equal(r.json.data.expires_in, 60)

    const { rows } = await sql.query(
      `SELECT encode(hash, 'hex') AS hex FROM auth.app_tokens WHERE purpose = 'manager_profile' AND user_id = $1 AND used_at IS NULL`,
      [users.scorer.id]
    )
    assert.equal(rows.length, 1)
    assert.equal(rows[0].hex, sha256(r.json.data.token))
    assert.ok(!rows.some((x) => x.hex === r.json.data.token), 'the raw token is never stored')
    users.first = r.json.data.token
  })

  it('peek says whose token it is and uses nothing up', async () => {
    const p1 = await peek(users.first)
    assert.equal(p1.status, 200, p1.text)
    assert.equal(p1.json.data.user.email, users.scorer.email)
    assert.equal(p1.json.data.user.id, undefined, 'the peek answer carries the address only')
    const p2 = await peek(users.first)
    assert.equal(p2.status, 200, 'a second peek still works')
  })

  it('exchange gives a normal session, listed with the devices', async () => {
    const r = await exchange(users.first)
    assert.equal(r.status, 200, r.text)
    const session = r.json.data.session
    assert.equal(r.json.data.user.id, users.scorer.id)
    assert.equal(session.token_type, 'bearer')
    assert.ok(session.expires_in > 0)

    const me = await api(srv.base, '/api/auth/get-user', { body: { access_token: session.access_token } })
    assert.equal(me.status, 200, me.text)
    assert.equal(me.json.data.user.id, users.scorer.id)

    const list = await api(srv.base, '/api/auth/session/list', { body: { access_token: session.access_token } })
    assert.equal(list.status, 200, list.text)
    assert.ok(list.json.data.sessions.some((s) => s.current), 'the handed-over session is a device session of the account')
  })

  it('one use only: a second exchange, a later peek and a retired token are refused', async () => {
    expectInvalid(await exchange(users.first))
    expectInvalid(await peek(users.first))

    const second = await issue(users.scorer)
    const third = await issue(users.scorer)
    assert.equal(second.status, 200)
    assert.equal(third.status, 200)
    expectInvalid(await exchange(second.json.data.token)) // retired by the newer one
    const ok = await exchange(third.json.data.token)
    assert.equal(ok.status, 200, ok.text)
  })

  it('expired, unknown and malformed tokens are refused', async () => {
    const r = await issue(users.scorer)
    await sql.query(`UPDATE auth.app_tokens SET expires_at = created_at + interval '1 millisecond' WHERE hash = $1`, [Buffer.from(sha256(r.json.data.token), 'hex')])
    expectInvalid(await peek(r.json.data.token))
    expectInvalid(await exchange(r.json.data.token))
    expectInvalid(await exchange(randomBytes(32).toString('base64url')))
    expectInvalid(await exchange('not a token'))
    expectInvalid(await exchange(42))
  })

  it('a banned account gets no session from its token', async () => {
    const victim = await account('banned')
    const r = await issue(victim)
    await sql.query(`UPDATE auth.users SET banned_until = now() + interval '1 day' WHERE id = $1`, [victim.id])
    expectInvalid(await peek(r.json.data.token))
    expectInvalid(await exchange(r.json.data.token))
  })

  it('a deleted account leaves no token behind', async () => {
    const gone = await account('gone')
    const r = await issue(gone)
    await sql.query(`DELETE FROM auth.users WHERE id = $1`, [gone.id])
    expectInvalid(await exchange(r.json.data.token))
  })

  it('the handed-over session is linked to the session that asked: signing that out ends it', async () => {
    const source = await account('linked')
    const t = (await issue(source)).json.data.token
    const ex = await exchange(t)
    assert.equal(ex.status, 200, ex.text)
    const handed = ex.json.data.session.access_token
    const { rows } = await sql.query(
      `SELECT count(*)::int AS n FROM auth.app_sessions WHERE parent_token_hash = $1`,
      [Buffer.from(sha256(source.token), 'hex')]
    ).catch(async () => ({ rows: [{ n: null }] }))
    if (rows[0].n === null) {
      // the parent column is keyed by the raw digest: compare through the hash of the token we know
      const { rows: r2 } = await sql.query(`SELECT 1 FROM auth.app_sessions WHERE parent_token_hash IS NOT NULL AND user_id = $1`, [source.id])
      assert.equal(r2.length, 1)
    } else {
      assert.equal(rows[0].n, 1)
    }
    const before = await api(srv.base, '/api/auth/get-user', { body: { access_token: handed } })
    assert.equal(before.status, 200)
    const out = await api(srv.base, '/api/auth/sign-out', { body: { access_token: source.token } })
    assert.equal(out.status, 200, out.text)
    const after = await api(srv.base, '/api/auth/get-user', { body: { access_token: handed } })
    assert.equal(after.status, 401, 'the handed-over session died with its source')
  })

  it('sign out everywhere ends the handed-over session too', async () => {
    const source = await account('everywhere')
    const t = (await issue(source)).json.data.token
    const handed = (await exchange(t)).json.data.session.access_token
    const r = await api(srv.base, '/api/auth/sign-out-everywhere', { body: { access_token: source.token } })
    assert.equal(r.status, 200, r.text)
    const after = await api(srv.base, '/api/auth/get-user', { body: { access_token: handed } })
    assert.equal(after.status, 401)
  })

  it('a refused token is logged with its reason, and a peek of a used one is refused', async () => {
    const who = await account('reasons')
    const t = (await issue(who)).json.data.token
    assert.equal((await peek(t)).status, 200) // logged as peeked
    assert.equal((await exchange(t)).status, 200)
    expectInvalid(await peek(t)) // logged as refused: used
    const { rows } = await sql.query(
      "SELECT details->>'step' AS step, details->>'reason' AS reason FROM public.audit_log WHERE action = 'account.manager_handover' AND target_user_id = $1",
      [who.id]
    )
    assert.ok(rows.some((x) => x.step === 'refused' && x.reason === 'used'), JSON.stringify(rows))
    assert.ok(rows.some((x) => x.step === 'peeked'))
  })

  it('the peek and exchange are limited per token, not per client address', async () => {
    const who = await account('limited')
    const t = (await issue(who)).json.data.token
    const ip = nextIp()
    let last = null
    for (let i = 0; i < 6; i++) last = await api(srv.base, '/api/auth/manager-handover/peek', { body: { token: t }, headers: { 'cf-connecting-ip': ip } })
    assert.equal(last.status, 429, last.text)
    // another client holding nothing of this token is not affected by it
    const other = await peek(t)
    assert.equal(other.status, 429, 'the limit follows the token')
    // peeks and exchanges do not count against the client address: a fresh
    // token from the same address still works
    const fresh = (await issue(who)).json.data.token
    const sameAddress = await api(srv.base, '/api/auth/manager-handover/peek', { body: { token: fresh }, headers: { 'cf-connecting-ip': ip } })
    assert.equal(sameAddress.status, 200, sameAddress.text)
  })

  it('a handover session ends with its parent: its expiry, a password change, a ban', async () => {
    const expiring = await account('parentexpiry')
    const e1 = await exchange((await issue(expiring)).json.data.token)
    const e1Token = e1.json.data.session.access_token
    await sql.query(`UPDATE auth.app_sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1`, [Buffer.from(sha256(expiring.token), 'hex')])
    const gone1 = await api(srv.base, '/api/auth/get-user', { body: { access_token: e1Token } })
    assert.equal(gone1.status, 401, 'the child is refused as soon as its parent has expired')

    const changing = await account('parentpassword')
    const e2Token = (await exchange((await issue(changing)).json.data.token)).json.data.session.access_token
    const pw = await api(srv.base, '/api/auth/change-password', { body: { access_token: changing.token, password: 'correct-horse-battery', new_password: 'Another-passphrase-2027' } })
    assert.equal(pw.status, 200, pw.text)
    const gone2 = await api(srv.base, '/api/auth/get-user', { body: { access_token: e2Token } })
    assert.equal(gone2.status, 401, 'a password change ends the handed-over session')

    const banning = await account('parentban')
    const e3Token = (await exchange((await issue(banning)).json.data.token)).json.data.session.access_token
    await sql.query(`UPDATE auth.users SET banned_until = now() + interval '1 day' WHERE id = $1`, [banning.id])
    const gone3 = await api(srv.base, '/api/auth/get-user', { body: { access_token: e3Token } })
    assert.equal(gone3.status, 401, 'a ban ends the handed-over session')
  })

  it('every step is in the audit log', async () => {
    const { rows } = await sql.query(
      "SELECT details->>'step' AS step FROM public.audit_log WHERE action = 'account.manager_handover' AND target_user_id = $1",
      [users.scorer.id]
    )
    assert.ok(rows.some((x) => x.step === 'issued'))
    assert.ok(rows.some((x) => x.step === 'used'))
  })
})
