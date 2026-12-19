#!/usr/bin/env node
/**
 * Watch and score, phase 2: the video time of every point of a match in its
 * volleyballarena.tv replay, read from the score overlay of the stream.
 *
 *   NODE_PATH=<a node_modules with playwright> node scripts/watch-times.mjs \
 *     public/watch/<game>.json <eventId> [--step 10] [--cache <file>] [--digit 165] [--write]
 *
 * The replay plays in headless Chromium on their own embed page, cut to its
 * 720p rendition (the 360p one draws the digits too small to tell apart).
 * The script seeks, reads the two points boxes of the overlay from the
 * current frame and keeps only times. No frame, no video is stored; --cache
 * keeps the boxes' 0/1 digit masks so a rerun does not seek again. One seek
 * at a time, with a pause between seeks. --digit: how bright (0-255) a pixel
 * of a digit is; a replay with softer digits reads steadier with 200.
 * --digits reads the numbers by their shape (scripts/watchDigits.mjs, mean
 * shapes in scripts/watch-digits.json, made with --train-digits <cache> from
 * a replay already timed): for replays whose camera moves and cuts.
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
import { readNumber, trackByValue, trainMeans } from './watchDigits.mjs'

/** The match's overlay states: every set from 0:0, scores as [top, bottom] (home on top). */
export function overlayPath (sheet) {
  const states = []
  for (const set of sheet.sets) {
    const path = scorePath(setRallies(set))
    path.forEach(([a, b], i) => states.push({ set: set.index, point: i, top: sheet.homeLetter === 'A' ? a : b, bottom: sheet.homeLetter === 'A' ? b : a }))
  }
  return states
}

/**
 * One box's own path: the values it shows set after set (a state of the
 * match path changes one box). The overlay may draw two points in another
 * order than the sheet (a click fixed later), so each box is tracked on its own.
 */
export function boxPath (states, box) {
  const out = []
  states.forEach((s, i) => {
    const last = out[out.length - 1]
    if (!last || last.set !== s.set || last[box] !== s[box]) out.push({ set: s.set, [box]: s[box], at: i })
  })
  return out
}

/** The match path's times from the two boxes' own: each state takes the time its changed box changed. */
export function combineBoxTimes (states, top, bottom) {
  const times = new Array(states.length).fill(null)
  for (const [path, t] of [top, bottom]) path.forEach((p, i) => { if (t[i] != null && (times[p.at] == null || t[i] < times[p.at])) times[p.at] = t[i] })
  // a change behind a cut-away gets the time the overlay was seen again: an
  // upper bound, so a later state seen earlier caps it
  for (let i = times.length - 2; i >= 0; i--) {
    if (times[i + 1] != null && states[i + 1].set === states[i].set && (times[i] == null || times[i] > times[i + 1])) times[i] = times[i + 1]
  }
  return times
}

/**
 * Share of differing pixels of two equal-size 0/1 pictures (over the lit
 * ones). With the pictures' width, the worse of their left and right halves:
 * "15" and "16" share a digit, and one wrong digit must count in full.
 */
export function bitDistance (a, b, width = 0) {
  if (!width) return halves(a, b, 0)
  // a pixel of shift either way: the stream draws a number a pixel off now and then
  let best = Infinity
  for (const dy of [0, -1, 1]) {
    for (const dx of [0, -1, 1]) {
      best = Math.min(best, halves(a, shift(b, width, dx, dy), width))
      if (best === 0) return 0
    }
  }
  return best
}

function shift (pic, w, dx, dy) {
  if (!dx && !dy) return pic
  const h = pic.length / w
  const out = new Uint8Array(pic.length)
  for (let i = 0; i < pic.length; i++) {
    if (!pic[i]) continue
    const x = (i % w) + dx
    const y = Math.floor(i / w) + dy
    if (x >= 0 && x < w && y >= 0 && y < h) out[y * w + x] = 1
  }
  return out
}

function halves (a, b, width) {
  const half = (from, to) => {
    let diff = 0
    let lit = 0
    for (let i = 0; i < a.length; i++) {
      const x = width ? i % width : 0
      if (x < from || x >= to) continue
      if (a[i] !== b[i]) diff++
      if (a[i] || b[i]) lit++
    }
    return { d: lit ? diff / lit : 0, lit }
  }
  if (!width) return half(0, 1).d
  let right = 0
  for (let i = 0; i < a.length; i++) if (a[i] || b[i]) right = Math.max(right, i % width)
  const mid = Math.ceil((right + 1) / 2)
  const parts = [half(0, mid), half(mid, width)].filter(p => p.lit >= 3)
  return parts.length ? Math.max(...parts.map(p => p.d)) : half(0, width).d
}

