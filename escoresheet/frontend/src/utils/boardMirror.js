/**
 * The score of the match on a scoreboard whose own Wi-Fi this tablet is on,
 * next to the normal relay connection (relayPublisher scorerRelay): the board
 * keeps the score when the hall has no internet, and nobody types an address.
 *
 * Android app only. The board is looked for at the Wi-Fi's gateway, which is
 * the board itself on a board's hotspot. A device that answers there is not
 * asked about, so it gets only what the public livescore shows: no PIN, no
 * people, no line-up. Nothing here is awaited by the scoring.
 */
import { createScorerRelay } from './relayPublisher'
import { isAllowedBackendUrl, isNativeApp } from './backendConfig'

export const BOARD_LOOKUP_MS = 10000
const BOARD_RELAY_PORT = 8080

// Same list as electron/displayCodeCore.cjs LIVE_STATE_PRIVATE_COLUMNS (tested)
export const BOARD_OMIT = Object.freeze([
  'lineup_a', 'lineup_b', 'sanctions_a', 'sanctions_b', 'subs_a', 'subs_b',
  'last_event_data', 'scorer_attention_trigger'
])

let plugin = null

/** The Wi-Fi's gateway address (WifiGatewayPlugin.java), or null. */
async function wifiGateway() {
  if (!plugin) {
    const { registerPlugin } = await import('@capacitor/core')
    plugin = registerPlugin('WifiGateway')
  }
  return (await plugin.get())?.address || null
}

const isAndroidApp = () => isNativeApp() && window.Capacitor?.getPlatform?.() === 'android'

/** The relay of a board at `address`, or null when the app may not talk to it. */
export function boardRelayUrl(address) {
  if (!address || !isAllowedBackendUrl(`http://${address}:${BOARD_RELAY_PORT}`)) return null
  return `ws://${address}:${BOARD_RELAY_PORT}`
}

const hostOf = (url) => {
  try { return new URL(url).hostname } catch { return null }
}

export function createBoardMirror({
  isEnabled = isAndroidApp,
  findGateway = wifiGateway,
  relay = createScorerRelay({ publish: null }),
  setTimer = (fn, ms) => setTimeout(fn, ms)
} = {}) {
  let latest = null // { key, status, liveState }
  let detach = null
  let url = null
  let mainUrl = null
  let looking = false
  let synced = null // the key and status this socket last sent

  function flush() {
    if (!latest || !relay.isOpen()) return
    const { key, status, liveState } = latest
    const signature = `${key}|${status}`
    if (synced !== signature) {
      // The relay takes a live state only for a match this socket synced
      relay.send({ type: 'sync-match-data', matchId: key, match: { seed_key: key, status } })
      synced = signature
    }
    relay.send({ type: 'live-state-update', matchId: key, liveState })
  }

  async function look() {
    let next = null
    try { next = boardRelayUrl(await findGateway()) } catch { /* no Wi-Fi, or an older app shell */ }
    // The scorer publishes to that board already (Change server)
    if (next && hostOf(next) === hostOf(mainUrl)) next = null
    if (next !== url) {
      detach?.()
      detach = null
      url = next
      synced = null
      if (url) detach = relay.attach(url, { onOpen: () => { synced = null; flush() } })
    }
    setTimer(look, BOARD_LOOKUP_MS)
  }

  return {
    isEnabled,
    /**
     * A new live state of the match being scored.
     * @param {{ key: string|null, status?: string, liveState: object, relayUrl?: string|null }} state
     */
    publish({ key, status = 'live', liveState, relayUrl = null }) {
      if (!key || !isEnabled()) return
      const before = latest
      // A side-out's 'point' and 'rotation' pushes race: never an older one last
      if (before?.key === key && before.liveState._session === liveState._session && liveState._seq < before.liveState._seq) return
      const shown = { ...liveState }
      for (const k of BOARD_OMIT) delete shown[k]
      latest = { key, status, liveState: shown }
      mainUrl = relayUrl
      // A board follows by itself only while exactly one match is live on it
      if (before && before.key !== key) relay.send({ type: 'delete-match', matchId: before.key })
      flush()
      if (!looking) {
        looking = true
        look()
      }
    }
  }
}

export const boardMirror = createBoardMirror()
