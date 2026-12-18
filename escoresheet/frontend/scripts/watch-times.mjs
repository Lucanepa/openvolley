#!/usr/bin/env node
/**
 * Watch and score, phase 2: the video time of every point of a match in its
 * volleyballarena.tv replay, read from the score overlay of the stream.
 *
 *   NODE_PATH=<a node_modules with playwright> node scripts/watch-times.mjs \
 *     public/watch/<game>.json <eventId> [--step 10] [--write]
 *
 * The replay plays in headless Chromium on their own embed page, cut to its
 * 720p rendition (the 360p one draws the digits too small to tell apart); the script seeks, reads the two points boxes of
 * the overlay from the current frame and keeps only times. No frame, no
 * video is stored. One seek at a time, with a pause between seeks.
 *
 * How: the sheet (public/watch/<game>.json) gives the exact score path of the
 * match, so the overlay does not need real digit recognition: each box's
 * picture is compared with the pictures already seen for each number, and a
 * sample is placed on the path a few steps ahead of the last one. A coarse
 * pass every --step seconds, then halving between two samples down to one
 * second around every change. --write puts the times into the JSON.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { setRallies, scorePath } from '../src/domain/swissSheet.js'

/** The match's overlay states: every set from 0:0, scores as [top, bottom] (home on top). */
export function overlayPath (sheet) {
  const states = []
  for (const set of sheet.sets) {
    const path = scorePath(setRallies(set))
    path.forEach(([a, b], i) => states.push({ set: set.index, point: i, top: sheet.homeLetter === 'A' ? a : b, bottom: sheet.homeLetter === 'A' ? b : a }))
  }
  return states
}

/** Share of differing pixels of two equal-size 0/1 pictures (over the lit ones). */
export function bitDistance (a, b) {
  let diff = 0
  let lit = 0
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) diff++
    if (a[i] || b[i]) lit++
  }
  return lit ? diff / lit : 0
}

const SAME = 0.27
const UNLIKE = 0.27

// templates: Map number -> pictures seen for it; distance to the nearest
const nearest = (list, pic) => Math.min(...list.map(t => bitDistance(t, pic)))

/**
 * Where a sample sits on the path, looking from state k up to `ahead` steps
 * forward. templates: Map 'top7' / 'bottom12' -> pictures. Returns
 *   { k }                     one state fits
 *   { ambiguous, first }      more than one fits (unknown pictures): halve the gap
 *   { none: true }            nothing fits (overlay hidden, a replay, a wrong click)
 */
export function placeSample (states, k, sample, templates, ahead = 6) {
  const fits = []
  for (let j = k; j <= Math.min(states.length - 1, k + ahead); j++) {
    const s = states[j]
    let ok = true
    let unknown = 0
    for (const [box, value] of [['top', s.top], ['bottom', s.bottom]]) {
      // each box has its own pictures: the two boxes draw a number a pixel apart
      const tpl = templates.get(`${box}${value}`)
      if (tpl) {
        if (nearest(tpl, sample[box]) > SAME) ok = false
      } else {
        unknown++
        // a number not seen yet must not look like the one the box shows now
        const now = templates.get(`${box}${states[k][box]}`)
        if (now && nearest(now, sample[box]) <= UNLIKE) ok = false
      }
    }
    if (ok) fits.push({ j, unknown })
  }
  if (!fits.length) return { none: true }
  const known = fits.filter(f => f.unknown === 0)
  if (known.length === 1) return { k: known[0].j }
  if (known.length === 0 && fits.length === 1) return { k: fits[0].j }
  return { ambiguous: true, first: fits[0].j }
}

/**
 * The times the overlay first shows each state of the path.
 * read(t) -> { top, bottom } pictures, or null when the overlay is not on screen.
 * @returns {{ times: (number|null)[], seeks: number }}
 */