const BOXES = ['top', 'bottom']
// seconds: no two points of a set come closer in the replay
const QUICKEST_RALLY = 8
const SAME = 0.22
const UNLIKE = 0.22

// templates: Map number -> pictures seen for it; distance to the nearest
const nearest = (list, pic, width) => Math.min(...list.map(t => bitDistance(t, pic, width)))

/**
 * Where a sample sits on the path, looking from state k up to `ahead` steps
 * forward. templates: Map 'top7' / 'bottom12' -> pictures. Returns
 *   { k }                     one state fits
 *   { ambiguous, first }      more than one fits (unknown pictures): halve the gap
 *   { none: true }            nothing fits (overlay hidden, a replay, a wrong click)
 */
export function placeSample (states, k, sample, templates, ahead = 6, width = 0) {
  const fits = []
  for (let j = k; j <= Math.min(states.length - 1, k + ahead); j++) {
    const s = states[j]
    let ok = true
    let unknown = 0
    for (const box of BOXES.filter(b => b in s)) {
      const value = s[box]
      // each box has its own pictures: the two boxes draw a number a pixel apart
      const tpl = templates.get(`${box}${value}`)
      if (tpl) {
        if (nearest(tpl, sample[box], width) > SAME) ok = false
      } else {
        unknown++
        // a number not seen yet must not look like the one the box shows now
        const now = templates.get(`${box}${states[k][box]}`)
        if (now && nearest(now, sample[box], width) <= UNLIKE) ok = false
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
export async function trackTimes (states, read, { from = 0, to, step = 10, minGap = 1, width = 0, debug = null } = {}) {
  const templates = new Map()
  const times = new Array(states.length).fill(null)
  // the last time each state was not shown yet: times[j] - lower[j] is how sure the time is
  const lower = new Array(states.length).fill(null)
  let seeks = 0
  const sample = async (t) => { seeks++; return read(t) }
  const learn = (j, s) => {
    const created = []
    for (const box of BOXES.filter(b => b in states[j])) {
      const v = `${box}${states[j][box]}`
      const list = templates.get(v) || []
      // keep a few looks of each number (the two boxes draw it a pixel apart)
      const d = list.length ? nearest(list, s[box], width) : 1
      if (!list.length) {
        // a number's first look must not be another number's: else it was a misread
        const taken = [...templates].some(([key, l]) => key !== v && key.startsWith(box) && nearest(l, s[box], width) <= UNLIKE)
        if (!taken) { templates.set(v, [s[box]]); created.push(v) }
      } else if (list.length < 6 && d > 0.05 && d <= SAME / 2) {
        // a new look of a number only when it is close (a far one may be a misread)
        list.push(s[box])
      }
    }
    return created
  }
  // how far the path can move in dt seconds: a rally takes several seconds
  const reach = (dt) => Math.max(1, Math.min(6, Math.ceil(dt / 6)))
  const at = async (t, k, since = t - step) => {
    const s = await sample(t)
    if (!s) return { none: true }
    let r = { ...placeSample(states, k, s, templates, reach(t - since), width), s }
    // a "change" a few seconds after the last one is another look of the
    // same number (the stream redraws it now and then): no rally is that short
    if ((r.ambiguous || r.k > k) && times[k] != null && t > times[k] && t - times[k] < QUICKEST_RALLY) {
      for (const box of BOXES.filter(b => b in states[k])) templates.get(`${box}${states[k][box]}`)?.push(s[box])
      r = { k, s }
    }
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
      for (let j = ka + 1; j <= kb; j++) { times[j] = b; lower[j] = a }
      learn(kb, sb)
      return
    }
    const m = Math.round((a + b) / 2 * 2) / 2
    let r = await at(m, ka, a)
    if (r.ambiguous) r = { ...r, k: null }
    if (r.k == null || r.k > kb) {
      // hidden or unclear in the middle: try the other half first
      const m2 = Math.round((m + b) / 2 * 2) / 2
      if (m2 < b && m2 > m) {
        const r2 = await at(m2, ka, a)
        if (r2.k != null && r2.k <= kb) { if (r2.k > ka) learn(r2.k, r2.s); await refine(a, ka, m2, r2.k, r2.s); await refine(m2, r2.k, b, kb, sb); return }
      }
      // the overlay is off between: their production cuts away to replay the
      // rally, so the cut's start (to a second) is when the rally ended
      let lo = a
      let hi = r.none ? m : b
      while (hi - lo > minGap) {
        const c = Math.round((lo + hi) / 2 * 2) / 2
        const rc = await at(c, ka, a)
        if (rc.none) hi = c
        else if (rc.k === ka) lo = c
        else break
      }
      for (let j = ka + 1; j <= kb; j++) { times[j] = j === ka + 1 && hi < b ? hi : b; lower[j] = lo }
      learn(kb, sb)
      return
    }
    if (r.k > ka) learn(r.k, r.s)
    await refine(a, ka, m, r.k, r.s)
    await refine(m, r.k, b, kb, sb)
  }
  for (let t = last + step; t <= to && k < states.length - 1; t = Math.max(t + step, last + step)) {
    let b = t
    let r = await at(b, k, last)
    if (r.ambiguous) {
      // more than one state fits: halve between the last sure sample and here
      // until the first change is pinned to minGap; that sample is one step on
      let lo = last
      let hi = b
      let rh = r
      while (hi - lo > minGap) {
        const m = Math.round((lo + hi) / 2 * 2) / 2
        const rm = await at(m, k, lo)
        if (rm.k === k || rm.none) lo = m
        else { hi = m; rh = rm }
      }
      b = hi
      r = rh.ambiguous ? { ...rh, k: rh.first === k ? k + 1 : rh.first } : rh
    }
    if (r.k == null) continue
    if (r.k > k) {
      const created = learn(r.k, r.s)
      if (created.length) {
        // a number never seen before: it must still be there a moment later,
        // else it was a passing picture (a cut, the overlay sliding in)
        const c = await at(b + 3, r.k, b)
        if (!c.none && !c.ambiguous && !(c.k >= r.k)) {
          created.forEach(key => templates.delete(key))
          last = b
          continue
        }
      }
      await refine(last, k, b, r.k, r.s)
      k = r.k
    } else learn(k, r.s)
    last = b
  }
  return { times, lower, seeks }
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
export function boxPicture (px, W, box, digit = 165) {
  const out = new Uint8Array(box.w * box.h)
  let bg = 0
  let other = 0
  for (let y = 0; y < box.h; y++) {
    for (let x = 0; x < box.w; x++) {
      const i = ((box.y + y) * W + box.x + x) * 4
      const c = [px[i], px[i + 1], px[i + 2]]
      if (c[0] > digit && c[1] > digit && c[2] > digit) out[y * box.w + x] = 1
      else if (steel(...c)) bg++
      else other++
    }
  }
  // the box itself on screen (not mid-slide or fading in): mostly its own blue
  if (bg <= other || bg < out.length * 0.5) return null
  // moved to the top-left corner of its lit pixels: the two boxes sit a pixel apart
  let x0 = box.w
  let y0 = box.h
  for (let i = 0; i < out.length; i++) if (out[i]) { x0 = Math.min(x0, i % box.w); y0 = Math.min(y0, Math.floor(i / box.w)) }
  const moved = new Uint8Array(out.length)
  for (let i = 0; i < out.length; i++) if (out[i]) moved[(Math.floor(i / box.w) - y0) * box.w + (i % box.w) - x0] = 1
  return moved
}

/** Their replay opened for reading: read(t) gives the two points boxes' pictures. */
export async function openOverlay (eventId, { height = 720, digit = 165 } = {}) {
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
    const top = boxPicture(px, W, boxes[0], digit)
    const bottom = boxPicture(px, W, boxes[1], digit)
    return top && bottom ? { top, bottom } : null
  }
  return { read, duration, start, boxes, close: () => browser.close() }
}

/**
 * Masks with known numbers from a timed replay: the samples of its cache
 * at least 3 s away from any change of the score (sheet.video).
 */
export function labelledMasks (sheet, cache) {
  const states = overlayPath(sheet)
  const times = sheet.video.points.flat()
  const out = []
  for (const t of Object.keys(cache).filter(k => k !== 'meta' && cache[k]).map(Number).sort((a, b) => a - b)) {
    let j = -1
    for (let i = 0; i < times.length; i++) if (times[i] != null && times[i] <= t) j = i
    if (j < 0 || times[j + 1] === times[j]) continue
    const next = times.slice(j + 1).find(v => v != null && v > times[j])
    if (t - times[j] < 3 || (next != null && next - t < 3)) continue
    out.push({ bits: Uint8Array.from(cache[t][0], Number), value: states[j].top })
    out.push({ bits: Uint8Array.from(cache[t][1], Number), value: states[j].bottom })
  }
  return out
}

async function main () {
  const args = process.argv.slice(2)
  if (args[0] === '--train-digits') {
    // --train-digits <timed sheet.json> <its cache>: the mean digit shapes
    const sheet = JSON.parse(readFileSync(args[1], 'utf8'))
    const cache = JSON.parse(readFileSync(args[2], 'utf8'))
    const means = trainMeans(labelledMasks(sheet, cache), cache.meta.width)
    writeFileSync(new URL('./watch-digits.json', import.meta.url), JSON.stringify(means) + '\n')
    console.log(`digits ${Object.keys(means).join('')} from ${args[1]}`)
    return
  }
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
    if (!ov) { ov = await openOverlay(eventId, { digit: opt('--digit', 165) }); cache.meta = { duration: ov.duration, start: ov.start, width: ov.boxes[0].w } }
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
  const opts = { from: Math.max(0, start - 60), to: Math.min(duration - 1, opt('--to', Infinity)), step: opt('--step', 10), width: opt('--width', 0) || cache.meta.width || (await open()).boxes[0].w }
  const topPath = boxPath(states, 'top')
  const bottomPath = boxPath(states, 'bottom')
  let top
  let bottom
  if (args.includes('--digits')) {
    // read the numbers by their shape (scripts/watchDigits.mjs)
    const means = JSON.parse(readFileSync(new URL('./watch-digits.json', import.meta.url), 'utf8'))
    const value = (box) => async (t) => { const r = await read(t); return r ? readNumber(r[box], opts.width, means) : null }
    top = await trackByValue(topPath, 'top', value('top'), opts)
    bottom = await trackByValue(bottomPath, 'bottom', value('bottom'), opts)
  } else {
    top = await trackTimes(topPath, read, opts)
    bottom = await trackTimes(bottomPath, read, opts)
  }
  const times = combineBoxTimes(states, [topPath, top.times], [bottomPath, bottom.times])
  const seeks = top.seeks + bottom.seeks
  // how sure each point's time is: seconds since the overlay last showed the score before it
  const spread = []
  for (const [path, r] of [[topPath, top], [bottomPath, bottom]]) {
    path.forEach((p, i) => { if (states[p.at].point > 0 && r.times[i] != null && r.lower[i] != null && r.times[i] === times[p.at]) spread[p.at] = r.times[i] - r.lower[i] })
  }
  if (process.env.WATCH_DEBUG) spread.forEach((v, i) => { if (v > 5) console.log('wide', i, states[i].set, `${states[i].top}:${states[i].bottom}`, times[i], v) })
  const points = states.filter(st => st.point > 0).length
  const within = (lim) => spread.filter(v => v != null && v <= lim).length
  console.log(`points timed to 1 s: ${within(1)}, to 5 s: ${within(5)}, to 20 s: ${within(20)}, of ${points}; ${points - states.filter((st, i) => st.point > 0 && times[i] != null).length} without a time`)
  await close()
  if (cacheFile) writeFileSync(cacheFile, JSON.stringify(cache))
  const found = times.filter(t => t != null).length
  console.log(`${found}/${states.length} states timed, ${seeks} seeks, ${Math.round((Date.now() - t0) / 1000)} s`)
  const sets = sheet.sets.map(s => states.map((st, i) => (st.set === s.index ? times[i] : undefined)).filter(v => v !== undefined))
  for (const [i, s] of sets.entries()) console.log(`set ${sheet.sets[i].index}: ${s.map(v => (v == null ? '?' : Math.round(v))).join(' ')}`)
  if (args.includes('--write')) {
    sheet.video = { ...sheet.video, event: Number(eventId), start, points: sets } // keeps replays and lag
    writeFileSync(file, JSON.stringify(sheet) + '\n')
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1) })
