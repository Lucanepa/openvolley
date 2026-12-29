/**
 * Photo of a roster list from another device ("Use your phone" in the roster
 * import): the scoring device shows a QR code, the phone takes the picture and
 * sends it here, the scoring device takes it. Cloud only, no account.
 *
 * The phone encrypts the picture (AES-GCM) with a key that is only in the QR
 * code's link, after the "#", which a browser never sends: what passes here
 * cannot be read here. Memory only; gone once taken, at the latest after 10
 * minutes. Nothing but counts and error codes is ever logged.
 *
 *   start { }                       -> 201 { ok, token, watch, ttlSeconds }
 *   open  { k }                     -> 200 { ok }                (the link is live)
 *   send  bytes, X-OV-Photo: <k>    -> 200 { ok }                (single use)
 *   wait  { watch, known? }         -> 200 { ok, state }         (long-poll, <= 25 s)
 *   take  { watch }                 -> 200 the bytes, then gone
 *   close { watch }                 -> 200 { ok }                (idempotent)
 */
export const PHOTO_TTL_MS = 10 * 60 * 1000
export const PHOTO_MAX_BYTES = 6 * 1024 * 1024
export const PHOTO_BODY_MAX = 1024
const WAIT_MS = 25 * 1000
const RATE_WINDOW_MS = 5 * 60 * 1000
export const PHOTO_CAPS = Object.freeze({ live: 500, livePerIp: 10, startPerIp: 30, phonePerIp: 120, totalBytes: 60 * 1024 * 1024 })
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/
const ENDPOINTS = ['start', 'open', 'send', 'wait', 'take', 'close']

const STATUS = { BAD_REQUEST: 400, NOT_FOUND: 404, USED: 409, TOO_LARGE: 413, RATE_LIMITED: 429, BUSY: 503 }
export function photoError(name) {
  return { status: STATUS[name], body: { ok: false, code: `OV_PHOTO_${name}` } }
}

/** The endpoint of an /api/photo/* path, or null. */
export function photoEndpointOf(pathname) {
  const m = /^\/api\/photo\/([a-z]+)$/.exec(pathname)
  return m && ENDPOINTS.includes(m[1]) ? m[1] : null
}

export function createPhotoDrops({ randomBytes, sha256, now = Date.now, caps = PHOTO_CAPS, waitMs = WAIT_MS }) {
  const byToken = new Map() // sha256(token) -> drop
  const byWatch = new Map() // sha256(watch) -> drop
  const hits = new Map() // "kind:ip" -> { n, until }
  let reserved = 0 // bytes held, and promised to uploads under way

  const secret = () => randomBytes(32).toString('base64url')
  const limited = (key, max) => {
    const h = hits.get(key)
    if (!h || h.until <= now()) { hits.set(key, { n: 1, until: now() + RATE_WINDOW_MS }); return false }
    return ++h.n > max
  }
  const wake = (d) => { for (const w of [...d.waiters]) w() }
  const free = (d) => { reserved -= d.bytes; d.bytes = 0; d.data = null }
  const end = (d) => {
    if (d.state === 'gone') return
    d.state = 'gone'
    free(d)
    byToken.delete(d.tokenHash)
    byWatch.delete(d.watchHash)
    wake(d)
  }
  const sweep = () => {
    for (const d of [...byWatch.values()]) if (d.until <= now()) end(d)
    for (const [k, h] of hits) if (h.until <= now()) hits.delete(k)
  }
  const find = (map, value) => {
    sweep()
    return typeof value === 'string' && SECRET_RE.test(value) ? map.get(sha256(value)) || null : null
  }

  return {
    sweep,
    size: () => ({ live: byWatch.size, bytes: reserved }),
    start(ip) {
      sweep()
      if (limited(`start:${ip}`, caps.startPerIp)) return photoError('RATE_LIMITED')
      if (byWatch.size >= caps.live || [...byWatch.values()].filter((d) => d.ip === ip).length >= caps.livePerIp) return photoError('BUSY')
      const token = secret()
      const watch = secret()
      const d = { ip, tokenHash: sha256(token), watchHash: sha256(watch), state: 'pending', until: now() + PHOTO_TTL_MS, data: null, bytes: 0, waiters: new Set() }
      byToken.set(d.tokenHash, d)
      byWatch.set(d.watchHash, d)
      return { status: 201, body: { ok: true, token, watch, ttlSeconds: PHOTO_TTL_MS / 1000 } }
    },
    open(ip, k) {
      if (limited(`phone:${ip}`, caps.phonePerIp)) return photoError('RATE_LIMITED')
      const d = find(byToken, k)
      if (!d) return photoError('NOT_FOUND')
      return d.state === 'sent' ? photoError('USED') : { status: 200, body: { ok: true } }
    },
    /** Before the picture is read: { error } or { store(buffer), cancel() }. One upload at a time per link. */
    beginSend(ip, k, length) {
      if (limited(`phone:${ip}`, caps.phonePerIp)) return { error: photoError('RATE_LIMITED') }
      const d = find(byToken, k)
      if (!d) return { error: photoError('NOT_FOUND') }
      if (d.state === 'sent') return { error: photoError('USED') }
      if (!Number.isInteger(length) || length < 29) return { error: photoError('BAD_REQUEST') } // iv + tag at least
      if (length > PHOTO_MAX_BYTES) return { error: photoError('TOO_LARGE') }
      if (d.bytes || reserved + length > caps.totalBytes) return { error: photoError('BUSY') }
      d.bytes = length
      reserved += length
      return {
        store(buffer) {
          if (d.state !== 'pending') return photoError('NOT_FOUND') // closed or expired meanwhile
          if (buffer.length !== length) { free(d); return photoError('BAD_REQUEST') }
          d.data = buffer
          d.state = 'sent'
          wake(d)
          return { status: 200, body: { ok: true } }
        },
        cancel() { if (d.state === 'pending') free(d) },
      }
    },
    async wait({ watch, known }, { signal } = {}) {
      const d = find(byWatch, watch)
      if (!d) return photoError('NOT_FOUND')
      if (d.state === known) {
        await new Promise((resolve) => {
          const done = () => { clearTimeout(timer); d.waiters.delete(done); signal?.removeEventListener('abort', done); resolve() }
          const timer = setTimeout(done, Math.min(waitMs, Math.max(0, d.until - now())))
          d.waiters.add(done)
          signal?.addEventListener('abort', done, { once: true })
        })
      }
      sweep()
      return d.state === 'gone' ? photoError('NOT_FOUND') : { status: 200, body: { ok: true, state: d.state } }
    },
    /** The picture; it is gone from here with this answer. */
    take(watch) {
      const d = find(byWatch, watch)
      if (!d || d.state !== 'sent') return photoError('NOT_FOUND')
      const data = d.data
      end(d)
      return { status: 200, data }
    },
    close(watch) {
      const d = find(byWatch, watch)
      if (d) end(d)
      return { status: 200, body: { ok: true } }
    },
  }
}
