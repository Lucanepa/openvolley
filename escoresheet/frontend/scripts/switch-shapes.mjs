#!/usr/bin/env node
/**
 * Every kit switch keeps its drawing (CI: .github/workflows/roster-scroll.yml).
 *
 * On 2026-12-19 Match setup's "Sponsors on clothing" switch rendered as a grey
 * pill with the thumb hanging below it: outside .ov-kit, the legacy
 * `button { padding }` of styles.css (10px 14px on a tablet, 4px 6px on a phone)
 * reached the switch's <button> and shrank its content box. The frontend suite
 * (vitest, jsdom) has no layout, so it cannot see this.
 *
 * In Chromium at a phone (390×844), a tablet (1024×768) and a desktop
 * (1440×900), opens scripts/switch-shapes.html (every Switch, SwitchTrack and
 * SwitchCard, on and off, inside .ov-kit and outside it, with the app's CSS)
 * and checks each switch: the track is 36×20 (md) or 48×28 (lg), a Switch's
 * button is exactly its track, the thumb sits inside the track, centred, at the
 * left when off and the right when on, the tap area is at least 44 px, and a
 * keyboard focus draws a ring.
 *
 *   npx playwright@1.63.0 install chromium   (once)
 *   node scripts/switch-shapes.mjs [--keep DIR]
 * Env: PLAYWRIGHT_MODULE (path of a playwright install to use), CHROMIUM_PATH.
 * Exit code 1 when a check fails.
 */
import { createServer } from 'vite'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const args = process.argv.slice(2)
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
const KEEP = opt('--keep')
const VIEWPORTS = [
  { id: 'phone', width: 390, height: 844 },
  { id: 'tablet', width: 1024, height: 768 },
  { id: 'desktop', width: 1440, height: 900 }
]

/** Runs in the page: one line per switch that is not drawn as designed. */
export function switchProblems () {
  const SIZES = ['36x20', '48x28']
  const box = (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } }
  const px = (v) => parseFloat(v) || 0
  const out = []
  const els = document.querySelectorAll('[role="switch"], button:has(> span[aria-hidden="true"].rounded-full > span.rounded-full)')
  els.forEach((el, i) => {
    const name = `#${i} ${el.closest('.ov-kit') ? 'kit' : 'legacy'} ${el.getAttribute('aria-label') || el.textContent.trim().slice(0, 20)} ${el.getAttribute('aria-checked') ?? ''}`
    const ownTrack = el.classList.contains('rounded-full')
    const track = ownTrack ? el : el.querySelector('span[aria-hidden="true"].rounded-full')
    const thumb = track && track.querySelector('span.rounded-full')
    if (!track || !thumb) { out.push(`${name}: no track or thumb`); return }
    const t = box(track); const b = box(el); const h = box(thumb)
    const size = `${Math.round(t.w)}x${Math.round(t.h)}`
    if (!SIZES.includes(size)) out.push(`${name}: track ${size}, not ${SIZES.join(' or ')}`)
    if (ownTrack && (Math.abs(b.w - t.w) > 0.5 || Math.abs(b.h - t.h) > 0.5)) out.push(`${name}: button ${Math.round(b.w)}x${Math.round(b.h)} grew beyond its track`)
    if (h.w < 8 || h.h < 8) out.push(`${name}: thumb ${Math.round(h.w)}x${Math.round(h.h)} squeezed`)
    if (h.x < t.x - 0.5 || h.y < t.y - 0.5 || h.x + h.w > t.x + t.w + 0.5 || h.y + h.h > t.y + t.h + 0.5) out.push(`${name}: thumb leaves the track`)
    if (Math.abs((h.y + h.h / 2) - (t.y + t.h / 2)) > 1) out.push(`${name}: thumb not centred (${Math.round(h.y - t.y)} px from the top)`)
    const aria = el.getAttribute('aria-checked')
    const on = aria != null ? aria === 'true' : !track.className.includes('bg-stone-300')
    const gap = on ? (t.x + t.w) - (h.x + h.w) : h.x - t.x
    if (gap > 3) out.push(`${name}: thumb ${Math.round(gap)} px from its ${on ? 'right' : 'left'} end`)
    if (ownTrack) {
      const be = getComputedStyle(el, '::before')
      const tapW = b.w - px(be.left) - px(be.right); const tapH = b.h - px(be.top) - px(be.bottom)
      if (be.content === 'none' || tapW < 44 || tapH < 44) out.push(`${name}: tap area ${Math.round(tapW)}x${Math.round(tapH)} under 44 px`)
    }
  })
  return { count: els.length, problems: out }
}

async function runViewport (browser, base, vp) {
  const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } })
  try {
    await page.goto(base + '/scripts/switch-shapes.html')
    await page.locator('[role="switch"]').first().waitFor({ timeout: 30000 })
    await page.evaluate(() => document.fonts.ready)
    const r = await page.evaluate(switchProblems)
    if (r.count < 20) r.problems.push(`only ${r.count} switches on the page`)
    // keyboard focus draws a ring (kit: box-shadow ring; legacy scope: outline)
    await page.keyboard.press('Tab')
    const ring = await page.evaluate(() => {
      const el = document.activeElement; const cs = getComputedStyle(el)
      return { role: el.getAttribute('role'), ring: cs.boxShadow !== 'none' || (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) }
    })
    if (ring.role !== 'switch' || !ring.ring) r.problems.push(`first switch has no focus ring (${JSON.stringify(ring)})`)
    if (KEEP) await page.screenshot({ path: join(KEEP, `switch-shapes-${vp.id}.png`), fullPage: true })
    return r
  } finally {
    await page.close()
  }
}

async function main () {
  process.env.WS_PORT = process.env.WS_PORT || '0'
  process.env.VITE_BACKEND_URL = process.env.VITE_BACKEND_URL || 'http://127.0.0.1:9'
  process.env.VITE_CLOUD_API_URL = process.env.VITE_CLOUD_API_URL || 'http://127.0.0.1:9'
  const server = await createServer({ root, configFile: join(root, 'vite.config.js'), logLevel: 'warn', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } })
  await server.listen()
  const base = server.resolvedUrls.local[0].replace(/\/$/, '')
  const pw = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(join(process.env.PLAYWRIGHT_MODULE, 'index.mjs')).href : 'playwright')
  if (KEEP) mkdirSync(KEEP, { recursive: true })
  let failed = 0
  const browser = await pw.chromium.launch({ ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) })
  try {
    for (const vp of VIEWPORTS) {
      const label = `${vp.id} ${vp.width}x${vp.height}`
      try {
        const r = await runViewport(browser, base, vp)
        if (r.problems.length) {
          failed++
          console.log(`FAIL ${label}`)
          for (const p of r.problems) console.log(`   - ${p}`)
        } else {
          console.log(`ok   ${label}: ${r.count} switches drawn as designed`)
        }
      } catch (err) {
        failed++
        console.log(`FAIL ${label}: ${err.message.split('\n')[0]}`)
      }
    }
  } finally {
    await browser.close()
    await server.close()
  }
  process.exit(failed ? 1 : 0)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err); process.exit(1) })
}
