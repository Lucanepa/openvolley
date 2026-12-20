/**
 * Handing a guest or Global match over to another device, without an account
 * (the relay's guestClaims, backend server.js). The match keeps its random
 * `globalKey`: the device that restores it by the backup code proves it holds
 * the key with an HMAC of the room and its own device id, and the relay keeps
 * that claim for the room. The device that lost the match verifies the proof
 * the same way and locks its copy (cloudBlock, ScorerMovedModal). The relay
 * holds no key and never checks a proof.
 */
import { createHMAC, createSHA256 } from 'hash-wasm'
import { db } from '../db/db'
import { usesKeyStore } from '../domain/matchKind'
import { actionCount, isAction } from './restoreCompare'

/** The cloudBlock code of a copy another device scores (ScorerMovedModal). */
export const GUEST_MOVED = 'OV_SCORER_MOVED'

/** HMAC-SHA256 (hex) of the room and device under the match key. */
export async function handoverProof(globalKey, matchId, deviceId) {
  const hmac = await createHMAC(createSHA256(), globalKey)
  hmac.init()
  hmac.update(`ov-handover\0${matchId}\0${deviceId}`)
  return hmac.digest('hex')
}

/**
 * The `handover` field of a sync that makes this device the scorer, or null
 * when the match is no guest or Global match, or the device has no id.
 */
export async function handoverOf(match, matchId, device) {
  if (!usesKeyStore(match) || !match.globalKey || !device?.id) return null
  return { proof: await handoverProof(match.globalKey, matchId, device.id) }
}

/**
 * A claim the relay sent: lock every copy of the room this device holds with
 * the same key, unless the claim names this device (then it is the relay's
 * answer to this device's own handover: that one is done). A wrong proof
 * changes nothing.
 * @returns {Promise<number[]>} the ids of the copies locked
 */
export async function lockForClaim(message, ownDeviceId) {
  if (!message || typeof message.matchId !== 'string' || typeof message.proof !== 'string') return []
  if (!message.deviceId) return []
  const own = message.deviceId === ownDeviceId
  const rows = (await db.matches.toArray()).filter((m) =>
    usesKeyStore(m) && m.globalKey && (m.seed_key || m.seedKey) === message.matchId && m.status !== 'final')
  const locked = []
  for (const m of rows) {
    const expect = await handoverProof(m.globalKey, message.matchId, message.deviceId)
    if (expect !== message.proof) continue
    if (own) {
      // the relay took this device's handover: its syncs stop claiming
      if (m.handoverPending) await db.matches.update(m.id, { handoverPending: false })
      continue
    }
    const at = Number.isFinite(message.at) ? new Date(message.at).toISOString() : null
    // unsent: how many of this copy's actions the other device never got (the
    // relay counts them, A2-F2): for the take-back dialog
    // In ScorerMovedModal's shape ({ count, last }): a bare number showed
    // nothing (R1 re-test 18.12, A2-F2 guest variant)
    const count = Number.isInteger(message.unsent) && message.unsent >= 0 ? message.unsent : null
    const unsent = count > 0 ? { count, last: newestActions(await db.events.where('matchId').equals(m.id).toArray(), count) } : null
    await db.matches.update(m.id, { cloudBlock: { code: GUEST_MOVED, guest: true, scorer: { platform: null, at }, ...(unsent ? { unsent } : {}) }, handoverPending: false })
    locked.push(m.id)
  }
  return locked
}

/** The key store's newest backup of a guest or Global match, opened with this copy's PINs; null when there is none or it is another match's. */
async function loadKeyStoreCopy(match, loadBackup = null) {
  if (!usesKeyStore(match) || !match.globalKey || match.id == null) return null
  const [{ loadGlobal }, { parseBackupText, matchBackupFromFile }, { openWithKnownPins }] = await Promise.all([
    import('./globalCloud'), import('./backupManager'), import('./backupFile')
  ])
  const text = await (loadBackup || ((k) => loadGlobal(k, 'backup')))(match.globalKey)
  if (!text) return null
  const data = await openWithKnownPins(matchBackupFromFile(parseBackupText(text)), [match.gamePin, match.refereePin])
  if (!Array.isArray(data?.events) || (data.match?.seed_key || data.match?.seedKey) !== (match.seed_key || match.seedKey)) return null
  return data
}

/**
 * The take-back's compare step for a guest or Global copy (ScorerMovedModal):
 * the score the key store holds now, and the actions this copy holds that it
 * does not: its events after the newest one in the key store copy. Offline
 * or without a copy, null (the take-back needs a connection anyway).
 * @returns {Promise<{ score: object, unsent: { count: number, last: object[] } } | null>}
 */
