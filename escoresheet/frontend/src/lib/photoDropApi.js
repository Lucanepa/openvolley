/**
 * "Use your phone" for the photo of a roster list, the scoring device's side
 * (backend lib/photoDrops.js). The phone encrypts the picture with `key`, which
 * is only in the QR code's link (after the "#", never sent) and here; the
 * server passes on bytes it cannot read.
 */
const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const IV_BYTES = 12
const RETRY_MS = 2000

async function post(base, path, body, { signal, timeoutMs = 15000, keepalive = false } = {}) {
  const timeout = AbortSignal.timeout(timeoutMs)
  const res = await fetch(`${base}/api/photo/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
    keepalive,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (res.ok) return res
  const err = new Error(`photo ${path}: ${res.status}`)
  err.code = (await res.json().catch(() => null))?.code || 'OV_PHOTO_HTTP'
  throw err
}

/** A new link: { base, watch, key, url, endsAt }. */
export async function startPhotoDrop(base, { signal } = {}) {
  const { token, watch, ttlSeconds } = await (await post(base, 'start', {}, { signal })).json()
  const key = crypto.getRandomValues(new Uint8Array(32))
  return { base, watch, key, url: `${base}/photo#${token}.${base64url(key)}`, endsAt: Date.now() + ttlSeconds * 1000 }
}

/** The picture once the phone sent it. Rejects with code OV_PHOTO_NOT_FOUND when the link has ended. */
export async function receivePhoto(drop, { signal } = {}) {
  for (;;) {
    try {
      const { state } = await (await post(drop.base, 'wait', { watch: drop.watch, known: 'pending' }, { signal, timeoutMs: 40000 })).json()
      if (state === 'sent') break
    } catch (err) {
      // the hall's network came and went: on with it until the link has ended
      if (signal?.aborted || err.code === 'OV_PHOTO_NOT_FOUND' || Date.now() > drop.endsAt) throw err
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
    }
  }
  const sealed = new Uint8Array(await (await post(drop.base, 'take', { watch: drop.watch }, { signal, timeoutMs: 120000 })).arrayBuffer())
  const key = await crypto.subtle.importKey('raw', drop.key, 'AES-GCM', false, ['decrypt'])
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, IV_BYTES) }, key, sealed.subarray(IV_BYTES))
  return new Blob([plain], { type: 'image/jpeg' })
}

/** The link stops working at once (the dialog was closed). */
export function closePhotoDrop(drop) {
  post(drop.base, 'close', { watch: drop.watch }, { keepalive: true }).catch(() => {})
}
