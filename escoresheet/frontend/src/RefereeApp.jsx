import { useState, useEffect, useRef, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { validatePin, listAvailableMatches, validatePinSupabase, listAvailableMatchesSupabase, getMatchData, setRelayDevice, getRelayServerStatus, isOtherGame, matchTeamNames } from './utils/serverDataSync'
import { refereeJoinableMatches } from './utils/relayMatchList'
import Referee from './components/Referee'
import { useUprightLock } from './components/referee/upright.js'
import Modal from './components/Modal'
import UpdateBanner from './components/UpdateBanner'
import DashboardHeader from './components/DashboardHeader'
import ContextualHelpPanel from './components/help/ContextualHelpPanel'
import ServerConnectionScreen from './components/ServerConnectionScreen'
import { isServedFromLocalServer } from './utils/backendConfig'
import { loadMatchList } from './utils/matchListSource'
import { applyServerParam, serverParamNeedsConfirm } from './utils/backendConfig'
import { Whistle } from './ui/AppSpinner.jsx'
import { db } from './db/db'
import { Check, ChevronRight, Loader2, RefreshCw } from 'lucide-react'
import { Button } from './ui/Button.jsx'
import { IconButton } from './ui/IconButton.jsx'
import TestMatchesSwitch from './components/TestMatchesSwitch.jsx'
import { Field, FormError } from './ui/Field.jsx'
import { EmptyInset } from './ui/EmptyState.jsx'
import { RowList } from './ui/Row.jsx'
import { ListLoading, SkeletonRows } from './ui/Skeleton.jsx'
import { EntryPage, EntryCard, PinInput, ListLabel, GameRow } from './components/dashboards/EntryKit.jsx'
import { waitLabel } from './utils/waitLabel'

// A failed check that never reached a server (offline, timeout, no backend),
// as opposed to a server answering that the PIN is wrong.
const UNREACHABLE_RE = /failed to fetch|networkerror|load failed|timed out|not available|network request failed/i
const isUnreachable = (r) => !!r && (r.unreachable === true || UNREACHABLE_RE.test(String(r.error || '')))
// A thrown check (the relay's validatePin throws on any refusal): 429 is a
// refusal without comparing, too many wrong PINs from this address
const failedCheck = (err) => ({ success: false, error: err?.message, unreachable: err?.name === 'TypeError', rateLimited: err?.status === 429, ambiguous: err?.status === 409, code: err?.code, retryAfter: err?.retryAfter })

// Stored credentials no server could check yet are checked again this often;
// after such an outage a refusal is believed only after the grace (a backend
// or venue relay that has just restarted knows a match that is only on the
// relay once its scorer publishes it again). As the bench's (BenchApp).
const REFEREE_RESTORE_RETRY_MS = 5000
const REFEREE_RESTORE_GRACE_MS = 2 * 60 * 1000

// The referee's match and PIN for a reload of this tab: in sessionStorage, so
// a closed browser asks for the PIN again (a tablet left on the table opens
// nothing). Older versions kept them in localStorage: moved over once.
const SESSION_KEYS = ['refereeMatchId', 'refereePin']
function readRefereeSession() {
  for (const k of SESSION_KEYS) {
    const legacy = localStorage.getItem(k)
    if (legacy !== null) {
      if (sessionStorage.getItem(k) === null) sessionStorage.setItem(k, legacy)
      localStorage.removeItem(k)
    }
  }
  return { matchId: sessionStorage.getItem('refereeMatchId'), pin: sessionStorage.getItem('refereePin') }
}
function saveRefereeSession(matchId, pin) {
  sessionStorage.setItem('refereeMatchId', String(matchId))
  sessionStorage.setItem('refereePin', pin)
}
function clearRefereeSession() {
  for (const k of SESSION_KEYS) {
    sessionStorage.removeItem(k)
    localStorage.removeItem(k)
  }
}

/**
 * Re-check a stored referee PIN (after a reload) the way handlePinSubmit checks
 * a typed one: the backend's database check first, then the LAN relay. The
 * match must still be the stored one; the backend checks the PIN against that
 * match only, so other tablets' typos behind the same venue address do not
 * count against it. Ids stay strings: they are seed keys ('match_…'), and
 * Number() of one is NaN.
 * A re-check that compared nothing is no answer: when a server refused to
 * compare (too many wrong PINs from this address: err.rateLimited) or none
 * was reachable, it throws, and the caller keeps the stored PIN for the next
 * load. It used to drop it like a wrong PIN.
 * @returns {Promise<object|null>} the match, or null (the PIN no longer opens it)
 */
export async function revalidateRefereeSession(storedMatchId, storedPin, { checkCloud = validatePinSupabase, checkLan = validatePin } = {}) {
  const same = (r) => r?.success && r.match && String(r.match.id) === String(storedMatchId)
  let cloud
  try { cloud = await checkCloud(storedPin, 'referee', { matchExternalId: String(storedMatchId) }) } catch (err) { cloud = failedCheck(err) }
  if (same(cloud)) return cloud.match
  let lan
  try { lan = await checkLan(storedPin, 'referee', { matchId: String(storedMatchId) }) } catch (err) { lan = failedCheck(err) }
  if (same(lan)) return lan.match
  if (cloud?.rateLimited || lan?.rateLimited) throw Object.assign(new Error('Too many failed attempts'), { rateLimited: true })
  if (isUnreachable(cloud) && isUnreachable(lan)) throw new Error('Server unreachable')
  return null
}

/**
 * Check a typed referee PIN: the backend's database check, then the LAN relay
 * (relay-only matches are known there only). A thrown relay error is a failed
 * check, not the message to show: the relay's "No match found ... make sure
 * the main scoresheet is running" sent referees to check the scoresheet when
 * they had only mistyped the PIN. A refusal without comparing (too many wrong
 * PINs from this address) is 'rate-limited', not a wrong PIN.
 * `matchExternalId`: the match the page knows (a link, the game picked in the
 * list): the backend checks the PIN against it only, in its own brute-force
 * scope. Without it, the wrong PINs of a whole hall (one venue address) for
 * other matches made a new referee with the right PIN wait up to 10 minutes.
 * The relay is asked for that match too (else for `gameNumber`), and an
 * answer for another match is refused: a relay that compared the PIN with
 * every match it holds opened another hall's match whose referee PIN was the
 * same. Without a match, an answer (cloud or relay) for another game number
 * than `gameNumber` is refused too (isOtherGame). A relay that finds the PIN
 * in more than one match and was not told which one asks for the game
 * ('ambiguous').
 * @returns {Promise<{ match: object|null, source?: 'supabase'|'websocket', reason?: 'invalid'|'unreachable'|'rate-limited'|'ambiguous' }>}
 */
export async function validateRefereePin(pin, { checkCloud = validatePinSupabase, checkLan = validatePin, matchExternalId = null, gameNumber = null } = {}) {
  const ok = (r) => r?.success && r.match
  const otherGame = (r) => !matchExternalId && isOtherGame(r.match, gameNumber)
  let cloud
  // Only a game number picked: the cloud check names the one cloud match the
  // picker listed under it, if any (serverDataSync listedMatchKey, SEC-06)
  const cloudMatch = matchExternalId ? { matchExternalId: String(matchExternalId) } : (gameNumber != null && gameNumber !== '' ? { gameNumber: String(gameNumber) } : null)
  try { cloud = await (cloudMatch ? checkCloud(pin, 'referee', cloudMatch) : checkCloud(pin, 'referee')) } catch (err) { cloud = failedCheck(err) }
  if (ok(cloud) && otherGame(cloud)) cloud = { success: false }
  if (ok(cloud)) return { match: cloud.match, source: 'supabase' }
  let lan
  try {
    lan = await checkLan(pin, 'referee', matchExternalId ? { matchId: String(matchExternalId) } : (gameNumber != null && gameNumber !== '' ? { gameNumber: String(gameNumber) } : {}))
  } catch (err) { lan = failedCheck(err) }
  if (ok(lan) && ((matchExternalId && String(lan.match.id) !== String(matchExternalId)) || otherGame(lan))) lan = { success: false }
  if (ok(lan)) return { match: lan.match, source: 'websocket' }
  if (cloud?.rateLimited || lan?.rateLimited) {
    const wait = Math.max(cloud?.retryAfter || 0, lan?.retryAfter || 0)
    return { match: null, reason: 'rate-limited', ...(wait > 0 ? { retryAfter: wait } : {}) }
  }
  // the PIN is right: the scorer has not let this tablet in yet, or the match is over (A2-F5)
  if (cloud?.code === 'not-enabled' || lan?.code === 'not-enabled') return { match: null, reason: 'not-enabled' }
  if (cloud?.code === 'match-ended' || lan?.code === 'match-ended') return { match: null, reason: 'match-ended' }
  if (lan?.ambiguous && lan?.code !== 'match-required') return { match: null, reason: 'ambiguous' }
  return { match: null, reason: isUnreachable(cloud) && isUnreachable(lan) ? 'unreachable' : 'invalid' }
}

export default function RefereeApp() {
  const { t, i18n } = useTranslation()
  // Label this tablet on the relay (scorer's tablet status) before the
  // dashboard subscribes
  useState(() => setRelayDevice('referee'))
  // Upright only on phones and tablets: the screen is locked to portrait
  // where the platform allows it, from the game and PIN page on
  useUprightLock()
  const [serverReady, setServerReady] = useState(isServedFromLocalServer())
  // A link naming another server than this page's: until the connection
  // screen's question is answered, the stored credentials wait (then they are
  // checked against the server chosen there, like the bench's session)
  const [linkServerPending, setLinkServerPending] = useState(() =>
    serverParamNeedsConfirm(new URLSearchParams(window.location.search).get('server')))
  const [autoConnectMatch, setAutoConnectMatch] = useState(null) // match seed_key from URL params
  const [linkedMatch, setLinkedMatch] = useState(null) // { id: seed key, gameNumber } preselected by a link
  const [pinInput, setPinInput] = useState('')
  // The "?" of the game and PIN page (the match has its own: Referee)
  const [helpOpen, setHelpOpen] = useState(false)
  const [matchId, setMatchId] = useState(null)
  const [error, setError] = useState('')
  const [match, setMatch] = useState(null)
  const [isLoading, setIsLoading] = useState(false)
  const [availableMatches, setAvailableMatches] = useState([])
  const [selectedGameNumber, setSelectedGameNumber] = useState('')
  // The games are read on mount: until the first answer the card shows the
  // spinner, not the PIN form whose game list popped in a moment later
  // (owner 2026-11-11: "loads something, stops, loads it again")
  const [loadingMatches, setLoadingMatches] = useState(true)
  const [showTest, setShowTest] = useState(false) // "Switch to test matches"
  const [matchesLoadedOnce, setMatchesLoadedOnce] = useState(false)
  const [showGameModal, setShowGameModal] = useState(false)
  // A match the PIN found while no game was picked (no list, no link): shown
  // for the referee to confirm before it opens
  const [foundMatch, setFoundMatch] = useState(null)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [serverConnected, setServerConnected] = useState(false)
  const [isMasterMode, setIsMasterMode] = useState(false)
  const [wakeLockActive, setWakeLockActive] = useState(false)
  const wakeLockRef = useRef(null)
  // the right PIN before the scorer let this tablet in: the form is sent again by itself (A2-F5)
  const formRef = useRef(null)
  const enabledRetryRef = useRef(null)
  const stopEnabledRetry = () => { clearTimeout(enabledRetryRef.current); enabledRetryRef.current = null }
  const scheduleEnabledRetry = () => {
    stopEnabledRetry()
    enabledRetryRef.current = setTimeout(() => formRef.current?.requestSubmit?.(), 5000)
  }
  useEffect(() => () => clearTimeout(enabledRetryRef.current), [])
  const stopRestoreRef = useRef(null) // ends the stored credentials' re-checks

  const [connectionStatuses, setConnectionStatuses] = useState({
    api: 'unknown',
    server: 'unknown',
    websocket: 'unknown',
    scoreboard: 'unknown',
    match: 'unknown',
    db: 'unknown'
  })

  // Check URL params for auto-connect on mount
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const matchParam = params.get('match')
    const serverParam = params.get('server')

    // A link naming another server than this page's: the connection screen
    // asks first, naming it (also on a page a venue relay serves)
    const askServer = serverParam ? applyServerParam(serverParam) === 'ask' : false
    if (askServer) setServerReady(false)

    if (matchParam) {
      setAutoConnectMatch(matchParam)
      // Skip server connection screen if we have URL params
      if (!askServer) setServerReady(true)
    }
  }, [])

  // A match link (QR code) only preselects the match: the referee still enters
  // the PIN, like the bench (the link alone is no access). The PIN check
  // returns the match's id (its seed key); the relay copy's match.id is the
  // scorer's Dexie id, which is no match key.
  useEffect(() => {
    if (!autoConnectMatch || !serverReady) return

    const doAutoConnect = async () => {
      let gameNumber = null
      try {
        const result = await getMatchData(autoConnectMatch)
        if (result?.success && result.match) {
          gameNumber = result.match.gameNumber ?? result.match.gameN ?? result.match.game_n ?? null
        }
      } catch { /* the PIN step still works without the details */ }
      setLinkedMatch({ id: String(autoConnectMatch), gameNumber })
      if (gameNumber != null) setSelectedGameNumber(String(gameNumber))
      setAutoConnectMatch(null)
    }
    doAutoConnect()
  }, [autoConnectMatch, serverReady])

  // The linked match in the game list (by its seed key) gives its game number
  useEffect(() => {
    if (!linkedMatch || selectedGameNumber) return
    const listed = availableMatches.find(m => String(m.id) === linkedMatch.id)
    if (listed?.gameNumber != null) setSelectedGameNumber(String(listed.gameNumber))
  }, [linkedMatch, availableMatches, selectedGameNumber])

  // Handle server connection established
  const handleServerConnected = useCallback(() => {
    setLinkServerPending(false)
    setServerReady(true)
  }, [])


  // Check connection statuses
  const checkConnectionStatuses = async () => {
    const statuses = {
      api: 'unknown',
      server: 'unknown',
      websocket: 'unknown',
      scoreboard: 'unknown',
      match: 'unknown',
      db: 'unknown'
    }
    const debugInfo = {}
    
    // Check API/Server connection
    try {
      const result = await listAvailableMatches()
      if (result.success) {
        statuses.api = 'connected'
        statuses.server = 'connected'
        setServerConnected(true)
        debugInfo.api = { status: 'connected', message: 'API endpoint responding' }
        debugInfo.server = { status: 'connected', message: 'Server is reachable' }
      } else {
        statuses.api = 'disconnected'
        statuses.server = 'disconnected'
        setServerConnected(false)
        debugInfo.api = { status: 'disconnected', message: `API request failed: ${result.error || 'Unknown error'}` }
        debugInfo.server = { status: 'disconnected', message: `Server request failed: ${result.error || 'Unknown error'}` }
      }
    } catch (err) {
      statuses.api = 'disconnected'
      statuses.server = 'disconnected'
      setServerConnected(false)
      debugInfo.api = { status: 'disconnected', message: `Network error: ${err.message || 'Failed to connect to API'}` }
      debugInfo.server = { status: 'disconnected', message: `Network error: ${err.message || 'Failed to connect to server'}` }
    }
    
    // Relay reachable? An HTTP status check on the configured backend: the old
    // check opened (and dropped) a WebSocket on every load just to see it open.
    const relayStatus = await getRelayServerStatus()
    statuses.websocket = relayStatus.running ? 'connected' : 'disconnected'
    debugInfo.websocket = relayStatus.running
      ? { status: 'connected', message: 'WebSocket server is reachable' }
      : { status: 'disconnected', message: 'WebSocket server is not reachable' }

    statuses.scoreboard = statuses.server
    debugInfo.scoreboard = debugInfo.server
    
    if (matchId && match) {
      statuses.match = match.status === 'live' ? 'live' : match.status === 'scheduled' ? 'scheduled' : 'final'
      debugInfo.match = { status: statuses.match, message: `Match status: ${statuses.match}` }
    } else if (isMasterMode) {
      statuses.match = 'test_mode'
      debugInfo.match = { status: 'test_mode', message: 'Running in test mode with master PIN' }
    } else {
      statuses.match = 'no_match'
      debugInfo.match = { status: 'no_match', message: 'No match connected.' }
    }
    
    try {
      await db.matches.count()
      statuses.db = 'connected'
      debugInfo.db = { status: 'connected', message: 'IndexedDB is accessible' }
    } catch (err) {
      statuses.db = 'disconnected'
      debugInfo.db = { status: 'disconnected', message: `IndexedDB error: ${err.message}` }
    }
    
    setConnectionStatuses(statuses)
  }

  // Load available matches function - called on mount and manually via button.
  // Cloud first, relay as fallback; on a page served by a local relay (venue
  // tablet, desktop app) the relay first, so a cloud that hangs without an
  // internet uplink never holds up the list (see loadMatchList).
  const loadMatches = useCallback(async () => {
    setLoadingMatches(true)
    try {
      const { result, source } = await loadMatchList({
        listCloud: listAvailableMatchesSupabase,
        useCloud: !showTest, // rehearsal matches live in the relay only
        // The relay lists every published match (display devices pick theirs
        // there): offer only those with the referee connection on.
        listRelay: async () => {
          const r = await listAvailableMatches({ test: showTest })
          return r?.success ? { ...r, matches: refereeJoinableMatches(r.matches, Date.now(), { test: showTest }) } : r
        },
        relayFirst: isServedFromLocalServer()
      })

      if (result.success && result.matches) {
        console.log(`[RefereeApp] Available games (${source}):`, result.matches.length, '| Games:', result.matches.map(m => ({
          gameNumber: m.gameNumber,
          refereeEnabled: m.refereeConnectionEnabled
        })))
        setAvailableMatches(result.matches)
        setServerConnected(true)
      } else {
        setServerConnected(false)
      }
    } catch (err) {
      console.error('[RefereeApp] Failed to load matches:', err)
      setServerConnected(false)
    } finally {
      setLoadingMatches(false)
      setMatchesLoadedOnce(true)
    }
  }, [showTest])

  // Load matches on mount only (no auto-polling - use manual refresh button)
  useEffect(() => {
    loadMatches()
    checkConnectionStatuses()
  }, [loadMatches])
  
  // Fullscreen functionality
  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen()
        setIsFullscreen(true)
      } else {
        await document.exitFullscreen()
        setIsFullscreen(false)
      }
    } catch (error) {
      console.error('Error toggling fullscreen:', error)
    }
  }
  
  // Listen for fullscreen changes
  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement)
    }
    document.addEventListener('fullscreenchange', handleFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange)
  }, [])

  // Wake lock - request on mount
  useEffect(() => {
    const enableWakeLock = async () => {
      try {
        if ('wakeLock' in navigator) {
          if (wakeLockRef.current) {
            try { await wakeLockRef.current.release() } catch (e) {}
          }
          wakeLockRef.current = await navigator.wakeLock.request('screen')
          console.log('[WakeLock] Screen wake lock acquired (RefereeApp)')
          setWakeLockActive(true)
          wakeLockRef.current.addEventListener('release', () => {
            console.log('[WakeLock] Screen wake lock released (RefereeApp)')
            if (!wakeLockRef.current) {
              setWakeLockActive(false)
            }
          })
        }
      } catch (err) {
        console.log('[WakeLock] Wake lock failed:', err.message)
      }
    }

    enableWakeLock()

    // Re-enable on visibility change
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        enableWakeLock()
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      if (wakeLockRef.current) {
        wakeLockRef.current.release().catch(() => {})
        wakeLockRef.current = null
      }
    }
  }, [])

  // Toggle wake lock manually
  const toggleWakeLock = useCallback(async () => {
    if (wakeLockActive) {
      if (wakeLockRef.current) {
        try {
          await wakeLockRef.current.release()
          wakeLockRef.current = null
        } catch (e) {}
      }
      setWakeLockActive(false)
      console.log('[WakeLock] Manually disabled')
    } else {
      try {
        if ('wakeLock' in navigator) {
          wakeLockRef.current = await navigator.wakeLock.request('screen')
          setWakeLockActive(true)
          console.log('[WakeLock] Manually enabled')
        }
      } catch (err) {
        console.log('[WakeLock] Failed to enable:', err.message)
        setWakeLockActive(true)
      }
    }
  }, [wakeLockActive])

  // Auto-connect on mount if we have stored credentials. When no server
  // compared the stored PIN (down, offline, timed out) they stay and are
  // checked again every REFEREE_RESTORE_RETRY_MS until one answers; after
  // such an outage a refusal waits REFEREE_RESTORE_GRACE_MS for the scorer to
  // publish the match again. A referee reloading during an outage kept its
  // credentials but stayed on the PIN step once the server was back, and one
  // checking in the gap before the scorer was back lost them (2026-10-27).
  // While a link's server question is open nothing is restored: a restore
  // against the page's default dropped the question, the link's server and
  // its match without a word.
  useEffect(() => {
    if (linkServerPending) return
    // the demo PIN 123456 and its fake match are gone (A5-F5): a flag a
    // version before kept is dropped
    localStorage.removeItem('refereeMasterMode')
    let cancelled = false
    let retry = null
    let sawNoAnswer = false
    let firstRefusalAt = null
    const check = async () => {
      // (again at each retry: an exit meanwhile ends them)
      const { matchId: storedMatchId, pin: storedPin } = readRefereeSession()
      if (!storedMatchId || !storedPin) return
      let again = false
      try {
        const restored = await revalidateRefereeSession(storedMatchId, storedPin)
        if (cancelled) return
        if (restored) {
          // Numeric LAN ids stay numbers, seed keys stay strings
          setMatchId(/^\d+$/.test(String(restored.id)) ? Number(restored.id) : restored.id)
          setMatch(restored)
          setPinInput(storedPin)
          setError('')
          // The backend chosen before the reload is still configured
          setServerReady(true)
        } else if (sawNoAnswer && Date.now() - (firstRefusalAt ??= Date.now()) < REFEREE_RESTORE_GRACE_MS) {
          // Refused right after an outage: the relay may not know the match
          // again yet (its scorer reconnects after it), check again shortly
          setError(t('refereeDashboard.errors.waitingForScoresheet', 'The server is back. The referee dashboard rejoins its match as soon as the scoresheet has reconnected.'))
          again = true
        } else {
          clearRefereeSession()
          if (sawNoAnswer) setError('')
        }
      } catch (err) {
        if (cancelled) return
        // Nothing was compared: keep the credentials. Too many wrong PINs from
        // this network: for the next load; unreachable now: again shortly
        if (err?.rateLimited) {
          setError(t('refereeDashboard.errors.tooManyAttempts', 'Too many wrong PINs from this network. Wait a few minutes, then try again.'))
        } else {
          setError(t('refereeDashboard.errors.reconnecting', 'No connection to the server. The referee dashboard reconnects to its match as soon as it is back.'))
          sawNoAnswer = true
          firstRefusalAt = null
          again = true
        }
      }
      if (again && !cancelled) retry = setTimeout(check, REFEREE_RESTORE_RETRY_MS)
    }
    const stop = () => {
      cancelled = true
      if (retry) clearTimeout(retry)
    }
    stopRestoreRef.current = stop
    check()
    return stop
  }, [linkServerPending])

  const handleSelectGame = (game) => {
    setFoundMatch(null)
    setSelectedGameNumber(String(game.gameNumber))
    // A game picked in the list replaces the link's (a wrong court's QR
    // code): the PIN is then checked against the picked game. With the link
    // kept, its right PIN went out naming the linked match and was refused.
    if (linkedMatch && String(game.id) !== linkedMatch.id) setLinkedMatch(null)
    setShowGameModal(false)
  }

  // Monitor match connection status
  useEffect(() => {
    if (match && match.refereeConnectionEnabled === false) {
      setMatchId(null)
      setMatch(null)
      setPinInput('')
      setIsMasterMode(false)
      clearRefereeSession()
      localStorage.removeItem('refereeMasterMode')
      setError(t('refereeDashboard.errors.connectionDisabled'))
    }
  }, [match, t])

  const openMatch = (found, pin) => {
    setFoundMatch(null)
    setLinkedMatch(null)
    setMatchId(found.id)
    setMatch(found)
    saveRefereeSession(found.id, pin)
  }

  const handlePinSubmit = async (e) => {
    e.preventDefault()
    setFoundMatch(null)
    // A typed PIN ends the stored credentials' re-checks
    stopRestoreRef.current?.()
    setError('')
    setIsLoading(true)

    if (!pinInput || pinInput.length !== 6) {
      setError(t('refereeDashboard.errors.enterPin'))
      setIsLoading(false)
      return
    }

    try {
      // Backend database check first, then the LAN relay; against the match
      // the page knows (its link, the game picked in the list), if any. A
      // game number two listed matches share (or a numeric LAN id) names no
      // match: the backend checks the PIN against every match, the relay
      // against those of that game number, and an answer for another game
      // number is refused.
      const number = selectedGameNumber.trim()
      const listed = availableMatches.filter(m => String(m.gameNumber) === number)
      const picked = linkedMatch?.id ?? (listed.length === 1 ? listed[0].id : null)
      const gameNumber = linkedMatch?.gameNumber ?? (number || null)
      // D1: the server only looks a PIN up within a match: its link, the game
      // picked in the list, or the match number typed here
      if (picked == null && !gameNumber) {
        setError(t('refereeDashboard.errors.enterNumber'))
        setIsLoading(false)
        return
      }
      const result = await validateRefereePin(pinInput.trim(), {
        matchExternalId: typeof picked === 'string' && picked ? picked : null,
        gameNumber
      })

      if (result.match && (picked == null || picked === '') && (gameNumber == null || gameNumber === '')) {
        // No game picked (no list, no link): the referee confirms the game
        // the PIN found before it opens
        setFoundMatch(result.match)
      } else if (result.match) {
        console.log(`[RefereeApp] PIN validated via ${result.source}`)
        openMatch(result.match, pinInput)
      } else if (result.reason === 'rate-limited') {
        // Refused without comparing: the PIN may well be right, and a stored
        // one stays for the next load. The real wait (A5-F4)
        setError(t('refereeDashboard.errors.lockedFor', { time: waitLabel(result.retryAfter || 600) }))
      } else if (result.reason === 'not-enabled') {
        // the right PIN, the scorer has not let this tablet in yet: tried again by itself (A2-F5)
        setError(t('refereeDashboard.errors.notEnabledYet'))
        scheduleEnabledRetry()
      } else if (result.reason === 'match-ended') {
        setError(t('refereeDashboard.errors.matchEnded'))
      } else if (result.reason === 'ambiguous') {
        // The relay holds more than one match with this PIN: the PIN stays typed
        setError(t('refereeDashboard.errors.pickGame', 'More than one match has this PIN. Pick your game in the list, then enter the PIN again.'))
      } else {
        // a wrong PIN says where the right one is: the same words whatever was
        // typed (no hint that tells a game PIN from any other wrong one)
        setError(result.reason === 'unreachable'
          ? t('refereeDashboard.errors.serverUnreachable', 'No connection to the server – check the Wi-Fi and try again.')
          : t('refereeDashboard.errors.wrongPinHint'))
        setPinInput('')
        clearRefereeSession()
      }
    } catch (err) {
      console.error('Error validating PIN:', err)
      setError(t('refereeDashboard.errors.invalidPin'))
      setPinInput('')
    } finally {
      setIsLoading(false)
    }
  }

  const handleExit = useCallback((reason) => {
    setMatchId(null)
    setMatch(null)
    setPinInput('')
    setIsMasterMode(false)
    clearRefereeSession()
    localStorage.removeItem('refereeMasterMode')

    if (reason === 'heartbeat_failure') {
      setError(t('refereeDashboard.errors.connectionLost'))
    } else if (reason === 'access_lost') {
      setError(t('refereeDashboard.errors.accessLost', 'The scorer changed the PIN or switched this connection off. Enter the new PIN.'))
    } else {
      setError('')
    }

    // Refresh the match list when returning to home
    loadMatches()
  }, [t, loadMatches])

  // Monitor match status - clear credentials if match becomes final
  useEffect(() => {
    if (match && match.status === 'final') {
      clearRefereeSession()
      setMatchId(null)
      setMatch(null)
      setPinInput('')
      setError(t('refereeDashboard.errors.matchEnded'))
    }
  }, [match, t])


  // Show server connection screen first (unless auto-connecting via URL params)
  if (!serverReady) {
    return <ServerConnectionScreen onConnected={handleServerConnected} helpScreen="referee" />
  }

  // Render Referee component if connected (either to match or in master mode)
  if (matchId) {
    return <Referee matchId={matchId} onExit={handleExit} isMasterMode={isMasterMode} />
  }

  return (
    <div style={{
      height: 'var(--ov-vh100, 100vh)',
      width: '100vw',
      maxWidth: '100vw',
      margin: '0 auto',
      overflow: 'hidden',
      background: 'var(--bg)',
      color: 'var(--text)',
      display: 'flex',
      flexDirection: 'column',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      boxSizing: 'border-box'
    }}>
      <UpdateBanner />

      {/* Header */}
      <DashboardHeader
        title={t('refereeDashboard.title')}
        connectionStatuses={connectionStatuses}
        onLoadGames={() => { loadMatches(); checkConnectionStatuses() }}
        loadingMatches={loadingMatches}
        matchCount={availableMatches.length}
        showFullscreen={true}
        isFullscreen={isFullscreen}
        onToggleFullscreen={toggleFullscreen}
        showWakeLock={true}
        wakeLockActive={wakeLockActive}
        onToggleWakeLock={toggleWakeLock}
        onHelp={() => setHelpOpen(prev => !prev)}
        helpOpen={helpOpen}
      />
      <ContextualHelpPanel open={helpOpen} onClose={() => setHelpOpen(false)} screen="referee" />

      {/* Main content */}
      <EntryPage className="overflow-y-auto">
        <EntryCard
          art={<Whistle size={96} strokeWidth={1.5} className="text-stone-900" />}
          title={t('refereeDashboard.dashboardTitle')}
        >
          <TestMatchesSwitch showTest={showTest} onChange={setShowTest} />
          {/* Show "no active game" when server is connected but no games available */}
          {!matchesLoadedOnce && !linkedMatch ? (
            <ListLoading first className="py-8" label={t('refereeDashboard.loadingGames')} />
          ) : (
          <form ref={formRef} onSubmit={handlePinSubmit} className="flex flex-col gap-4 text-left">
            {availableMatches.length > 0 && (
              <div className="flex flex-col gap-3">
                <ListLabel
                  action={
                    <IconButton
                      variant="outline"
                      className="h-11 w-11"
                      icon={loadingMatches ? <Loader2 size={16} className="animate-spin" aria-hidden /> : RefreshCw}
                      label={t('refereeDashboard.loadGames', 'Load games')}
                      onClick={() => { loadMatches(); checkConnectionStatuses() }}
                      disabled={loadingMatches}
                    />
                  }
                >
                  {t('refereeDashboard.selectGame')} ({t('refereeDashboard.gamesAvailable', { count: availableMatches.length })})
                </ListLabel>

                <Button
                  variant="secondary"
                  size="xl"
                  block
                  iconRight={ChevronRight}
                  onClick={() => setShowGameModal(true)}
                  disabled={isLoading}
                >
                  {t('refereeDashboard.selectGame')}
                </Button>

                {selectedGameNumber && (() => {
                  const selected = availableMatches.find(m => String(m.gameNumber) === String(selectedGameNumber))
                  if (!selected) return null

                  return (
                    <RowList framed soft className="rounded-lg">
                      <GameRow
                        match={selected}
                        lang={i18n.language}
                        home={selected.homeTeam}
                        away={selected.awayTeam}
                        gameLabel={t('refereeDashboard.gameNumber', { number: selected.gameNumber })}
                        noDate={selected.dateTime || t('refereeDashboard.tbd')}
                      />
                    </RowList>
                  )
                })()}
              </div>
            )}

            {/* D1/D2: the match by its NUMBER (a guest match is in no list), then
                its PIN; a link or a game picked in the list fills the number */}
            {!linkedMatch && (
              <Field label={t('refereeDashboard.step1Number')} hint={t('refereeDashboard.step1NumberHint')} className="text-left">
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  value={selectedGameNumber}
                  onChange={(e) => { stopEnabledRetry(); setFoundMatch(null); setError(''); setSelectedGameNumber(e.target.value.replace(/[^0-9A-Za-z._-]/g, '').slice(0, 20)) }}
                  placeholder="990777"
                  aria-label={t('refereeDashboard.step1Number')}
                  data-testid="referee-match-number"
                  disabled={isLoading}
                  className="w-full h-14 px-3 rounded-xl border border-stone-300 bg-white text-center font-mono text-2xl font-bold tabular-nums text-stone-900 placeholder:text-stone-300 focus:outline-none focus:ring-2 focus:ring-red-700/20 focus:border-red-700/40"
                />
              </Field>
            )}
            {serverConnected && availableMatches.length === 0 && !loadingMatches && !linkedMatch && (
              <p className="m-0 text-sm text-stone-500" data-testid="referee-no-list">{t('refereeDashboard.noActiveGameHint')}</p>
            )}

            {/* Then the PIN */}
            {(
              <Field label={linkedMatch ? t('refereeDashboard.connectionPin') : t('refereeDashboard.step2Pin')} className="text-left">
                <PinInput
                  value={pinInput}
                  data-testid="referee-pin"
                  onChange={(e) => { stopEnabledRetry(); setFoundMatch(null); setPinInput(e.target.value.replace(/\D/g, '')) }}
                  placeholder="000000"
                  aria-label={t('refereeDashboard.connectionPin')}
                  maxLength={6}
                  disabled={isLoading}
                  invalid={!!error}
                />
              </Field>
            )}

            <FormError size="md" className="text-center">{error}</FormError>

            {foundMatch && (() => {
              // The game the PIN found with no game picked: opened once the
              // referee says it is theirs
              const names = matchTeamNames(foundMatch)
              const number = foundMatch.gameNumber ?? foundMatch.gameN ?? foundMatch.game_n
              return (
                <div className="flex flex-col gap-3" data-testid="referee-found-game">
                  <ListLabel>{t('refereeDashboard.confirmGame', 'Is this your game?')}</ListLabel>
                  <RowList framed soft className="rounded-lg">
                    <GameRow
                      match={foundMatch}
                      lang={i18n.language}
                      home={names.home}
                      away={names.away}
                      gameLabel={number != null && number !== '' ? t('refereeDashboard.gameNumber', { number }) : undefined}
                      noDate={t('refereeDashboard.tbd')}
                    />
                  </RowList>
                  <Button type="button" size="xl" block onClick={() => openMatch(foundMatch, pinInput)}>
                    {t('refereeDashboard.openGame', 'Open this game')}
                  </Button>
                  <Button type="button" variant="ghost" size="xl" block onClick={() => { setFoundMatch(null); setPinInput('') }}>
                    {t('refereeDashboard.notMyGame', 'Not my game')}
                  </Button>
                </div>
              )
            })()}

            {!foundMatch && (
              <Button type="submit" size="xl" block disabled={isLoading} loading={isLoading} data-testid="referee-enter">
                {isLoading ? t('refereeDashboard.connecting') : t('refereeDashboard.enter')}
              </Button>
            )}
          </form>
          )}
        </EntryCard>
      </EntryPage>

      <Modal
        title={t('refereeDashboard.selectGameTitle')}
        open={showGameModal}
        onClose={() => setShowGameModal(false)}
        width={600}
      >
        <div className="ov-kit max-h-[70vh] overflow-y-auto">
          {loadingMatches ? (
            <SkeletonRows rows={3} pill={false} />
          ) : availableMatches.length === 0 ? (
            <EmptyInset className="text-center">{t('refereeDashboard.noAvailableGames')}</EmptyInset>
          ) : (
            <RowList soft>
              {availableMatches.map((m) => (
                <GameRow
                  key={m.id}
                  match={m}
                  lang={i18n.language}
                  home={m.homeTeam}
                  away={m.awayTeam}
                  gameLabel={t('refereeDashboard.gameNumber', { number: m.gameNumber })}
                  noDate={m.dateTime || t('refereeDashboard.tbd')}
                  onOpen={() => handleSelectGame(m)}
                  selectedLabel={selectedGameNumber === String(m.gameNumber) ? t('refereeDashboard.selected', 'Selected') : undefined}
                  status={selectedGameNumber === String(m.gameNumber)
                    ? <Check size={16} className="text-stone-900" aria-hidden />
                    : <ChevronRight size={16} className="text-stone-400" aria-hidden />}
                />
              ))}
            </RowList>
          )}
        </div>
      </Modal>
    </div>
  )
}