export async function trackTimes (states, read, { from = 0, to, step = 10, minGap = 1, debug = null } = {}) {
  const templates = new Map()
  const times = new Array(states.length).fill(null)
  let seeks = 0
  const sample = async (t) => { seeks++; return read(t) }
  const learn = (j, s) => {
    for (const box of ['top', 'bottom']) {
      const v = `${box}${states[j][box]}`
      const list = templates.get(v) || []
      // keep a few looks of each number (the two boxes draw it a pixel apart)
      if (list.length < 6 && (!list.length || nearest(list, s[box]) > 0.05)) list.push(s[box])
      templates.set(v, list)
    }
  }
  const at = async (t, k) => {
    const s = await sample(t)
    if (!s) return { none: true }
    const r = { ...placeSample(states, k, s, templates), s }
    if (debug) debug(t, k, r, templates)
    return r
  }
  // the overlay first on screen shows 0:0
  let last = from
  let s0 = null
  while (last < to && !(s0 = await sample(last))) last += step
  if (!s0) return { times, seeks }
  learn(0, s0)
  times[0] = last
  let k = 0
  // (a, ka) sure, (b, kb) sure with kb > ka: every change between them to minGap
  const refine = async (a, ka, b, kb, sb) => {
    if (kb <= ka) return
    if (b - a <= minGap) {
      // shortcut: changes inside one gap share its end time
      for (let j = ka + 1; j <= kb; j++) times[j] = b
      learn(kb, sb)
      return
    }
    const m = Math.round((a + b) / 2 * 2) / 2
    let r = await at(m, ka)
    if (r.ambiguous) r = { ...r, k: null }
    if (r.k == null || r.k > kb) {
      // hidden or unclear in the middle: try the other half first
      const m2 = Math.round((m + b) / 2 * 2) / 2
      if (m2 < b && m2 > m) {
        const r2 = await at(m2, ka)
        if (r2.k != null && r2.k <= kb) { if (r2.k > ka) learn(r2.k, r2.s); await refine(a, ka, m2, r2.k, r2.s); await refine(m2, r2.k, b, kb, sb); return }
      }
      for (let j = ka + 1; j <= kb; j++) times[j] = b
      learn(kb, sb)
      return
    }
    if (r.k > ka) learn(r.k, r.s)
    await refine(a, ka, m, r.k, r.s)
    await refine(m, r.k, b, kb, sb)
  }
  for (let t = last + step; t <= to && k < states.length - 1; t = Math.max(t + step, last + step)) {
    let b = t
    let r = await at(b, k)
    if (r.ambiguous) {
      // more than one state fits: halve between the last sure sample and here
      // until the first change is pinned to minGap; that sample is one step on
      let lo = last
      let hi = b
      let rh = r
      while (hi - lo > minGap) {
        const m = Math.round((lo + hi) / 2 * 2) / 2
        const rm = await at(m, k)
        if (rm.k === k || rm.none) lo = m
        else { hi = m; rh = rm }
      }
      b = hi
      r = rh.ambiguous ? { ...rh, k: rh.first === k ? k + 1 : rh.first } : rh
    }
    if (r.k == null) continue
    if (r.k > k) {
      learn(r.k, r.s)
      await refine(last, k, b, r.k, r.s)
      k = r.k
    } else learn(k, r.s)
    last = b
  }
  return { times, seeks }
}

// ---- the browser side -------------------------------------------------------

const navy = (r, g, b) => r < 40 && g < 65 && b > 45 && b < 95
const steel = (r, g, b) => r < 100 && g > 88 && g < 132 && b > 120 && b < 175
const lit = (r, g, b) => r > 165 && g > 165 && b > 165

