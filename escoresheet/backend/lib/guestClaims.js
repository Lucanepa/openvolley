/**
 * guestClaims — the latest "scored on this device now" claim of each guest or
 * Global room (server.js setGuestClaim, PR #481), bounded. Chaos test
 * 2026-12-18 (A3 F1): each claim was kept 30 days whatever happened to its
 * room, so an anonymous churn of made-up rooms with a handover proof kept
 * about 845 B per claim and filled the 256 MB heap within minutes from one
 * IPv6 /56. Now:
 *
 *  - a claim lives only while the relay holds its room key (in play, held for
 *    the take-over grace, or lapsed with its game PIN): server.js drops it
 *    with the key's claim (releaseRoomClaim) and sweeps the rest on its 30 s
 *    timer (sweep(isHeld)); never longer than keepMs;
 *  - at most `perAddress` claims per address bucket (IPv6 /64, IPv4 address)
 *    and `perNet` per wide network (IPv6 /48, IPv4 /24), `max` in all. A new
 *    claim over a cap pushes out the oldest claim of the same address or
 *    network; at the global cap the oldest of the network holding the most,
 *    so a flood only ever pushes out its own claims first.
 *
 * Pure: no timers, no I/O, the clock is injected.
 */
export const GUEST_CLAIMS_MAX = 4000
export const GUEST_CLAIMS_PER_ADDRESS = 64
export const GUEST_CLAIMS_PER_NET = 128
export const GUEST_CLAIM_KEEP_MS = 30 * 24 * 60 * 60 * 1000

export function createGuestClaims({
  max = GUEST_CLAIMS_MAX,
  perAddress = GUEST_CLAIMS_PER_ADDRESS,
  perNet = GUEST_CLAIMS_PER_NET,
  keepMs = GUEST_CLAIM_KEEP_MS,
  now = Date.now
} = {}) {
  const claims = new Map() // room key -> { deviceId, proof, at, address, net } (oldest first)
  const byAddress = new Map()
  const byNet = new Map()
  const bump = (map, k, d) => {
    if (k == null) return
    const n = (map.get(k) || 0) + d
    if (n > 0) map.set(k, n)
    else map.delete(k)
  }

  function drop(key) {
    const c = claims.get(key)
    if (!c) return false
    claims.delete(key)
    bump(byAddress, c.address, -1)
    bump(byNet, c.net, -1)
    return true
  }
  const oldestWhere = (pred) => {
    for (const [k, c] of claims) if (pred(c)) return k
    return null
  }

  return {
    /** The live claim of a room key, or null. */
    get(key) {
      const c = claims.get(key)
      if (!c) return null
      if (now() - c.at > keepMs) { drop(key); return null }
      return c
    },
    /**
     * Record the claim of `key` (it replaces the key's previous one).
     * `address` / `net`: the claimer's address bucket and wide network (null
     * for the relay host itself: no share).
     */
    set(key, { deviceId, proof, address = null, net = null }) {
      drop(key)
      if (address != null && (byAddress.get(address) || 0) >= perAddress) drop(oldestWhere((c) => c.address === address))
      if (net != null && (byNet.get(net) || 0) >= perNet) drop(oldestWhere((c) => c.net === net))
      if (claims.size >= max) {
        let most = null
        for (const [k, n] of byNet) if (!most || n > most.n) most = { k, n }
        drop(oldestWhere((c) => most && c.net === most.k) ?? claims.keys().next().value)
      }
      const claim = { deviceId, proof, at: now(), address, net }
      claims.set(key, claim)
      bump(byAddress, address, 1)
      bump(byNet, net, 1)
      return claim
    },
    delete: drop,
    /** Drop the expired claims and those whose room key the relay no longer holds. */
    sweep(isHeld = () => true) {
      const t = now()
      for (const [k, c] of [...claims]) if (t - c.at > keepMs || !isHeld(k)) drop(k)
    },
    get size() { return claims.size }
  }
}
