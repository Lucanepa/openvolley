/**
 * Photo of a list from another device on the cloud backend: the whole way over
 * HTTP, the phone page, CORS, and nothing of it in the server output.
 * Needs PG_TEST_URL or OV_E2E_DOCKER=1 (tests/helpers/e2eServer.js).
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { SKIP, bootServer, provisionDatabase } from './helpers/e2eServer.js'

describe('photo from another device, cloud backend', { skip: SKIP }, () => {
  let db, srv, dir, base
  before(async () => {
    db = await provisionDatabase()
    dir = mkdtempSync(join(tmpdir(), 'ov-photo-'))
    srv = await bootServer({ DATABASE_URL: db.url, STORAGE_ROOT: dir, STATUS_DIR: dir })
    base = `http://127.0.0.1:${srv.port}`
  })
  after(async () => {
    await srv?.stop?.()
    await db?.drop?.()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })
  const post = (path, body, headers = {}) => fetch(`${base}/api/photo/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })

  it('start, send, wait, take once', async () => {
    const start = await post('start', {}, { Origin: 'https://app.openvolley.app' })
    assert.equal(start.status, 201)
    assert.equal(start.headers.get('access-control-allow-origin'), 'https://app.openvolley.app')
    const s = await start.json()
    const picture = randomBytes(200_000)
    const send = (headers) => fetch(`${base}/api/photo/send`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...headers }, body: picture })
    assert.equal((await send({ 'X-OV-Photo': 'x'.repeat(43) })).status, 404)
    assert.equal((await send({ 'X-OV-Photo': s.token })).status, 200)
    assert.equal((await send({ 'X-OV-Photo': s.token })).status, 409)
    assert.equal((await (await post('wait', { watch: s.watch, known: 'pending' })).json()).state, 'sent')
    const got = await post('take', { watch: s.watch })
    assert.equal(got.headers.get('cache-control'), 'no-store')
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), picture)
    assert.equal((await post('take', { watch: s.watch })).status, 404)
    assert.ok(![s.token, s.watch].some((x) => srv.output.join('').includes(x)))
  })

  it('a foreign site may not call it; a non-JSON start is refused', async () => {
    assert.equal((await post('start', {}, { Origin: 'https://evil.example' })).status, 403)
    assert.equal((await fetch(`${base}/api/photo/start`, { method: 'POST', body: 'x' })).status, 400)
  })

  it('the phone page and its files, with their own CSP', async () => {
    for (const [path, type] of [['/photo', 'text/html'], ['/photo/photo.js', 'text/javascript'], ['/photo/photo.css', 'text/css']]) {
      const r = await fetch(base + path)
      assert.equal(r.status, 200)
      assert.ok(r.headers.get('content-type').startsWith(type))
      assert.match(r.headers.get('content-security-policy'), /default-src 'none'.*img-src 'self' blob:/)
      assert.equal(r.headers.get('referrer-policy'), 'no-referrer')
    }
  })
})
