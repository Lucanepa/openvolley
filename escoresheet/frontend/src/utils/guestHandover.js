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
    const unsent = Number.isInteger(message.unsent) && message.unsent >= 0 ? message.unsent : null
    await db.matches.update(m.id, { cloudBlock: { code: GUEST_MOVED, guest: true, scorer: { platform: null, at }, ...(unsent !== null ? { unsent } : {}) }, handoverPending: false })
    locked.push(m.id)
  }
  return locked
}

/**
 * The other device's newest copy (the key store's backup, opened with this
 * copy's PINs) replaces this one when it holds more events: a take-back
 * continues from the other device's score, not from this copy's older one.
 * @returns {Promise<boolean>} whether this copy was replaced
 */
export async function pullNewerGuestCopy(match, { loadBackup = null } = {}) {
  if (!usesKeyStore(match) || !match.globalKey || match.id == null) return false
  const [{ loadGlobal }, { parseBackupText, matchBackupFromFile, restoreMatchInPlace }, { openWithKnownPins }] = await Promise.all([
    import('./globalCloud'), import('./backupManager'), import('./backupFile')
  ])
  const text = await (loadBackup || ((k) => loadGlobal(k, 'backup')))(match.globalKey)
  if (!text) return false
  const data = await openWithKnownPins(matchBackupFromFile(parseBackupText(text)), [match.gamePin, match.refereePin])
  if (!Array.isArray(data?.events) || (data.match?.seed_key || data.match?.seedKey) !== (match.seed_key || match.seedKey)) return false
  const here = await db.events.where('matchId').equals(match.id).count()
  if (data.events.length <= here) return false
  await restoreMatchInPlace(match.id, data, { replaceNewer: true, checkServer: async () => false })
  return true
}

// The device that scores the match now: its backup goes up after every action
// for a while, so a take-back (or the next handover) starts from its newest score
// (marked as a key-store match first: a restored one is not yet, and its
// backups waited for that answer; utils/logger triggerContinuousBackup)
const backupEveryAction = (matchId) => Promise.all([import('./globalCloud'), import('./logger')])
  .then(([{ markGlobalMatch }, { backupEveryActionFor }]) => { markGlobalMatch(matchId); backupEveryActionFor(matchId) })
  .catch(() => {})

/**
 * Take the copy back here: the other device's newer copy first
 * (pullNewerGuestCopy; best effort, offline keeps this one), then the lock
 * goes and the next sync hands the match over (handoverPending).
 */
export async function takeBackGuestScoring(matchId) {
  const match = await db.matches.get(matchId)
  try { await pullNewerGuestCopy(match) } catch (err) { console.warn('[guestHandover] newest copy not loaded:', err?.message) }
  backupEveryAction(matchId)
  return db.matches.update(matchId, { cloudBlock: null, handoverPending: true })
}

/** A restored key-store match is scored here from now on: the next sync claims it. */
export async function markHandoverPending(matchId) {
  backupEveryAction(matchId)
  return db.matches.update(matchId, { handoverPending: true })
}
