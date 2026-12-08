/**
 * The technical log (db/068, lib/supportLogs.js): the always-on click log of
 * signed-in devices (read in the Activity tab, merged with the activity log)
 * and "Send to support" (anyone; read in the Errors tab by super admins).
 *
 * Unit tests run always; the database ones need PG_TEST_URL, the end-to-end
 * ones PG_TEST_URL or OV_E2E_DOCKER=1 (tests/helpers/pgTestDb.js).
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { SKIP_PG, createTestDatabase, quietLogger, grantRoles } from './helpers/pgTestDb.js'
import { SKIP, bootServer, api, provisionDatabase, sleep } from './helpers/e2eServer.js'
import {
  checkClickLine, checkMeta, newestLines, newReference, cleanNote, createSupportLogs,
  RETENTION_DAYS, SUPPORT_MAX_LINES
} from '../lib/supportLogs.js'
import { createActivityLog, parseCursor } from '../lib/activityLog.js'

const DAY = 24 * 60 * 60 * 1000
let seqN = 0
const line = (k = 'ui.click', over = {}) => JSON.stringify({
  ts: new Date().toISOString(), m: 1, sid: 'k3f9a2', seq: ++seqN, src: 'page', k, a: 1, d: { tag: 'button', id: 'point-a' }, ...over
})

describe('support logs: checking', () => {
  it('takes the light log\'s kinds only, and masks d again', () => {
    for (const k of ['ui.click', 'ui.key', 'dialog.open', 'dialog.close', 'action.commit', 'action.start', 'page.load', 'page.hide', 'page.show', 'page.reload_request', 'page.error', 'page.rejection', 'page.resource_error']) {
      assert.ok(checkClickLine(line(k)), k)
    }
    for (const k of ['geo.box', 'css.vars', 'react.commits', 'db.tx', 'perf.longtask', 'dialog.content', 'page.visibility', 'diag.dropped', 'x']) {
      assert.equal(checkClickLine(line(k)), null, k)
    }
    const r = checkClickLine(line('ui.click', { d: { id: 'mail anna@example.ch pin 123456', pin: '1234', nested: { token: 'abc', ok: true } } }))
    assert.equal(r.data.id, 'mail [email] pin [redacted]')
    assert.equal(r.data.pin, undefined)
    assert.deepEqual(r.data.nested, { ok: true })
  })

  it('refuses what is not a line, and lines older than the retention', () => {
    assert.equal(checkClickLine('not json'), null)
    assert.equal(checkClickLine(JSON.stringify([1])), null)
    assert.equal(checkClickLine(line('ui.click', { sid: 'BAD SID' })), null)
    assert.equal(checkClickLine(line('ui.click', { seq: -1 })), null)
    assert.equal(checkClickLine(line('ui.click', { ts: 'yesterday' })), null)
    assert.equal(checkClickLine(line('ui.click', { ts: new Date(Date.now() - (RETENTION_DAYS + 1) * DAY).toISOString() })), null)
    assert.equal(checkClickLine('{"k":"ui.click"' + ' '.repeat(9000) + '}'), null)
    // a device clock far ahead is cut back to a day
    const ahead = checkClickLine(line('ui.click', { ts: new Date(Date.now() + 10 * DAY).toISOString() }))
    assert.ok(Date.parse(ahead.client_ts) <= Date.now() + DAY + 1000)
    // big data is cut, not refused
    assert.deepEqual(checkClickLine(line('ui.click', { d: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, 'x'.repeat(150)])) })).data, { _truncated: true })
  })

  it('the device meta: known apps and tools, short ids', () => {
    assert.deepEqual(checkMeta({}).meta, { device_id: null, app: 'indoor', tool: 'scorer', app_version: null, platform: null })
    assert.equal(checkMeta({ device_id: randomUUID(), app: 'beach', tool: 'manager', app_version: '26.12.0 (abc1234)', platform: 'tauri-linux' }).meta.tool, 'manager')
    for (const bad of [{ app: 'x' }, { tool: 'admin' }, { device_id: 'a b' }, { app_version: { toString: 1 } }, { platform: 'x'.repeat(40) }]) {
      assert.ok(checkMeta(bad).error, JSON.stringify(bad))
    }
  })

  it('a support upload keeps the newest lines within the caps, unparsed', () => {
    const text = ['{"a":1}', '', 'anything at all', '{"a":3}'].join('\n')
    assert.deepEqual(newestLines(text), { text: '{"a":1}\nanything at all\n{"a":3}\n', lines: 3, bytes: 32 })
    const many = Array.from({ length: SUPPORT_MAX_LINES + 50 }, (_, i) => `{"n":"${i}"}`).join('\n')
    const kept = newestLines(many)
    assert.equal(kept.lines, SUPPORT_MAX_LINES)
    assert.ok(kept.text.endsWith(`{"n":"${SUPPORT_MAX_LINES + 49}"}\n`))
    assert.ok(kept.text.startsWith('{"n":"50"}\n'))
    const bytes = newestLines('aaaa\nbbbb\ncccc', { maxBytes: 10 })
    assert.equal(bytes.text, 'bbbb\ncccc\n')
    assert.equal(newestLines('\n\n').lines, 0)
  })

  it('references and notes', () => {
    assert.match(newReference(), /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/)
    assert.equal(newReference(() => 0), 'AAAA-AAAA')
    assert.equal(cleanNote(''), null)
    assert.equal(cleanNote('  hi\u0000 there  '), 'hi  there')
    assert.equal(cleanNote('x'.repeat(900)).length, 500)
    assert.equal(cleanNote({ toString: 1 }), undefined)
  })
})

describe('support logs: the store', { skip: SKIP_PG }, () => {
  let tdb, pool, logs, activity, alice, bob
  const audits = []
  const audit = async (_c, entry) => { audits.push(entry) }
  const count = async (sql, values = []) => Number((await pool.query(sql, values)).rows[0].n)

  before(async () => {
    tdb = await createTestDatabase('support_logs')
    pool = new pg.Pool({ connectionString: tdb.url, max: 4 })
    alice = randomUUID()
    bob = randomUUID()
    await pool.query('INSERT INTO auth.users (id, email) VALUES ($1, $2), ($3, $4)', [alice, 'alice-sl@example.ch', bob, 'bob-sl@example.ch'])
    logs = createSupportLogs({ pool, audit, log: quietLogger(), limits: { ip: { max: 3, windowMs: 60000 }, anonymous: { max: 4, windowMs: 60000 } } })
    activity = createActivityLog({ pool, accounts: { audit }, log: quietLogger() })
  })
  after(async () => {
    await pool?.end()
    await tdb?.drop()
  })

  it('click lines: stored once (a batch sent again too), other kinds dropped, signed in only', async () => {
    const lines = [line('ui.click'), line('dialog.open', { d: { title: 'Time-out' } }), line('geo.box'), line('action.commit', { d: { key: 'point' } })]
    const body = { device_id: 'dev-a', app: 'indoor', tool: 'scorer', app_version: '26.12.1', platform: 'web', lines }
    const r = await logs.ingestClicks({ accountId: alice, body })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.deepEqual(r.body.data, { taken: 3, dropped: 1 })
    const again = await logs.ingestClicks({ accountId: alice, body })
    assert.deepEqual(again.body.data, { taken: 0, dropped: 1 })
    assert.equal(await count('SELECT count(*) AS n FROM public.click_log WHERE account_id = $1', [alice]), 3)
    assert.equal((await logs.ingestClicks({ accountId: null, body })).status, 401)
    assert.equal((await logs.ingestClicks({ accountId: alice, body: { lines: 'x' } })).status, 400)
    assert.equal((await logs.ingestClicks({ accountId: alice, body: { lines: Array(501).fill('{}') } })).status, 400)
  })

  it('click lines: an account\'s daily cap', async () => {
    const capped = createSupportLogs({ pool, audit, log: quietLogger(), clickDailyCap: 5 })
    const body = { device_id: 'dev-cap', lines: Array.from({ length: 4 }, () => line('ui.key', { sid: 'capcap' })) }
    assert.deepEqual((await capped.ingestClicks({ accountId: bob, body })).body.data, { taken: 4, dropped: 0 })
    const more = { device_id: 'dev-cap', lines: Array.from({ length: 4 }, () => line('ui.key', { sid: 'capcap' })) }
    assert.deepEqual((await capped.ingestClicks({ accountId: bob, body: more })).body.data, { taken: 1, dropped: 3 })
  })

  it('the Activity tab: what=clicks|all, one order across both tables, pages that meet', async () => {
    const t0 = Date.now() - 60000
    const at = (s) => new Date(t0 + s * 1000).toISOString()
    const uid = () => randomUUID()
    // activity entries at 1, 3, 5 s; click lines at 2, 3, 4 s (one at the same moment as an entry)
    for (const s of [1, 3, 5]) {
      await pool.query(
        `INSERT INTO public.activity_log (uid, client_ts, app, account_id, uploader_id, device_id, kind, level, data)
         VALUES ($1, $2, 'indoor', $3, $3, 'dev-m', 'app.start', 'info', '{}')`, [uid(), at(s), alice])
    }
    const clicks = [2, 3, 4].map((s, i) => line('ui.click', { ts: at(s), sid: 'merge1', seq: i + 1 }))
    assert.equal((await logs.ingestClicks({ accountId: alice, body: { device_id: 'dev-m', lines: clicks } })).body.data.taken, 3)
    const page = async (q) => activity.adminList({ actorId: bob, query: new URLSearchParams(q) })

    const all = await page({ what: 'all', device: 'dev-m', limit: '10' })
    assert.equal(all.status, 200, JSON.stringify(all.body))
    const order = all.body.data.entries.map((e) => `${e.source}@${new Date(e.client_ts).getTime() - t0}`)
    assert.deepEqual(order, ['activity@5000', 'click@4000', 'click@3000', 'activity@3000', 'click@2000', 'activity@1000'])
    const c = all.body.data.entries[1]
    assert.equal(c.kind, 'ui.click')
    assert.equal(c.data.sid, 'merge1')
    assert.equal(c.data.d.id, 'point-a')
    assert.equal(c.account_email, 'alice-sl@example.ch')

    // two rows a page: the same six, each once
    const seen = []
    let before = null
    for (let i = 0; i < 5; i++) {
      const p = await page({ what: 'all', device: 'dev-m', limit: '2', ...(before ? { before } : {}) })
      assert.ok(p.body.data, JSON.stringify(p.body))
      seen.push(...p.body.data.entries.map((e) => `${e.source}@${new Date(e.client_ts).getTime() - t0}`))
      before = p.body.data.next
      if (!before) break
    }
    assert.deepEqual(seen, order)
    assert.deepEqual(parseCursor('1_2_c'), { us: '1', id: '2', src: 'c' })

    const onlyClicks = await page({ what: 'clicks', device: 'dev-m' })
    assert.deepEqual(onlyClicks.body.data.entries.map((e) => e.source), ['click', 'click', 'click'])
    // the activity list as before: no source, no click line
    const plain = await page({ device: 'dev-m' })
    assert.equal(plain.body.data.entries.length, 3)
    assert.equal(plain.body.data.entries[0].source, undefined)
    // a match, a kind or a level: no click line has one
    assert.equal((await page({ what: 'clicks', device: 'dev-m', kind: 'app.' })).body.data.entries.length, 0)
    assert.equal((await page({ what: 'nope' })).status, 400)
    assert.equal((await page({ device: 'a b' })).status, 400)
    // a device read is audited like an account's
    assert.ok(audits.some((a) => a.action === 'activity.read' && a.details.device === 'dev-m'))

    // delete on request: what the list shows
    const del = await activity.adminDelete({ actorId: bob, query: new URLSearchParams({ device: 'dev-m', what: 'clicks', confirm: 'yes' }) })
    assert.deepEqual(del.body.data, { deleted: 3 })
    assert.equal((await page({ what: 'all', device: 'dev-m' })).body.data.entries.length, 3)
    assert.equal((await activity.adminDelete({ actorId: bob, query: new URLSearchParams({ what: 'all', confirm: 'yes' }) })).status, 400)
  })

  it('send to support: stored gzipped with a reference; limits per address and for uploads without a session', async () => {
    const text = [line('ui.click'), line('geo.box'), 'anything'].join('\n')
    const r = await logs.upload({ body: { text, note: 'The timeout dialog flashed', device_id: 'dev-s', app_version: '26.12.1', platform: 'android' }, accountId: null, ipKey: 'ip-1' })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.match(r.body.data.reference, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/)
    const { rows: [row] } = await pool.query('SELECT * FROM public.support_logs WHERE reference = $1', [r.body.data.reference])
    assert.equal(row.line_count, 3)
    assert.equal(row.account_id, null)
    assert.equal(row.note, 'The timeout dialog flashed')
    assert.equal(gunzipSync(row.lines_gz).toString('utf8'), text + '\n')
    // per address (3 an hour here), then the shared window of uploads without a session (4)
    assert.equal((await logs.upload({ body: { text }, ipKey: 'ip-1' })).status, 200)
    assert.equal((await logs.upload({ body: { text }, ipKey: 'ip-1' })).status, 200)
    assert.equal((await logs.upload({ body: { text }, ipKey: 'ip-1' })).status, 429)
    assert.equal((await logs.upload({ body: { text }, ipKey: 'ip-2' })).status, 200)
    assert.equal((await logs.upload({ body: { text }, ipKey: 'ip-3' })).status, 429)
    // signed in: the account's own window
    const mine = await logs.upload({ body: { text }, accountId: bob, ipKey: 'ip-4' })
    assert.equal(mine.status, 200)
    assert.equal((await pool.query('SELECT account_id FROM public.support_logs WHERE reference = $1', [mine.body.data.reference])).rows[0].account_id, bob)
    for (const body of [{}, { text: 5 }, { text: '\n' }, { text, note: ['x'] }, { text, app: 'x' }]) {
      assert.equal((await logs.upload({ body, ipKey: `bad-${randomBytes(2).toString('hex')}` })).status, 400, JSON.stringify(body))
    }
  })

  it('send to support: the store\'s ceiling', async () => {
    const full = createSupportLogs({ pool, audit, log: quietLogger(), maxStoreBytes: 1 })
    const r = await full.upload({ body: { text: line() }, accountId: alice })
    assert.equal(r.status, 507)
    assert.equal(r.body.error.code, 'OV_SUPPORT_FULL')
  })

  it('the Errors tab: list (audited when it names accounts), download (audited), delete (audited)', async () => {
    audits.length = 0
    const list = await logs.list({ actorId: alice, query: new URLSearchParams() })
    assert.equal(list.status, 200)
    const named = list.body.data.logs.find((l) => l.account_id === bob)
    assert.equal(named.account_email, 'bob-sl@example.ch')
    assert.equal(named.lines_gz, undefined)
    assert.ok(audits.some((a) => a.action === 'support_log.read' && a.details.list))
    const anon = list.body.data.logs.find((l) => l.note === 'The timeout dialog flashed')
    const file = await logs.download({ actorId: alice, id: anon.id })
    assert.equal(file.status, 200)
    assert.match(file.file.filename, new RegExp(`^openvolley-support-\\d{4}-\\d{2}-\\d{2}-${anon.reference}\\.jsonl$`))
    assert.equal(file.file.disposition, 'attachment')
    assert.equal(file.file.data.toString('utf8').split('\n').length, 4)
    assert.ok(audits.some((a) => a.action === 'support_log.read' && a.details.reference === anon.reference))
    assert.equal((await logs.download({ actorId: alice, id: randomUUID() })).status, 404)
    assert.equal((await logs.download({ actorId: alice, id: 'nope' })).status, 404)
    const gone = await logs.remove({ actorId: alice, id: anon.id })
    assert.deepEqual(gone.body.data, { deleted: 1 })
    assert.ok(audits.some((a) => a.action === 'support_log.delete' && a.details.reference === anon.reference))
    assert.equal((await logs.remove({ actorId: alice, id: anon.id })).status, 404)
    const paged = await logs.list({ actorId: alice, query: new URLSearchParams({ limit: '1' }) })
    assert.equal(paged.body.data.logs.length, 1)
    assert.ok(paged.body.data.next)
    assert.equal((await logs.list({ actorId: alice, query: new URLSearchParams({ before: 'nope' }) })).status, 400)
  })

  it('retention: 90 days for both; an account\'s go with it', async () => {
    const old = new Date(Date.now() - (RETENTION_DAYS + 2) * DAY).toISOString()
    await pool.query(`INSERT INTO public.click_log (client_ts, account_id, sid, seq, kind) VALUES ($1, $2, 'oldold', 1, 'ui.click')`, [old, alice])
    await pool.query(`INSERT INTO public.support_logs (created_at, reference, line_count, bytes, lines_gz) VALUES ($1, 'ZZZZ-ZZZZ', 1, 1, '\\x00')`, [old])
    const before = await count('SELECT count(*) AS n FROM public.click_log')
    const r = await logs.purge({ chunk: 1 })
    assert.equal(r.clicks, 1)
    assert.equal(r.supportLogs, 1)
    assert.equal(await count('SELECT count(*) AS n FROM public.click_log'), before - 1)
    await pool.query('DELETE FROM auth.users WHERE id = $1', [bob])
    assert.equal(await count('SELECT count(*) AS n FROM public.click_log WHERE account_id = $1', [bob]), 0)
    assert.equal(await count('SELECT count(*) AS n FROM public.support_logs WHERE account_id = $1', [bob]), 0)
  })
})

describe('support logs end to end', { skip: SKIP }, () => {
  let db, srv, sql, storageRoot, statusDir
  let ipSeq = 1
  const nextIp = () => `198.51.100.${ipSeq++}`
  const users = {}
  const call = (user, method, path, body, ip = nextIp()) => api(srv.base, path, { method, token: user?.token, body, proto: null, headers: { 'cf-connecting-ip': ip } })

  async function account (name, roles) {
    const email = `${name.toLowerCase()}-${randomBytes(3).toString('hex')}@example.test`
    const password = 'correct-horse-battery'
    const up = await call(null, 'POST', '/api/auth/sign-up', { email, password, metadata: { first_name: name, last_name: 'Tester' } })
    assert.equal(up.status, 200, up.text)
    let r
    for (let i = 0; i < 10; i++) {
      r = await call(null, 'POST', '/api/auth/sign-in', { email, password })
      if (!(r.status === 503 && r.json?.error?.code === 'auth_busy')) break
      await sleep(1100)
    }
    assert.equal(r.status, 200, r.text)
    const u = { email, token: r.json.data.session.access_token, id: r.json.data.user.id }
    if (roles.length) await grantRoles(sql, u.id, roles)
    users[name] = u
  }

  before(async () => {
    db = await provisionDatabase()
    sql = new pg.Client({ connectionString: db.url })
    await sql.connect()
    storageRoot = mkdtempSync(join(tmpdir(), 'ov-sl-storage-'))
    writeFileSync(join(storageRoot, '.ovdata'), '')
    statusDir = mkdtempSync(join(tmpdir(), 'ov-sl-status-'))
    srv = await bootServer({
      DATABASE_URL: db.appUrl(),
      STORAGE_ROOT: storageRoot,
      STATUS_DIR: statusDir,
      TRUST_PROXY: 'cloudflare',
      TRUST_PROXY_FROM: '127.0.0.1/32,::1/128',
      ERROR_ALERTS: 'off',
      ERROR_SOURCE_MAPS: 'off'
    })
    await account('Root', ['admin', 'super_admin'])
    await account('Admin', ['admin'])
    await account('Scorer', ['scorer'])
  })
  after(async () => {
    await sql?.end().catch(() => {})
    await srv?.stop()
    await db?.drop()
    for (const d of [storageRoot, statusDir]) if (d) rmSync(d, { recursive: true, force: true })
  })

  it('the click log: signed in only; read in the Activity tab by admins', async () => {
    const body = { device_id: 'dev-e2e', app_version: '26.12.1', platform: 'web', tool: 'manager', lines: [line('ui.click'), line('page.load')] }
    assert.equal((await call(null, 'POST', '/api/click-log', body)).status, 401)
    const r = await call(users.Scorer, 'POST', '/api/click-log', body)
    assert.equal(r.status, 200, r.text)
    assert.deepEqual(r.json.data, { taken: 2, dropped: 0 })
    assert.equal((await call(users.Scorer, 'GET', `/api/admin/activity?what=clicks&account=${users.Scorer.id}`)).status, 403)
    const list = await call(users.Admin, 'GET', `/api/admin/activity?what=all&account=${users.Scorer.id}`)
    assert.equal(list.status, 200, list.text)
    assert.deepEqual(list.json.data.entries.map((e) => e.kind).sort(), ['page.load', 'ui.click'])
    assert.equal(list.json.data.entries[0].data.tool, 'manager')
    const csv = await fetch(`${srv.base}/api/admin/activity/export?what=clicks&account=${users.Scorer.id}&format=ndjson`, { headers: { Authorization: `Bearer ${users.Admin.token}` } })
    assert.equal(csv.status, 200)
    assert.equal((await csv.text()).trim().split('\n').length, 2)
  })

  it('send to support: anyone; the Errors tab for super admins only', async () => {
    const up = await call(null, 'POST', '/api/support/logs', { text: [line(), line('geo.box')].join('\n'), note: 'Scoreboard pulsed', app_version: '26.12.1' })
    assert.equal(up.status, 200, up.text)
    const ref = up.json.data.reference
    const signed = await call(users.Scorer, 'POST', '/api/support/logs', { text: line(), tool: 'manager' })
    assert.equal(signed.status, 200, signed.text)
    assert.equal((await call(users.Admin, 'GET', '/api/admin/support-logs')).status, 403)
    const list = await call(users.Root, 'GET', '/api/admin/support-logs')
    assert.equal(list.status, 200, list.text)
    const row = list.json.data.logs.find((l) => l.reference === ref)
    assert.equal(row.note, 'Scoreboard pulsed')
    assert.equal(row.line_count, 2)
    assert.equal(list.json.data.logs.find((l) => l.reference === signed.json.data.reference).account_email, users.Scorer.email)
    const file = await fetch(`${srv.base}/api/admin/support-logs/${row.id}/download`, { headers: { Authorization: `Bearer ${users.Root.token}` } })
    assert.equal(file.status, 200)
    assert.match(file.headers.get('content-type'), /application\/x-ndjson/)
    assert.match(file.headers.get('content-disposition'), new RegExp(`attachment; filename="openvolley-support-.*-${ref}\\.jsonl"`))
    assert.equal((await file.text()).trim().split('\n').length, 2)
    // the Data tab never pages the stored lines (up to 4 MB a row)
    const data = await call(users.Root, 'GET', '/api/admin/data/tables/support_logs')
    assert.equal(data.status, 200, data.text)
    assert.ok(data.json.data.rows.length >= 2)
    assert.ok(data.json.data.rows.every((r) => !('lines_gz' in r) && r.reference))
    assert.equal((await call(users.Admin, 'DELETE', `/api/admin/support-logs/${row.id}`)).status, 403)
    assert.equal((await call(users.Root, 'POST', `/api/admin/support-logs/${row.id}`)).status, 405)
    assert.equal((await call(users.Root, 'DELETE', `/api/admin/support-logs/${row.id}`)).status, 200)
    const { rows } = await sql.query(`SELECT action, details FROM public.audit_log WHERE action LIKE 'support_log.%' ORDER BY id`)
    assert.deepEqual([...new Set(rows.map((r) => r.action))], ['support_log.read', 'support_log.delete'])
    // too big a body is refused before it is read in full
    // (413, or the connection closed while the client still writes)
    let huge
    try {
      huge = (await call(null, 'POST', '/api/support/logs', { text: 'x'.repeat(8 * 1024 * 1024) })).status
    } catch (err) {
      huge = err?.cause?.code || String(err)
    }
    assert.ok([413, 'EPIPE', 'ECONNRESET', 'UND_ERR_SOCKET'].includes(huge), String(huge))
  })
})
