/**
 * A match without an account found again by its MATCH NUMBER and GAME PIN
 * (owner 18.12.2026, chaos test A5-F1: grandma's tablet died, and the match
 * sheet only had the number and the game PIN; the 22-character backup code
 * was under Match setup › Backups). Backend: lib/globalLookup.js.
 *
 * The scoring device keeps a lookup entry on the server next to its cloud
 * backup (utils/globalCloud): the backup's key (globalKey) wrapped here with
 * a key derived from the game PIN (argon2id, utils/backupCrypto/kdf), and the
 * PIN itself for the server's own slow check. A new device sends number + PIN,
 * gets the wraps of the matches whose PIN it is, unwraps the key here and
 * loads the backup by that key as Restore by backup code does.
 *
 * Every call returns a plain result and never throws.
 */
import { getCloudApiUrl } from './backendConfig'
import { derivePinKey, KDF_PARAMS } from './backupCrypto/kdf'
import { fromBase64, randomBytes, toBase64 } from './backupCrypto/envelope'
import { isGlobalKey } from './globalCloud'
import { fetchRetryingBusy } from './globalPending'

const AAD = new TextEncoder().encode('openvolley-global-lookup-v1')
const PIN_RE = /^\d{6}$/

/** The match number as the server keeps it (lib/globalLookup.js normalizeNumber), else null. */
export function lookupNumber(raw) {
  const s = typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : typeof raw === 'string' ? raw.trim() : ''
  return /^[0-9A-Za-z._-]{1,20}$/.test(s) ? s : null
}

async function post(action, payload, { fetchImpl = fetch } = {}) {
  const url = getCloudApiUrl(`/api/global/${action}`)
  if (!url) return { ok: false, reason: 'no-backend', status: 0 }
  try {
    const res = await fetchRetryingBusy(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, { fetchImpl })
    const json = await res.json().catch(() => null)
    if (!res.ok || json?.error) {
      const header = Number(res.headers?.get?.('Retry-After'))
      const retryAfter = Number.isFinite(json?.error?.retryAfter) ? json.error.retryAfter : Number.isFinite(header) && header > 0 ? header : null
      return { ok: false, status: res.status, reason: json?.error?.code || `HTTP ${res.status}`, retryAfter }
    }
    return { ok: true, status: res.status, data: json?.data ?? null }
  } catch (err) {
    return { ok: false, status: 0, reason: err?.message || 'network' }
  }
}

async function aesKey(pin, salt, params) {
  const raw = await derivePinKey(pin, salt, params)
  return globalThis.crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

/** The backup key wrapped with the game PIN: { v: 1, kdf, iv, ct } (what the server keeps). */
export async function wrapKey(globalKey, pin) {
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = await aesKey(pin, salt, KDF_PARAMS)
  const ct = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: AAD }, key, new TextEncoder().encode(globalKey)))
  return { v: 1, kdf: { ...KDF_PARAMS, salt: toBase64(salt) }, iv: toBase64(iv), ct: toBase64(ct) }
}

/** The backup key of a wrap, or null (another PIN, a damaged wrap). */
export async function unwrapKey(wrap, pin) {
  try {
    const { salt, ...params } = wrap.kdf
    const key = await aesKey(pin, fromBase64(salt), params)
    const out = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(wrap.iv), additionalData: AAD }, key, fromBase64(wrap.ct))
    const k = new TextDecoder().decode(out)
    return isGlobalKey(k) ? k : null
  } catch {
    return null
  }
}

// One registration per key, number and PIN a day: the server's entry lives as
// long as the backup it points to (each registration refreshes it)
const REGISTER_EVERY_MS = 24 * 60 * 60 * 1000
const registered = new Map() // key -> { sig, at }

/**
 * The scoring device registers (or refreshes) its match's entry: after a
 * cloud backup was stored (utils/globalCloud uploadGlobalBackup).
 * @param {{ gameN?: string|number, gameNumber?: string|number, game_n?: string|number, gamePin?: string, globalKey?: string }} match
 */
export async function registerLookup(match, options) {
  const number = lookupNumber(match?.gameN ?? match?.gameNumber ?? match?.game_n)
  const pin = typeof match?.gamePin === 'string' ? match.gamePin.trim() : ''
  const key = match?.globalKey
  if (!number || !PIN_RE.test(pin) || !isGlobalKey(key)) return { ok: false, reason: 'incomplete' }
  const sig = `${number}\n${pin}`
  const last = registered.get(key)
  if (last && last.sig === sig && Date.now() - last.at < REGISTER_EVERY_MS) return { ok: true, cached: true }
  const r = await post('lookup-save', { number, key, pin, wrap: await wrapKey(key, pin) }, options)
  if (r.ok) registered.set(key, { sig, at: Date.now() })
  return r
}

/**
 * The backup keys of the matches with this number and game PIN (newest
 * first): { ok: true, keys } — an empty list for nothing found (an unknown
 * number and a wrong PIN answer alike); { ok: false, status: 429, retryAfter }
 * when this network typed too many wrong PINs.
 */
