// live-check.mjs against local pages: node --test e2e-ui/live-check.test.mjs
// (needs Playwright and Chromium, see lib.mjs).
import { after, before, it } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const PAGES = {
  '/ok': '<div id="root">Hello</div><script>fetch("/post", { method: "POST", body: "x" }).catch(() => {})</script>',
  '/late': '<div id="root"></div><script>setTimeout(() => { root.textContent = "Hello" }, 500)</script>',
  '/empty': '<div id="root"></div>',
  '/crash': '<div id="root"><div role="alert"><h1>Something went wrong</h1></div></div>',
  '/error': '<div id="root">Hello</div><script>setTimeout(() => { throw new Error("boom") }, 100)</script>'
}
const seen = []
let server
let flaky = 0
before(async () => {
  server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`)
    const page = PAGES[req.url] || (req.url === '/flaky' && ++flaky > 1 ? PAGES['/ok'] : null)
    res.writeHead(page ? 200 : 500, { 'Content-Type': 'text/html' }).end(page ? `<!doctype html><body>${page}` : 'down')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
})
after(() => server.close())
const check = (...paths) => new Promise((resolve) => {
  const p = spawn(process.execPath, [fileURLToPath(new URL('./live-check.mjs', import.meta.url)), ...paths.map((x) => `http://127.0.0.1:${server.address().port}${x}`)], { env: { ...process.env, LIVE_CHECK_WAIT_MS: '10', LIVE_CHECK_PAGE_MS: '3000' } })
  let out = ''
  p.stdout.on('data', (d) => { out += d }); p.stderr.on('data', (d) => { out += d })
  p.on('close', (code) => resolve({ code, out }))
})

it('pages that show something pass, and nothing but GET leaves the browser', async () => {
  const r = await check('/ok', '/late', '/flaky')
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /3 pages work/)
  assert.equal(seen.some((s) => !s.startsWith('GET ')), false, seen.join())
})
for (const [path, why] of [['/empty', 'an empty page'], ['/crash', 'the crash screen'], ['/error', 'a script error: Error: boom'], ['/down', 'HTTP 500']]) {
  it(`${path}: ${why}`, async () => {
    const r = await check(path)
    assert.equal(r.code, 1, r.out)
    assert.ok(r.out.includes(why), r.out)
  })
}
