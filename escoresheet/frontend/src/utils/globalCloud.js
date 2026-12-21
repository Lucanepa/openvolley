import { getCloudApiUrl } from './backendConfig'
import { db } from '../db/db'
import { usesKeyStore } from '../domain/matchKind'
import { GUEST_MOVED } from './guestHandover'
import { dropGlobalPending, fetchRetryingBusy, isRetryableRefusal, keepGlobalPending, retryAfterOf, stoppedByReopen, uploadSignal } from './globalPending'

/**
 * The Global tool's server side (backend lib/globalStore.js): a match's backup
 * and its finished scoresheet, no account, no database row. The match keeps a
 * random key (`globalKey`, made when the match is created, 128 bits); the key
 * is the only way to the files, so it is also the "backup code" a scorer can
 * restore from. Everything here is best effort and never throws: courtside
 * offline is normal, the match stays on the device.
 */

/**
 * Whether a match's backups go to the cloud: every match but a test match,
 * and a Global match (stored as a test match, with its own store by its key).
 */
export const sendsCloudBackup = (match) => !!match && (match.test !== true || usesKeyStore(match))

/** 22 base64url characters = 128 random bits. */
export function newGlobalKey() {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export const isGlobalKey = (k) => typeof k === 'string' && /^[A-Za-z0-9_-]{22,64}$/.test(k)

const toBase64 = async (body) => {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(await body.arrayBuffer())
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

const offline = () => {
  try { return localStorage.getItem('offlineMode') === 'true' || (typeof navigator !== 'undefined' && navigator.onLine === false) } catch { return false }
}

async function post(action, payload) {
  const url = getCloudApiUrl(`/api/global/${action}`)
  if (!url || offline()) return { ok: false, reason: 'offline' }
  // a stalled upload gives up after 2 min (a final one stays kept for the retry
  // pass); a reopen of the match stops it (globalPending abortUploadsOf)
  const up = action === 'save' && isGlobalKey(payload?.key) ? uploadSignal(payload.key) : null
  try {
    const signal = up ? up.signal : (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(120000) : undefined)
    const res = await fetchRetryingBusy(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal })
    const json = await res.json().catch(() => null)
    if (!res.ok || json?.error) return { ok: false, reason: json?.error?.code || `HTTP ${res.status}`, status: res.status, retryAfter: retryAfterOf(res), permanent: res.status >= 400 && res.status < 500 && res.status !== 429 }
    return { ok: true, data: json?.data ?? null }
  } catch (err) {
    return { ok: false, reason: stoppedByReopen(up?.signal) ? 'stopped' : (err?.message || 'network') }
  } finally {
    up?.done()
  }
}

/** The request body of a file for the store. */
async function saveBody(key, kind, body, contentType) {
  return { key, kind, contentType, fileBase64: await toBase64(body) }
}

/** Store a file ('backup' JSON string, 'scoresheet' / 'scoresheet-final' PDF blob). */
export async function saveGlobal(key, kind, body, contentType) {
  if (!isGlobalKey(key)) return { ok: false, reason: 'key' }
  const r = await post('save', await saveBody(key, kind, body, contentType))
  // a newer copy of the file is stored: one kept from earlier must not overwrite it later
  if (r.ok) await dropGlobalPending({ id: `${key}|${kind}` })
  return r
}

/** The stored file as text (backup) or a Blob (PDF), or null when there is none. */
export async function loadGlobal(key, kind) {
  if (!isGlobalKey(key)) return null
  const r = await post('load', { key, kind })
  if (!r.ok || !r.data?.fileBase64) return null
  const bin = atob(r.data.fileBase64)
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
  return kind === 'backup' ? new TextDecoder().decode(bytes) : new Blob([bytes], { type: r.data.contentType })
}

/** Is this match a Global match? (cached: the continuous backup asks on every action) */
const globalIds = new Map()
export async function isGlobalMatchId(matchId) {
  if (matchId == null) return false
  if (globalIds.has(matchId)) return globalIds.get(matchId)
  try {
    const m = await db.matches.get(matchId)
    const g = usesKeyStore(m) && isGlobalKey(m.globalKey)
    globalIds.set(matchId, g)
    return g
  } catch { return false }
}
/** Known answer without a read: true | false | undefined (not asked yet). */
export const peekGlobalMatch = (matchId) => globalIds.get(matchId)
export const markGlobalMatch = (matchId, isGlobal = true) => { globalIds.set(matchId, isGlobal) }
export const forgetGlobalMatchIds = () => globalIds.clear()

/**
 * The backup file of a Global match as every other backup file is written
 * (utils/backupFile, the cloud copy's options): no PINs or session ids in the
 * clear, encrypted so the match's referee PIN (or the league's recovery key)
 * opens it; the connection PINs ride inside the encryption for a restore on
 * another device. Throws when it cannot be sealed: never stored in the clear.
 */
async function globalBackupText(matchId, backupData) {
  const [{ backupFileText }, { isEncryptedBackup }] = await Promise.all([import('./backupFile'), import('./backupCrypto/envelope')])
  // hideReadable: the code alone shows no teams or scores before the PIN (A2-F9)
  const text = await backupFileText(matchId ?? backupData?.match?.id, backupData, new Date(), { keepConnectionPins: true, hideReadable: true })
  // a match with no PIN gets a plain file (names, birth dates in the clear):
  // the Global store keeps only an encrypted one (backend lib/globalStore.js)
  let sealed = false
  try { sealed = isEncryptedBackup(JSON.parse(text)) } catch { /* not JSON */ }
  if (!sealed) throw new Error('the match has no PIN to encrypt its backup')
  return text
}

/**
 * A backup read by its code, as Restore match takes it back: only a match
 * that keeps its files in this store (domain/matchKind usesKeyStore), a
 * Global match or a guest match (the Swiss "New match" signed out), each
 * kept as the kind it is (audit LOG-07: a guest backup was stored but never
 * restored). A real match that stays local (isLocalOnly: the sync queue and
 * the restore never send it to the league's server). A backup made before
 * 2026-11-17 holds test: true, dropped here. null for anything else: a code
 * that holds an official match, or a file someone with the code replaced, is
 * not restored into this device's official matches.
 */
export function globalRestoreData(data) {
  if (!data || typeof data !== 'object' || !data.match || !usesKeyStore(data.match)) return null
  const kind = data.match.global === true ? { global: true } : { guest: true }
  return { ...data, match: { ...data.match, ...kind, test: false } }
}

/**
 * A Global match made before 2026-11-17 was stored test-flagged, so its
 * tablets, livescore and TV took it for practice. It is a real match that
 * stays local (domain/matchKind): the flag goes. Returns how many changed.
 */
export async function upgradeGlobalMatches(database) {
  return database.matches.filter(m => m?.global === true && m.test === true).modify({ test: false })
}

/** The every-action / set-end backup of a Global match (the newest copy replaces the last). */
export async function uploadGlobalBackup(backupData, matchId = null) {
  const m = backupData?.match
  if (!usesKeyStore(m) || !isGlobalKey(m.globalKey)) return null
  // a copy another device scores now (utils/guestHandover) never replaces
  // that device's newer backup with its older one
  const row = matchId != null ? await db.matches.get(matchId).catch(() => null) : null
  if ((row || m)?.cloudBlock?.code === GUEST_MOVED) return null
  let text
  try {
    text = await globalBackupText(matchId, backupData)
  } catch (err) {
    console.warn('[Global] Backup not sealed, not stored:', err?.message)
    return null
  }
  const r = await saveGlobal(m.globalKey, 'backup', text, 'application/json')
  if (!r.ok && r.reason !== 'offline') console.warn('[Global] Backup not stored:', r.reason)
  // its lookup entry: a new device finds it by match number + game PIN
  // (utils/globalLookup; at most once a day per key, number and PIN), not awaited
  if (r.ok) {
    import('./globalLookup')
      .then(({ registerLookup }) => registerLookup({ ...m, ...(row ? { gameN: row.gameN ?? row.game_n ?? m.gameN, gamePin: row.gamePin ?? m.gamePin } : {}) }))
      .then((x) => { if (x && !x.ok && x.reason !== 'incomplete') console.warn('[Global] Lookup entry not stored:', x.reason) })
      .catch(() => {})
  }
  // "Save in the cloud" on: the readable copy too (utils/globalCloudDb), not awaited
  saveCloudCopy(backupData, matchId)
  return r.ok ? `global/${m.globalKey}/backup` : null
}

/**
 * The opt-in readable copy in the database (utils/globalCloudDb), best effort.
 * `final`: the closed match's copy, kept and sent again later when the server
 * refuses it for now (utils/globalPending): no later save would bring it.
 */
function saveCloudCopy(backupData, matchId, pdfBlob = null, { final = false } = {}) {
  const m = backupData?.match
  if (m?.global !== true || m.cloud !== true) return final ? null : Promise.resolve(null)
  const data = matchId != null && m.id == null ? { ...backupData, match: { ...m, id: matchId } } : backupData
  let queued = () => {}
  const isQueued = new Promise((r) => { queued = r })
  const done = import('./globalCloudDb')
    .then(({ saveGlobalCloud }) => saveGlobalCloud(data, { pdfBlob, database: db, keepIfRefused: final, onQueued: queued }))
    .catch(() => null)
    .finally(() => queued())
  // final: { queued (the copy kept on the device), done }
  return final ? { queued: isQueued, done } : done
}

/**
 * The closed match: its PDF and its final backup, retried a few times (never
 * queued: nothing of a Global match goes through the sync queue). One the
 * server still refuses for now (a hall's daily share spent: 429 until the day
 * ends, a busy or full server, no connection) is kept on the device and sent
 * again after the server's Retry-After (utils/globalPending; 2611 review,
 * SR-4): { ok, pending } (pending: the uploads kept for later).
 */
export async function uploadGlobalFinal({ match, matchId = null, pdfBlob, backupData }, { retries = 3, waitMs = 4000, onQueued = null } = {}) {
  if (!usesKeyStore(match) || !isGlobalKey(match.globalKey)) { onQueued?.(); return { ok: false, reason: 'not-global' } }
  const jobs = []
  let allOk = true
  let pending = 0
  if (pdfBlob) jobs.push(['scoresheet-final', pdfBlob, 'application/pdf'])
  if (backupData) {
    try {
      jobs.push(['backup', await globalBackupText(matchId ?? match.id, backupData), 'application/json'])
    } catch (err) {
      console.warn('[Global] Final backup not sealed, not stored:', err?.message)
      allOk = false
    }
  }
  allOk = allOk && jobs.length > 0
  // Kept on the device BEFORE anything is sent, removed once stored: closed
  // and quit while an upload stalled, the match left nothing to send again
  // (Close deletes it; audit 20.12). The retry pass waits its first minute.
  const bodies = []
  for (const [kind, body, type] of jobs) {
    const id = `${match.globalKey}|${kind}`
    const request = await saveBody(match.globalKey, kind, body, type)
    bodies.push([kind, request, id])
    await keepGlobalPending({ id, path: '/api/global/save', body: request })
  }
  // the cloud copy with the final PDF (not part of allOk: the store above is the scorer's safety net)
  const cloud = backupData ? saveCloudCopy(backupData, matchId ?? match.id, pdfBlob, { final: true }) : null
  if (cloud) await cloud.queued
  onQueued?.()
  for (const [kind, request, id] of bodies) {
    let r
    for (let i = 0; i <= retries; i++) {
      // reopened meanwhile (its kept upload dropped): the old approval goes no further
      if (!(await db.global_pending.get(id).catch(() => true))) return { ok: false, pending, reason: 'reopened' }
      r = await post('save', request)
      if (r.ok || r.permanent || r.reason === 'offline') break
      if (i < retries) await new Promise((res) => setTimeout(res, waitMs * (i + 1)))
    }
    if (r.reason === 'stopped') return { ok: false, pending, reason: 'reopened' }
    if (r.ok) {
      await dropGlobalPending({ id })
      continue
    }
    allOk = false
    if (!r.permanent && (r.reason === 'offline' || isRetryableRefusal(r.status))) {
      // kept: the server's wait from now on
      if (await keepGlobalPending({ id, path: '/api/global/save', body: request, retryAfterSec: r.retryAfter })) pending++
    } else {
      console.warn(`[Global] Final ${kind} refused for good:`, r.reason)
      await dropGlobalPending({ id })
    }
  }
  return { ok: allOk, pending }
}