export async function findByNumber(numberRaw, pinRaw, options) {
  const number = lookupNumber(numberRaw)
  const pin = String(pinRaw ?? '').trim()
  if (!number || !PIN_RE.test(pin)) return { ok: true, keys: [] }
  const r = await post('lookup', { number, pin }, options)
  if (!r.ok) return r
  const keys = []
  for (const m of Array.isArray(r.data?.matches) ? r.data.matches : []) {
    const k = await unwrapKey(m.wrap, pin)
    if (k && !keys.includes(k)) keys.push(k)
  }
  // the rooms of this number and game PIN the relay holds now ({ set, home, away, at }): the match is scored right now
  return { ok: true, keys, live: Array.isArray(r.data?.live) ? r.data.live : [] }
}

/** Is a match with this number live on the relay or kept in the cloud (New match duplicate check)? */
export async function numberInUse(numberRaw, options) {
  const number = lookupNumber(numberRaw)
  if (!number) return false
  const r = await post('known', { number }, options)
  return r.ok && r.data?.exists === true
}

// A delete the server did not get (no connection, a busy or failing server)
// waits on the device and is sent again: on start, when the device comes back
// online and every 10 minutes, for at most PENDING_DELETE_DAYS. The key is the
// proof, as for every Global store call. (Follow-up 18.12: the hall Wi-Fi down
// at "Delete match" left the backup on the server for 180 days.)
export const PENDING_DELETES_KEY = 'ov-pending-cloud-deletes'
const PENDING_DELETE_DAYS = 7
const MAX_PENDING_DELETES = 50
const retryable = (r) => !r.ok && r.reason !== 'no-backend' && (r.status === 0 || r.status === 429 || r.status >= 500)
function readPending() {
  try {
    const list = JSON.parse(localStorage.getItem(PENDING_DELETES_KEY) || '[]')
    const cutoff = Date.now() - PENDING_DELETE_DAYS * 86400_000
    return Array.isArray(list) ? list.filter((p) => p && isGlobalKey(p.key) && Number(p.at) > cutoff) : []
  } catch { return [] }
}
function writePending(list) {
  try {
    if (list.length) localStorage.setItem(PENDING_DELETES_KEY, JSON.stringify(list.slice(-MAX_PENDING_DELETES)))
    else localStorage.removeItem(PENDING_DELETES_KEY)
  } catch { /* private mode: tried again only while this page is open */ }
}

/**
 * The match was deleted on this device: its cloud backup and its entry go
 * (A2-F9). One the server cannot take now is kept and sent again later
 * (retryPendingCloudDeletes): { ok: false, pending: true }.
 */
export async function deleteFromCloud(match, options) {
  const key = match?.globalKey
  if (!isGlobalKey(key)) return { ok: false, reason: 'key' }
  registered.delete(key)
  const number = lookupNumber(match?.gameN ?? match?.gameNumber ?? match?.game_n)
  const r = await post('delete', { key, number }, options)
  if (retryable(r)) {
    writePending([...readPending().filter((p) => p.key !== key), { key, number, at: Date.now() }])
    return { ...r, pending: true }
  }
  return r
}

/** Send the deletes that are still waiting; returns how many are left. */
export async function retryPendingCloudDeletes(options) {
  const left = []
  for (const p of readPending()) {
    const r = await post('delete', { key: p.key, number: p.number ?? null }, options)
    if (retryable(r)) left.push(p)
  }
  writePending(left)
  return left.length
}

let retryTimer = null
/** On start (App.jsx): now, when the device comes back online, and every 10 minutes while some wait. */
export function startPendingCloudDeletes() {
  if (retryTimer || typeof window === 'undefined') return
  const run = () => { if (readPending().length) retryPendingCloudDeletes().catch(() => {}) }
  window.addEventListener('online', run)
  retryTimer = setInterval(run, 10 * 60 * 1000)
  run()
}

/**
 * The backup of a match without an account by its number and game PIN, as
 * Restore by backup code takes it back (utils/globalCloud globalRestoreData):
 *   { data }                   found and opened (the newest that opens)
 *   { notFound: true }         nothing with this number and PIN
 *   { locked: true, retryAfter } this network typed too many wrong PINs (seconds)
 *   { error: reason }          no answer from the server
 */
export async function restoreDataByNumber(number, pin, options) {
  const found = await findByNumber(number, pin, options)
  if (!found.ok) return found.status === 429 ? { locked: true, retryAfter: found.retryAfter ?? null } : { error: found.reason || 'network' }
  const [{ loadGlobal, globalRestoreData }, { parseBackupText, matchBackupFromFile }, { openWithKnownPins }] = await Promise.all([
    import('./globalCloud'), import('./backupManager'), import('./backupFile')
  ])
  for (const key of found.keys) {
    try {
      const text = await loadGlobal(key, 'backup')
      if (!text) continue
      const data = globalRestoreData(await openWithKnownPins(matchBackupFromFile(parseBackupText(text)), [String(pin).trim()]))
      if (data) return { data, live: found.live || [] }
    } catch { /* the next one */ }
  }
  return { notFound: true }
}

export { waitLabel } from './waitLabel'