/** The overlay's two points boxes in the frame's top-left corner, found by their colours. */
export function findBoxes (px, W, H) {
  const at = (x, y) => { const i = (y * W + x) * 4; return [px[i], px[i + 1], px[i + 2]] }
  const rows = []
  for (let y = 0; y < H; y++) {
    let n = 0
    for (let x = 0; x < W; x++) if (navy(...at(x, y))) n++
    rows.push(n)
  }
  // two bands of navy rows: the sets boxes of the two teams
  const bands = []
  for (let y = 0; y < H; y++) {
    if (rows[y] >= 6) {
      if (bands.length && y - bands[bands.length - 1][1] <= 2) bands[bands.length - 1][1] = y
      else bands.push([y, y])
    }
  }
  const tall = bands.filter(([a, b]) => b - a >= 8)
  if (tall.length < 2) return null
  const boxes = tall.slice(0, 2).map(([y0, y1]) => {
    const ym = Math.round((y0 + y1) / 2)
    // the navy sets box, then the steel points box right of it
    let x = 0
    while (x < W && !navy(...at(x, ym))) x++
    while (x < W && navy(...at(x, ym))) x++
    while (x < W && !steel(...at(x, ym))) x++
    const x0 = x
    let miss = 0
    let x1 = x0
    for (; x < W && miss < 3; x++) { if (steel(...at(x, ym)) || lit(...at(x, ym))) { x1 = x; miss = 0 } else miss++ }
    return { x0: x0 + 1, y0: y0 + 1, x1: x1, y1: y1 }
  })
  const w = Math.min(boxes[0].x1 - boxes[0].x0, boxes[1].x1 - boxes[1].x0)
  const h = Math.min(boxes[0].y1 - boxes[0].y0, boxes[1].y1 - boxes[1].y0)
  if (w < 8 || h < 8) return null
  return boxes.map(b => ({ x: b.x0, y: b.y0, w, h }))
}

/** One box's picture: lit pixels as 0/1, or null when the box is not the overlay's. */
export function boxPicture (px, W, box) {
  const out = new Uint8Array(box.w * box.h)
  let bg = 0
  let other = 0
  for (let y = 0; y < box.h; y++) {
    for (let x = 0; x < box.w; x++) {
      const i = ((box.y + y) * W + box.x + x) * 4
      const c = [px[i], px[i + 1], px[i + 2]]
      if (lit(...c)) out[y * box.w + x] = 1
      else if (steel(...c)) bg++
      else other++
    }
  }
  if (bg <= other) return null
  // moved to the top-left corner of its lit pixels: the two boxes sit a pixel apart
  let x0 = box.w
  let y0 = box.h
  for (let i = 0; i < out.length; i++) if (out[i]) { x0 = Math.min(x0, i % box.w); y0 = Math.min(y0, Math.floor(i / box.w)) }
  const moved = new Uint8Array(out.length)
  for (let i = 0; i < out.length; i++) if (out[i]) moved[(Math.floor(i / box.w) - y0) * box.w + (i % box.w) - x0] = 1
  return moved
}

