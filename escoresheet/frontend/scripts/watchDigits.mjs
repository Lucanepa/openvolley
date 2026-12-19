/**
 * Watch and score: reading the score overlay's numbers by their shape, for
 * replays where comparing whole pictures goes wrong (a moving camera, an
 * overlay that slides in and out). A box's 0/1 mask is cut into digit blobs,
 * each scaled to a GW x GH grid and given the digit whose mean shape (from a
 * replay already timed, scripts/watch-digits.json) is nearest.
 */
export const GW = 10
export const GH = 14

/** The digits of a mask, left to right (pieces of one digit merged, specks dropped). */
export function blobs (bits, w) {
  const h = bits.length / w
  const seen = new Uint8Array(bits.length)
  const found = []
  for (let i = 0; i < bits.length; i++) {
    if (!bits[i] || seen[i]) continue
    const stack = [i]
    const px = []
    seen[i] = 1
    while (stack.length) {
      const j = stack.pop()
      px.push(j)
      const x = j % w
      const y = (j / w) | 0
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx
          const yy = y + dy
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue
          const k = yy * w + xx
          if (bits[k] && !seen[k]) { seen[k] = 1; stack.push(k) }
        }
      }
    }
    if (px.length < 6) continue
    const xs = px.map(j => j % w)
    const ys = px.map(j => (j / w) | 0)
    found.push({ px, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) })
  }
  found.sort((a, b) => a.x0 - b.x0)
  const merged = []
  for (const b of found) {
    const m = merged[merged.length - 1]
    if (m && b.x0 <= m.x1 - 1) {
      m.px.push(...b.px)
      m.x1 = Math.max(m.x1, b.x1)
      m.y0 = Math.min(m.y0, b.y0)
      m.y1 = Math.max(m.y1, b.y1)
    } else merged.push({ ...b, px: [...b.px] })
  }
  const tallest = Math.max(0, ...merged.map(b => b.y1 - b.y0))
  return merged.filter(b => b.y1 - b.y0 >= tallest * 0.6)
}

/** A blob as a normalised grid of pixel counts, with its width/height. */
export function feature (b, w) {
  const f = new Array(GW * GH).fill(0)
  const bw = b.x1 - b.x0 + 1
  const bh = b.y1 - b.y0 + 1
  for (const j of b.px) {
    const gx = Math.min(GW - 1, Math.floor((j % w - b.x0) * GW / bw))
    const gy = Math.min(GH - 1, Math.floor((((j / w) | 0) - b.y0) * GH / bh))
    f[gy * GW + gx] += 1
  }
  const n = Math.sqrt(f.reduce((s, v) => s + v * v, 0)) || 1
  return { f: f.map(v => v / n), aspect: bw / bh }
}

function nearestDigit (feat, means) {
  let best = null
  let bd = Infinity
  for (const [d, m] of Object.entries(means)) {
    let s = 2 * (feat.aspect - m.aspect) ** 2
    for (let i = 0; i < feat.f.length; i++) s += (feat.f[i] - m.f[i]) ** 2
    if (s < bd) { bd = s; best = Number(d) }
  }
  return best
}

/** The number a box shows, or null (no digit, more than two). */
export function readNumber (bits, w, means) {
  const bs = blobs(bits, w)
  if (!bs.length || bs.length > 2) return null
  return Number(bs.map(b => nearestDigit(feature(b, w), means)).join(''))
}

/**
 * Mean digit shapes from masks whose numbers are known:
 * samples [{ bits, value }] (one box each).
 */
export function trainMeans (samples, w) {
  const acc = {}
  for (const { bits, value } of samples) {
    const bs = blobs(bits, w)
    const digits = String(value).split('').map(Number)
    if (bs.length !== digits.length) continue
    bs.forEach((b, k) => {
      const { f, aspect } = feature(b, w)
      const a = (acc[digits[k]] ||= { f: new Array(f.length).fill(0), aspect: 0, n: 0 })
      f.forEach((v, i) => { a.f[i] += v })
      a.aspect += aspect
      a.n++
    })
  }
  const means = {}
  for (const [d, a] of Object.entries(acc)) means[d] = { f: a.f.map(v => +(v / a.n).toFixed(4)), aspect: +(a.aspect / a.n).toFixed(4) }
  return means
}

/**
 * The time each state of one box's path first shows, from numbers read:
 * a coarse pass every `step` seconds, halving to `minGap` around every
 * change. A number off the path (a misread) is passed over; a change must
 * still read a moment later. A change behind a cut-away (nothing to read)
 * takes the cut's start, where the rally ended.
 * @param {{ set: number, top?: number, bottom?: number }[]} states one box's path (boxPath)
 * @param {(t: number) => Promise<number|null>} readValue the box's number at t
 */
export async function trackByValue (states, box, readValue, { from = 0, to, step = 10, minGap = 1, ahead = 3 } = {}) {
  const times = new Array(states.length).fill(null)
  const lower = new Array(states.length).fill(null)
  let seeks = 0
  const read = async (t) => { seeks++; return readValue(t) }
  // the state a number is, looking a few states on from k (null: off the path)
  const place = (v, k) => {
    if (v == null) return null
    for (let j = k; j <= Math.min(states.length - 1, k + ahead); j++) if (states[j][box] === v) return j
    return null
  }
  let last = from
  while (last < to && (await read(last)) !== states[0][box]) last += step
  if (last >= to) return { times, lower, seeks }
  times[0] = last
  let k = 0
  for (let t = last + step; t <= to && k < states.length - 1; t += step) {
    const j = place(await read(t), k)
    if (j == null || j === k) { if (j === k) last = t; continue }
    // still there a moment later?
    const again = place(await read(t + 2), k)
    if (again == null || again < j) continue
    // halve between the last sample of k and here
    let lo = last
    let hi = t
    while (hi - lo > minGap) {
      const m = Math.round((lo + hi) / 2 * 2) / 2
      const v = await read(m)
      const jm = place(v, k)
      if (jm === k) lo = m
      else hi = m // the new number, or a cut-away: the change is before
    }
    for (let i = k + 1; i <= j; i++) { times[i] = hi; lower[i] = lo }
    k = j
    last = t
  }
  return { times, lower, seeks }
}
