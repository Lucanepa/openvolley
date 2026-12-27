#!/usr/bin/env node
// Opens the live web apps in a real browser and fails when one shows no page:
// an error answer, an empty page, the crash screen, or a script error. Reads
// only: nothing is signed in, typed or sent, and every request that is not a
// GET is stopped before it leaves the browser.
//
//   node e2e-ui/live-check.mjs [url ...]
//
// A page that fails is opened up to 3 times, half a minute apart (LIVE_CHECK_WAIT_MS); it gets
// LIVE_CHECK_PAGE_MS to show something. So a short network fault is no alarm. Playwright: see lib.mjs.
import { launch, sleep } from './lib.mjs'

const SITES = ['app', 'referee', 'bench', 'livescore', 'roster', 'manager', 'manager-beach'].map((s) => `https://${s}.openvolley.app/`)
  .concat('https://app.openvolley.app/scoresheet/')
const urls = process.argv.length > 2 ? process.argv.slice(2) : SITES
const WAIT_MS = Number(process.env.LIVE_CHECK_WAIT_MS || 30000)
const PAGE_MS = Number(process.env.LIVE_CHECK_PAGE_MS || 20000)

async function look (url) {
  const { browser, page, errors } = await launch({ width: 1280, height: 800, touch: false })
  try {
    await page.route('**/*', (route) => (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method()) ? route.continue() : route.abort()))
    const res = await page.goto(url, { waitUntil: 'load', timeout: 45000 })
    if (!res || !res.ok()) return `HTTP ${res ? res.status() : 'no answer'}`
    try {
      await page.waitForFunction(() => (document.getElementById('root')?.innerText || '').trim().length > 0, null, { timeout: PAGE_MS })
    } catch { return `an empty page${errors.length ? `: ${errors[0].split('\n')[0]}` : ''}` }
    await sleep(3000)
    // components/ErrorBoundary.jsx
    if (await page.locator('[role=alert]', { hasText: 'Something went wrong' }).count()) return 'the crash screen'
    return errors.length ? `a script error: ${errors[0].split('\n')[0]}` : null
  } catch (err) {
    return String(err?.message || err).split('\n')[0]
  } finally {
    await browser.close()
  }
}

let bad = 0
for (const url of urls) {
  let why
  for (let n = 1; n <= 3; n++) {
    if (n > 1) await sleep(WAIT_MS)
    why = await look(url)
    if (!why) break
    console.log(`try ${n}  ${url}  ${why}`)
  }
  console.log(`${why ? 'BAD ' : 'ok  '} ${url}${why ? `  ${why}` : ''}`)
  if (why) bad++
}
if (bad) { console.error(`live-check: ${bad} of ${urls.length} pages do not work`); process.exit(1) }
console.log(`live-check: ${urls.length} pages work`)
