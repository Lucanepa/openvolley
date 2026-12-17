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
    await db.matches.update(m.id, { cloudBlock: { code: GUEST_MOVED, guest: true, scorer: { platform: null, at } }, handoverPending: false })
    locked.push(m.id)
  }
  return locked
}

/** Take the copy back here: the lock goes, and the next sync hands the match over (handoverPending). */
export const takeBackGuestScoring = (matchId) => db.matches.update(matchId, { cloudBlock: null, handoverPending: true })

/** A restored key-store match is scored here from now on: the next sync claims it. */
export const markHandoverPending = (matchId) => db.matches.update(matchId, { handoverPending: true })