export async function previewGuestCopy(match, { loadBackup = null } = {}) {
  const data = await loadKeyStoreCopy(match, loadBackup)
  if (!data) return null
  const { setScore } = await import('./deviceMatches')
  const { resolveBestOf } = await import('./matchFormat')
  const copyLast = Math.max(0, ...data.events.map((e) => Number(e.ts) || 0))
  const local = await db.events.where('matchId').equals(match.id).toArray()
  const after = local.filter((e) => (Number(e.ts) || 0) > copyLast && !LIGHT_EVENTS.includes(e.type))
  // by time, or by count when the copy's events carry later times than this
  // device's (a take-over restores them with its own clock): the larger
  const count = Math.max(after.length, actionCount(local) - actionCount(data.events))
  return { score: setScore(data.sets || [], resolveBestOf(data.match), data.events), unsent: { count, last: newestActions(local, count) } }
}

// The newest `count` (at most 3) of these events' actions, for ScorerMovedModal
function newestActions(events, count) {
  return (events || []).filter(isAction).sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0) || (Number(b.ts) || 0) - (Number(a.ts) || 0))
    .slice(0, Math.min(count, 3))
    .map((e) => ({ type: e.type ?? null, set: e.setIndex ?? null, scoreA: e.stateSnapshot?.pointsA ?? null, scoreB: e.stateSnapshot?.pointsB ?? null }))
}

// Events a copy does not hold as actions (utils/deviceSelfCheck, Scoreboard lightweightEvents)
const LIGHT_EVENTS = ['rally_start', 'replay']

/**
 * The other device's newest copy (the key store's backup, opened with this
 * copy's PINs) replaces this one when it holds more events: a take-back
 * continues from the other device's score, not from this copy's older one.
 * @returns {Promise<boolean>} whether this copy was replaced
 */
export async function pullNewerGuestCopy(match, { loadBackup = null } = {}) {
  const data = await loadKeyStoreCopy(match, loadBackup)
  if (!data) return false
  const here = await db.events.where('matchId').equals(match.id).count()
  if (data.events.length <= here) return false
  const { restoreMatchInPlace } = await import('./backupManager')
  await restoreMatchInPlace(match.id, data, { replaceNewer: true, checkServer: async () => false })
  return true
}

// The device that scores the match now: marked as a key-store match, so its
// backups (debounced, utils/logger triggerContinuousBackup) do not wait for the
// answer a restored match does not have yet
const backupEveryAction = (matchId) => import('./globalCloud')
  .then(({ markGlobalMatch }) => markGlobalMatch(matchId))
  .catch(() => {})

/**
 * Take the copy back here: the other device's newer copy first
 * (pullNewerGuestCopy; best effort, offline keeps this one), then the lock
 * goes and the next sync hands the match over (handoverPending).
 * keepLocal ("Keep this device's score"): this copy's score goes to the key
 * store first, in place of the other device's, and the lock goes only when
 * that is stored. Throws when it is not (the lock stays).
 */
export async function takeBackGuestScoring(matchId, { keepLocal = false } = {}) {
  const match = await db.matches.get(matchId)
  if (keepLocal) return keepLocalGuestScoring(match)
  try { await pullNewerGuestCopy(match) } catch (err) { console.warn('[guestHandover] newest copy not loaded:', err?.message) }
  backupEveryAction(matchId)
  return db.matches.update(matchId, { cloudBlock: null, handoverPending: true })
}

async function keepLocalGuestScoring(match) {
  // the store refuses a locked copy's backup (uploadGlobalBackup): the lock is lifted for the upload only
  const block = match.cloudBlock ?? null
  const { exportMatchData } = await import('./backupManager')
  const { uploadBackupToCloud } = await import('./logger')
  await db.matches.update(match.id, { cloudBlock: null })
  let stored = null
  try { stored = await uploadBackupToCloud(match.id, await exportMatchData(match.id)) } catch { stored = null }
  if (!stored) {
    await db.matches.update(match.id, { cloudBlock: block })
    throw new Error('guest keep-local: backup not stored')
  }
  return db.matches.update(match.id, { handoverPending: true })
}

/** A restored key-store match is scored here from now on: the next sync claims it. */
export async function markHandoverPending(matchId) {
  backupEveryAction(matchId)
  return db.matches.update(matchId, { handoverPending: true })
}