/** Their replay opened for reading: read(t) gives the two points boxes' pictures. */
export async function openOverlay (eventId, { height = 720 } = {}) {
  const S = height / 360
  const W = 320 * S
  const H = 100 * S
  const require = createRequire(import.meta.url)
  const { chromium } = require('playwright')
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } })
  // their master manifest cut to the 360p variant: the lightest stream
  await page.route(/\/manifest\.m3u8/, async (route) => {
    const res = await route.fetch()
    const lines = (await res.text()).split('\n')
    const out = []
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith('#EXT-X-STREAM-INF') && !lines[i].includes(`x${height},`)) { i++; continue }
      if (lines[i].startsWith('#EXT-X-I-FRAME-STREAM-INF')) continue
      out.push(lines[i])
    }
    await route.fulfill({ response: res, body: out.join('\n') })
  })
  await page.goto(`https://volleyballarena.tv/event/${eventId}/embed`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1 && v.duration > 0 }, null, { timeout: 60000 })
  const duration = await page.evaluate(async () => {
    const v = document.querySelector('video')
    v.muted = true
    try { await v.play() } catch {}
    await new Promise(r => setTimeout(r, 1000))
    v.pause()
    return v.duration
  })
  const frame = async (t) => {
    await new Promise(r => setTimeout(r, 150))
    return page.evaluate(async ({ t, W, H }) => {
      const v = document.querySelector('video')
      if (Math.abs(v.currentTime - t) > 0.01) {
        v.currentTime = t
        await new Promise(res => { v.addEventListener('seeked', res, { once: true }); setTimeout(res, 20000) })
      }
      await new Promise(res => { setTimeout(res, 1200); if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(() => setTimeout(res, 30)) })
      const c = document.createElement('canvas')
      c.width = W; c.height = H
      const g = c.getContext('2d', { willReadFrequently: true })
      // the overlay corner only (left half, top 100/360)
      g.drawImage(v, 0, 0, v.videoWidth / 2, v.videoHeight * 100 / 360, 0, 0, W, H)
      return Array.from(g.getImageData(0, 0, W, H).data)
    }, { t, W, H })
  }
  // the match start tag, when the replay has one
  const tags = await page.evaluate(async (id) => {
    try { return (await (await fetch(`/api/v1/event/${id}/tags/archive?page=1`)).json()).data || [] } catch { return [] }
  }, eventId)
  const start = tags.find(t => t.name === 'event_start')?.timestamp ?? 0
  let boxes = null
  for (let t = start + 30; !boxes && t < start + 600; t += 20) boxes = findBoxes(await frame(t), W, H)
  if (!boxes) throw new Error('no score overlay found')
  console.log(`event ${eventId}: ${Math.round(duration)} s, match start tag ${start} s, boxes ${JSON.stringify(boxes)}`)
  let n = 0
  const read = async (t) => {
    if (++n % 50 === 0) console.log(`  ${n} seeks, at ${Math.round(t)} s`)
    const px = await frame(t)
    const top = boxPicture(px, W, boxes[0])
    const bottom = boxPicture(px, W, boxes[1])
    return top && bottom ? { top, bottom } : null
  }
  return { read, duration, start, boxes, close: () => browser.close() }
}

async function main () {
  const args = process.argv.slice(2)
  const [file, eventId] = args
  const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? Number(args[i + 1]) : d }
  const sheet = JSON.parse(readFileSync(file, 'utf8'))
  const states = overlayPath(sheet)
  // --cache <file>: the overlay digits read so far (0/1 masks of the two
  // points boxes, nothing else), so a second run does not seek again
  const cacheFile = args.includes('--cache') ? args[args.indexOf('--cache') + 1] : null
  const cache = cacheFile && existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {}
  let ov = null
  const open = async () => {
    if (!ov) { ov = await openOverlay(eventId); cache.meta = { duration: ov.duration, start: ov.start } }
    return ov
  }
  if (!cache.meta) await open()
  const { duration, start } = cache.meta
  const live = async (t) => (await open()).read(t)
  const close = async () => { if (ov) await ov.close() }
  const unpack = (v) => (v ? { top: Uint8Array.from(v[0], Number), bottom: Uint8Array.from(v[1], Number) } : null)
  const read = async (t) => {
    if (cache[t] === undefined) {
      const r = await live(t)
      cache[t] = r ? [r.top.join(''), r.bottom.join('')] : null
      if (cacheFile && Object.keys(cache).length % 20 === 0) writeFileSync(cacheFile, JSON.stringify(cache))
    }
    return unpack(cache[t])
  }
  const t0 = Date.now()
  const { times, seeks } = await trackTimes(states, read, { from: Math.max(0, start - 60), to: Math.min(duration - 1, opt('--to', Infinity)), step: opt('--step', 10) })
  await close()
  if (cacheFile) writeFileSync(cacheFile, JSON.stringify(cache))
  const found = times.filter(t => t != null).length
  console.log(`${found}/${states.length} states timed, ${seeks} seeks, ${Math.round((Date.now() - t0) / 1000)} s`)
  const sets = sheet.sets.map(s => states.map((st, i) => (st.set === s.index ? times[i] : undefined)).filter(v => v !== undefined))
  for (const [i, s] of sets.entries()) console.log(`set ${sheet.sets[i].index}: ${s.map(v => (v == null ? '?' : Math.round(v))).join(' ')}`)
  if (args.includes('--write')) {
    sheet.video = { event: Number(eventId), start, points: sets }
    writeFileSync(file, JSON.stringify(sheet) + '\n')
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1) })
