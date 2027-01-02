import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { supabase } from './lib/supabaseClient'
import { apiFrom } from './lib/apiClient'
import UpdateBanner from './components/UpdateBanner'
import DashboardHeader from './components/DashboardHeader'
import ContextualHelpPanel from './components/help/ContextualHelpPanel'
import LegalLinks from './legal/LegalLinks'
import ServerConnectionScreen from './components/ServerConnectionScreen'
import GlobalLiveList from './components/GlobalLiveList'
import { applyServerParam, getApiUrl, getBackendOverride, isServedFromLocalServer, isStaticDeployment, serverParamNeedsConfirm } from './utils/backendConfig'
import { createRelayLivescoreFeed, fetchRelayLivescoreList, relayLivescoreMode, relayLivescoreWsUrl } from './utils/relayLivescore'
import { applyLiveChange, visibleGames } from './utils/livescoreChanges'
import { setDiagnosticsInfo } from './utils/diagnosticsInfo'
import { listedGames, trackWatched, needsFinalRefetch, FINAL_REFETCH_DELAYS_MS, jitterDelay, applyMatchRowChange, shouldAutoConnect, liveSetNumber, countLiveGames, LIVE_FETCH_WINDOW_MS, liveScoreboard, settleLiveChange, mergeRefetchedGames, liveLoadErrorKind } from './utils/livescoreModel'
import ballFallback from './ball_fallback.png'
import { AlertTriangle, Play, Radio, RefreshCw, Server } from 'lucide-react'
import { BRAND } from './brand.js'
import { teamBoxStyle } from './utils/teamColours'
import { cn } from './ui/cn.js'
import { BANNER_BASE, BANNER } from './ui/tones.js'
import { Button, ButtonGroup } from './ui/Button.jsx'
import { Card } from './ui/Card.jsx'
import { FormError } from './ui/Field.jsx'
import { EmptyState } from './ui/EmptyState.jsx'
import { Row, RowList } from './ui/Row.jsx'
import { Chip } from './ui/Chip.jsx'
import { StatusPill } from './ui/StatusPill.jsx'
import { ListLoading } from './ui/Skeleton.jsx'

function shouldAutoConnectNow() {
  if (typeof window === 'undefined') return false
  // A link naming another server than this page's: the connection screen
  // asks first, naming it
  if (serverParamNeedsConfirm(new URLSearchParams(window.location.search).get('server'))) return false
  return shouldAutoConnect({
    servedFromLocalServer: isServedFromLocalServer(),
    staticDeployment: isStaticDeployment(),
    search: window.location.search,
    hasOverride: !!getBackendOverride()
  })
}

// A venue relay (desktop app, venue server) on this machine or the local
// network: the livescore reads it instead of the cloud (utils/relayLivescore).
function relayLivescoreNow() {
  if (typeof window === 'undefined') return false
  return relayLivescoreMode({
    servedFromLocalServer: isServedFromLocalServer(),
    origin: window.location?.origin || null,
    override: getBackendOverride()
  })
}

// Primary ball image (with a bundled copy as fallback)
// The bundled, content-hashed ball (brand/ball.svg): an unhashed /ball.png could
// stay cached (old green ball) after an update
const ballImage = ballFallback

/** A score that gives a short bump when it changes, never on the first look. */
function LiveNumber({ value, className, style }) {
  const first = useRef(value)
  return <span key={value} className={cn(first.current !== value && 'live-bump', className)} style={style}>{value}</span>
}

/** The header's name of the list page: the logo, a thin line, play, the title. */
function LiveTitle({ children }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      {/* on a phone the ball alone: with the name the title was cut short */}
      <picture className="shrink-0">
        <source media="(min-width: 640px)" srcSet={BRAND.lockup} />
        <img src={BRAND.mark} alt="OpenVolley" className="block h-5 w-auto" />
      </picture>
      <span aria-hidden="true" className="h-4 w-px shrink-0 bg-stone-300" />
      <span className="flex min-w-0 items-center gap-1">
        <Play size={12} aria-hidden="true" className="shrink-0 fill-red-600 text-red-600" />
        <span className="truncate">{children}</span>
      </span>
    </span>
  )
}

/** '♀' / '♂' of a match row's gender, else the text as it came. */
const genderSign = (gender) => (/^m/i.test(gender || '') ? '♂' : /^[fw]/i.test(gender || '') ? '♀' : gender || '')

/**
 * Simplified Livescore App
 * - Subscribes to match_live_state table (cloud), or to a venue relay's
 *   public match summaries on the hall Wi-Fi / Bluetooth without internet
 *   (utils/relayLivescore: no PIN, never anything but the public summary)
 * - Shows all live games with scores
 * - Select a game to view fullscreen
 */
export default function LivescoreApp() {
  const { t } = useTranslation()
  // Livescore needs no PIN: skip the connection screen whenever the server is
  // known (LAN server / desktop app, *.openvolley.app, ?match= / ?server=, or a
  // server chosen earlier on this device). See utils/livescoreModel.js.
  const [serverReady, setServerReady] = useState(() => shouldAutoConnectNow())
  const [liveGames, setLiveGames] = useState([]) // All games from match_live_state
  // The "?" of both livescore pages: the panel with the livescore's help
  const [helpOpen, setHelpOpen] = useState(false)
  const [selectedGame, setSelectedGame] = useState(null) // UUID of selected game for fullscreen
  const [loading, setLoading] = useState(true)
  // Why the first read failed: an apiClient error, an Error or the relay
  // feed's text; shown as a sentence (liveLoadErrorKind), the raw text only
  // in the support diagnostics
  const [error, setError] = useState(null)
  // A refetch failed after an earlier success: keep showing the last good
  // list with a small notice instead of replacing it with the error view.
  const [stale, setStale] = useState(false)
  const hasLoadedRef = useRef(false)
  const channelRef = useRef(null)
  // The venue relay feed (relay mode), and why its data may be old
  const relayFeedRef = useRef(null)
  const relayDownRef = useRef({ list: false, socket: false })

  // Matches shown as started in this session (stay listed after an undo to
  // 0:0) and matches watched while they could still change their set results.
  const shownStartedRef = useRef(new Set())
  // When this page saw each row change (the scorer's clock may be off)
  const rowChangesRef = useRef(new Map())
  const watchedRef = useRef(new Set())
  const finalRefetchAttemptsRef = useRef(new Map())
  const [finalRefetchTick, setFinalRefetchTick] = useState(0)
  // Clock for dropping stale rows (finished hours ago, abandoned) from the list
  const [listNow, setListNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setListNow(Date.now()), 60 * 1000)
    return () => clearInterval(timer)
  }, [])

  // The support diagnostics (utils/diagnosticsInfo): what this page shows
  useEffect(() => {
    setDiagnosticsInfo('livescore', {
      serverReady,
      mode: relayFeedRef.current ? 'relay' : 'cloud',
      games: liveGames.length,
      selectedGame: selectedGame == null ? null : String(selectedGame),
      loading,
      stale,
      error: error ? String(error?.message || error).slice(0, 200) : null
    })
  }, [serverReady, liveGames, selectedGame, loading, stale, error])

  // ?server= naming this page's own server is used at once, for this tab
  // (backendConfig.applyServerParam); another one only once the connection
  // screen asked (the initial state did not skip it)
  useEffect(() => {
    const serverParam = new URLSearchParams(window.location.search).get('server')
    if (serverParam) {
      applyServerParam(serverParam)
    }
  }, [])

  // Handle server connection established
  const handleServerConnected = useCallback(() => {
    setServerReady(true)
  }, [])

  // Back to the connection screen (e.g. a stored LAN server is unreachable)
  const handleChangeServer = useCallback(() => {
    setSelectedGame(null)
    hasLoadedRef.current = false
    setStale(false)
    setLiveGames([])
    setServerReady(false)
  }, [])

  // Fetch all live games from match_live_state (relay mode: the relay's list)
  const fetchLiveGames = useCallback(async () => {
    if (relayFeedRef.current) {
      await relayFeedRef.current.refresh()
      return
    }
    try {
      const { data, error: fetchError } = await apiFrom('match_live_state')
        .select('*, matches!match_live_state_match_id_fkey_cascade(set_results)')
        .eq('sport_type', 'indoor')
        // Rows of old (finished or abandoned) matches stay in the table
        .gte('updated_at', new Date(Date.now() - LIVE_FETCH_WINDOW_MS).toISOString())
        .order('updated_at', { ascending: false })

      if (fetchError) {
        console.error('[Livescore] Error fetching games:', fetchError)
        if (hasLoadedRef.current) setStale(true)
        else setError(fetchError)
      } else {
        // A row read before the scorer's database write keeps the newer relay
        // frame already shown (mergeRefetchedGames)
        const fetched = visibleGames(data)
        setLiveGames((prev) => mergeRefetchedGames(prev, fetched))
        hasLoadedRef.current = true
        setError(null)
        setStale(false)
      }
    } catch (err) {
      console.error('[Livescore] Exception:', err)
      if (hasLoadedRef.current) setStale(true)
      else setError(err)
    } finally {
      setLoading(false)
    }
  }, [])

  // Initial fetch once the server is known (a server chosen on the connection
  // screen is used by both); on a venue relay, its own feed. The database's
  // realtime channel: next effect.
  useEffect(() => {
    if (!serverReady) return undefined

    if (relayLivescoreNow()) {
      // The relay's list (every 10 s) and one socket for every match's summary
      // The socket counts as down until it opened: no scores come without it
      const down = relayDownRef.current
      down.list = false
      down.socket = true
      const showStale = () => setStale(hasLoadedRef.current && (down.list || down.socket))
      const feed = createRelayLivescoreFeed({
        listMatches: () => fetchRelayLivescoreList(getApiUrl('/api/match/list?finished=1')),
        getWsUrl: () => relayLivescoreWsUrl(),
        onChange: (rows) => setLiveGames(rows),
        onList: ({ ok, error: listError }) => {
          down.list = !ok
          if (ok) {
            hasLoadedRef.current = true
            setError(null)
          } else if (!hasLoadedRef.current) {
            setError(listError || 'The relay did not answer')
          }
          showStale()
          setLoading(false)
        },
        onLive: (on) => {
          down.socket = !on
          showStale()
        }
      })
      relayFeedRef.current = feed
      feed.start()
      return () => {
        feed.stop()
        if (relayFeedRef.current === feed) relayFeedRef.current = null
      }
    }

    fetchLiveGames()
    return undefined
  }, [fetchLiveGames, serverReady])

  // The database feed (relay realtime shim): the list follows every indoor
  // match, the fullscreen view the game on screen only. Every live-state frame
  // of every match went to every viewer, also to the ones looking at one game
  // (national peak load test 2026-10-26: about 24,000 frames a second to 1,355
  // viewers at 404 matches, the backend's CPU and the tunnel's main load).
  // Back on the list, SUBSCRIBED refetches what it did not follow meanwhile.
  // The filter follows the game only while it is on screen: a game whose row
  // vanished during an outage shows the list again after the reconnect's
  // refetch, and the list must then get every game's frames, not stay on
  // match_id=eq.<gone> until a click or a reload.
  const shownGameId = selectedGame && liveGames.some((g) => g.match_id === selectedGame) ? selectedGame : null
  const liveFilter = shownGameId ? `match_id=eq.${shownGameId}` : 'sport_type=eq.indoor'
  useEffect(() => {
    if (!serverReady || relayLivescoreNow() || !supabase) return undefined

    // A viewer: the relay keeps its other live slots for the match tablets.
    // The list takes one score frame a second for every game (summary); the
    // game on screen every frame.
    supabase.asViewer?.()
    const channel = supabase
      .channel('livescore-all-games', { summary: !shownGameId })
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'match_live_state',
          filter: liveFilter
        },
        (payload) => {
          // INSERT/UPDATE upsert by match_id and merge into the loaded row (keeps
          // the joined set_results); an UPDATE for an unknown game is an insert;
          // probe rows are ignored. See utils/livescoreChanges.js. Frames older
          // than the shown row are dropped, and the match-end set_end frame
          // keeps the last set's sides (utils/livescoreModel settleLiveChange).
          setLiveGames(prev => {
            const settled = settleLiveChange(prev, payload)
            return settled ? applyLiveChange(prev, settled) : prev
          })
          if (payload.eventType === 'DELETE') {
            // If the deleted game was selected, clear selection to go back to list
            setSelectedGame(prev => prev === payload.old?.match_id ? null : prev)
          }
        }
      )
      // FINAL set chips: set_results is written to the matches row by the
      // scorer's sync queue, not to match_live_state, so take it from the
      // match row's own change (secrets are stripped by the hub).
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'matches',
          filter: 'sport_type=eq.indoor'
        },
        (payload) => setLiveGames(prev => applyMatchRowChange(prev, payload))
      )
      .subscribe((status) => {
        console.log('[Livescore] Subscription status:', status)
        // SUBSCRIBED repeats after every reconnect: refetch to catch up on
        // whatever changed while the socket was down.
        if (status === 'SUBSCRIBED') fetchLiveGames()
      })

    channelRef.current = channel

    return () => {
      if (channelRef.current) {
        supabase.removeChannel(channelRef.current)
        channelRef.current = null
      }
    }
  }, [fetchLiveGames, serverReady, liveFilter, shownGameId])

  // Only started (or finished) matches are listed: a match appears when it is
  // under way, not at the first lineup confirm. See utils/livescoreModel.js.
  // the Global / guest courts the cloud livescore lists below the games (GlobalLiveList)
  const [globalCourts, setGlobalCourts] = useState(0)
  const shownGames = useMemo(() => listedGames(liveGames, shownStartedRef.current, listNow, rowChangesRef.current), [liveGames, listNow])

  // FINAL view set results: match_live_state UPDATEs carry no set_results,
  // so a match that ends while this page watches it keeps the (empty)
  // matches.set_results of the first load until the realtime matches UPDATE
  // above brings them. Safety net for a missed change: refetch (with the
  // join) a few times, jittered so viewers do not refetch in step.
  trackWatched(liveGames, watchedRef.current)
  const finalPendingKey = liveGames
    .filter((g) => needsFinalRefetch(g, watchedRef.current) &&
      (finalRefetchAttemptsRef.current.get(g.match_id) || 0) < FINAL_REFETCH_DELAYS_MS.length)
    .map((g) => g.match_id)
    .join(',')
  useEffect(() => {
    if (!finalPendingKey || !serverReady) return undefined
    const ids = finalPendingKey.split(',')
    const attempts = finalRefetchAttemptsRef.current
    const attempt = Math.min(...ids.map((id) => attempts.get(id) || 0))
    const timer = setTimeout(async () => {
      for (const id of ids) attempts.set(id, (attempts.get(id) || 0) + 1)
      await fetchLiveGames()
      setFinalRefetchTick((n) => n + 1)
    }, jitterDelay(FINAL_REFETCH_DELAYS_MS[attempt]))
    return () => clearTimeout(timer)
  }, [finalPendingKey, finalRefetchTick, fetchLiveGames, serverReady])

  // Get selected game data
  const selectedGameData = selectedGame
    ? liveGames.find(g => g.match_id === selectedGame)
    : null

  // Left/right view of a game (sides from side_a, main digits, phase, finished
  // sets): utils/livescoreModel liveScoreboard
  const getLeftRight = liveScoreboard
  // Label for a set break / running timeout (null while the ball is in play)
  const phaseLabel = (phase) => (phase === 'set_break'
    ? t('livescore.setBreak', 'Set break')
    : phase === 'timeout' ? t('scoreboard.timeout', 'Time-out') : null)

  // Last refetch failed after an earlier success: the scores shown may be old.
  const staleNotice = stale ? (
    <div
      role="status"
      className="ov-kit pointer-events-none fixed inset-x-0 z-[70] flex justify-center px-4"
      style={{ bottom: 'calc(8px + env(safe-area-inset-bottom, 0px))' }}
    >
      <div className={cn(BANNER_BASE, BANNER.mild)}>
        <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
        <span>{t('livescore.staleData', 'Connection problem: showing the last known scores')}</span>
      </div>
    </div>
  ) : null

  // The "?" in both pages' headers and its panel
  const toggleHelp = () => setHelpOpen(prev => !prev)
  const helpPanel = <ContextualHelpPanel open={helpOpen} onClose={() => setHelpOpen(false)} screen="livescore" />

  // Fullscreen view for selected game
  if (selectedGameData) {
    const { leftName, rightName, leftColor, rightColor, leftScore, rightScore, leftSets, rightSets, isMatchEnded, servingTeam, setResults, phase } = getLeftRight(selectedGameData)
    const currentSet = liveSetNumber(selectedGameData)
    const breakLabel = phaseLabel(phase)
    // Finished sets as chips: at FINAL and during the match
    const setChips = setResults.length > 0 ? (
      <div style={{
        display: 'flex',
        gap: 'clamp(8px, 2vmin, 24px)',
        flexWrap: 'wrap',
        justifyContent: 'center'
      }}>
        {setResults.map((s) => (
          <div key={s.set} style={{
            fontSize: 'clamp(16px, 4vmin, 64px)',
            fontWeight: 600,
            fontVariantNumeric: 'tabular-nums',
            color: '#44403c', // stone-700
            padding: '0.6vmin 1.8vmin',
            background: '#ffffff',
            border: '1px solid #e7e5e4', // stone-200
            borderRadius: '8px'
          }}>
            {s.left}–{s.right}
          </div>
        ))}
      </div>
    ) : null
    const gameN = selectedGameData.game_n || ''
    const league = selectedGameData.league || ''
    const gender = genderSign(selectedGameData.gender)

    // The public viewer works on any screen (no "screen too small" gate):
    // laptops at 1366x768, 1024x600 tablets and phones in either orientation.
    // Sizes follow the smaller viewport side, the scores also the width, so two
    // digits and the serve ball fit a 360 px phone. Names sit in their own
    // grid row: a name that wraps no longer lifts its score above the other.
    const serveBall = (side) => (
      <span aria-hidden={servingTeam !== side} style={{ display: 'flex', flex: '0 0 auto', width: 'clamp(32px, min(12vmin, 9vw), 200px)', justifyContent: 'center' }}>
        {servingTeam === side && (
          <img src={ballImage} onError={(e) => e.target.src = ballFallback} alt={t('livescore.serving', 'Serving')} style={{ width: '100%', height: 'auto', aspectRatio: '1 / 1' }} />
        )}
      </span>
    )
    const scoreStyle = { fontSize: 'clamp(56px, min(30vmin, 19vw), 640px)', fontWeight: 700, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }
    const nameStyle = { fontSize: 'clamp(16px, min(6vmin, 5vw), 130px)', fontWeight: 600, color: '#57534e', lineHeight: 1.2, textAlign: 'center', overflowWrap: 'anywhere', marginTop: '1vmin' }
    // The name on its shirt colour, as on the other scoring screens
    const nameBand = (name, colour) => (
      <div style={{ ...nameStyle, alignSelf: 'start', justifySelf: 'center', ...(colour ? { padding: '0.5vmin 2.4vmin', borderRadius: 'clamp(8px, 1.4vmin, 24px)', ...teamBoxStyle(colour, { surface: '#f5f5f4' }) } : null) }}>{name}</div>
    )

    return (
      <div className="ov-kit" style={{
        minHeight: 'var(--ov-vh100, 100vh)',
        background: 'var(--bg)',
        color: 'var(--text)',
        display: 'flex',
        flexDirection: 'column'
      }}>
        {staleNotice}

        {/* Header: visible Back on the left, menu on the right */}
        <DashboardHeader
          title={gameN ? t('livescore.game', { number: gameN }) : t('livescore.title', 'Live score')}
          subtitle={[league, gender].filter(Boolean).join(' · ') || null}
          onBack={() => setSelectedGame(null)}
          backLabel={t('common.back', 'Back')}
          backButton
          menuAlign="end"
          showOptionsMenu={false}
          onHelp={toggleHelp}
          helpOpen={helpOpen}
        />
        {helpPanel}

        {/* Score Display */}
        <div style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 'clamp(12px, 3vmin, 40px) 16px'
        }}>
          {/* Point score (sets once the match ended) */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)',
            alignItems: 'center',
            columnGap: '2vmin',
            width: '100%',
            maxWidth: 'min(100%, 2600px)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '2vmin', minWidth: 0 }}>
              {!isMatchEnded && serveBall('left')}
              <LiveNumber value={leftScore} style={scoreStyle} />
            </div>
            <div aria-hidden="true" style={{ fontSize: 'clamp(36px, min(20vmin, 12vw), 400px)', color: 'var(--muted)', lineHeight: 1 }}>
              :
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '2vmin', minWidth: 0 }}>
              <LiveNumber value={rightScore} style={scoreStyle} />
              {!isMatchEnded && serveBall('right')}
            </div>
            {nameBand(leftName, leftColor)}
            <div />
            {nameBand(rightName, rightColor)}
          </div>

          {/* Set score or the final result */}
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '12px',
            marginTop: 'clamp(16px, 5vmin, 64px)'
          }}>
            {isMatchEnded ? (
              /* Final badge and each set's score */
              <>
                <div style={{
                  fontSize: 'clamp(28px, 10vmin, 220px)',
                  fontWeight: 800,
                  lineHeight: 1,
                  color: '#047857' // emerald-700: done state, AA on the stone page
                }}>
                  {t('livescore.final', 'Final')}
                </div>
                {setChips}
              </>
            ) : (
              /* Sets won and the current set during the match */
              <>
              {breakLabel && (
                <div role="status" style={{
                  fontSize: 'clamp(16px, 5vmin, 96px)',
                  fontWeight: 800,
                  textTransform: 'uppercase',
                  letterSpacing: '0.08em'
                }}>
                  {breakLabel}
                </div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: 'clamp(12px, 3vmin, 40px)' }}>
                <div style={{
                  fontSize: 'clamp(32px, 14vmin, 300px)',
                  fontWeight: 700,
                  lineHeight: 1.1,
                  fontVariantNumeric: 'tabular-nums',
                  padding: '1vmin 2.5vmin',
                  background: '#ffffff',
                  border: '1px solid #e7e5e4',
                  borderRadius: '12px'
                }}>
                  {leftSets}
                </div>
                <div style={{ textAlign: 'center', fontSize: 'clamp(22px, 7vmin, 170px)', fontWeight: 800, lineHeight: 1.05 }}>
                  <div>{t('livescore.set', 'SET')}</div>
                  <div style={{ fontVariantNumeric: 'tabular-nums' }}>{currentSet}</div>
                </div>
                <div style={{
                  fontSize: 'clamp(32px, 14vmin, 300px)',
                  fontWeight: 700,
                  lineHeight: 1.1,
                  fontVariantNumeric: 'tabular-nums',
                  padding: '1vmin 2.5vmin',
                  background: '#ffffff',
                  border: '1px solid #e7e5e4',
                  borderRadius: '12px'
                }}>
                  {rightSets}
                </div>
              </div>
              {setChips}
              </>
            )}
          </div>
        </div>
        {/* The logo, for a hall screen: small, out of the score's way */}
        <img src={BRAND.lockup} alt="OpenVolley" style={{ alignSelf: 'center', height: 'clamp(16px, 3vmin, 44px)', width: 'auto', marginBottom: 'calc(clamp(8px, 2vmin, 28px) + env(safe-area-inset-bottom, 0px))' }} />
      </div>
    )
  }

  // Show server connection screen first (unless auto-connecting via URL params)
  if (!serverReady) {
    return <ServerConnectionScreen onConnected={handleServerConnected} helpScreen="livescore" />
  }

  // List view - show all games
  return (
    <div className="ov-kit" style={{
      minHeight: 'var(--ov-vh100, 100vh)',
      background: 'var(--bg)',
      color: 'var(--text)'
    }}>
      <UpdateBanner />
      {staleNotice}

      {/* Header */}
      <DashboardHeader
        title={<LiveTitle>{t('livescore.title', 'Live scores')}</LiveTitle>}
        subtitle={t('livescore.gamesLive', { count: countLiveGames(shownGames) + globalCourts })}
        onLoadGames={fetchLiveGames}
        loadingMatches={loading}
        matchCount={shownGames.length}
        menuAlign="end"
        showOptionsMenu={false}
        onHelp={toggleHelp}
        helpOpen={helpOpen}
      />
      {helpPanel}

      {/* Content */}
      <div className="ov-kit px-4 py-6">
        {loading ? (
          // the first read only (later reads keep the list): the branded spinner
          <Card pad="list" className="mx-auto max-w-3xl">
            <ListLoading first className="py-10" label={t('common.loading', 'Loading...')} />
          </Card>
        ) : error ? (
          <Card className="mx-auto max-w-md text-center">
            <FormError size="md">
              {liveLoadErrorKind(error) === 'server'
                ? t('livescore.errors.serverError', 'The server could not send the live scores. Try again in a moment.')
                : t('livescore.errors.unreachable', "Can't reach the server. Check the connection and try again.")}
            </FormError>
            <ButtonGroup className="mt-4 justify-center">
              <Button variant="secondary" size="xl" icon={RefreshCw} onClick={fetchLiveGames}>
                {t('common.retry', 'Retry')}
              </Button>
              {/* A stored server (e.g. a venue LAN server) may be unreachable now */}
              <Button variant="ghost" size="xl" icon={Server} onClick={handleChangeServer}>
                {t('connection.changeServer', 'Change server')}
              </Button>
            </ButtonGroup>
          </Card>
        ) : shownGames.length === 0 ? (
          // Nothing to open or scan: every match shows up here once it starts.
          // Not over a list of Global matches (below)
          globalCourts === 0 && (
            <Card className="mx-auto max-w-md">
              <EmptyState icon={Radio} title={t('livescore.noActiveGame', 'No match live right now')}>{t('livescore.noActiveGameHint', 'The next one appears here by itself.')}</EmptyState>
            </Card>
          )
        ) : (
          <Card pad="list" className="mx-auto max-w-3xl">
            <RowList soft>
            {shownGames.map((game) => {
              const { leftName, rightName, leftColor, rightColor, leftScore, rightScore, leftSets, rightSets, isMatchEnded, servingTeam, setResults, phase } = getLeftRight(game)
              const breakLabel = phaseLabel(phase)
              const gameN = game.game_n || ''
              const setLabel = t('livescore.setN', { n: liveSetNumber(game), defaultValue: 'Set {{n}}' })
              // One team: shirt colour, name, serve, sets won, points (the sets once it ended)
              const teamLine = (side, name, colour, sets, score, other) => (
                <div className="contents">
                  <p className="flex min-w-0 items-center gap-2 text-sm font-semibold leading-snug text-stone-900 sm:text-[15px]">
                    <span aria-hidden="true" className="h-5 w-1.5 shrink-0 rounded-full ring-1 ring-inset ring-black/10" style={{ background: colour || '#d6d3d1' }} />
                    <span className="min-w-0 break-words">{name}</span>
                    {!isMatchEnded && servingTeam === side && (
                      <img src={ballImage} onError={(e) => e.target.src = ballFallback} alt={t('livescore.serving', 'Serving')} className="inline-block h-5 w-5 shrink-0" />
                    )}
                  </p>
                  {isMatchEnded ? <span /> : <span className="min-w-7 rounded-md bg-stone-100 px-1.5 py-0.5 text-center text-sm font-semibold tabular-nums text-stone-600">{sets}</span>}
                  <LiveNumber value={score} className={cn('inline-block min-w-9 text-right text-[28px] font-bold leading-tight tabular-nums sm:text-3xl', isMatchEnded && score < other ? 'text-stone-400' : 'text-stone-900')} />
                </div>
              )

              return (
                <Row
                  key={game.match_id}
                  tone={isMatchEnded ? 'emerald' : 'red'}
                  onOpen={() => setSelectedGame(game.match_id)}
                  label={[
                    `${leftName} ${leftScore} – ${rightScore} ${rightName}`,
                    isMatchEnded ? t('livescore.final', 'Final') : `${setLabel} (${leftSets} – ${rightSets})`,
                    breakLabel || '',
                    setResults.length > 0 ? setResults.map((r) => `${r.left}-${r.right}`).join(' ') : '',
                    gameN ? t('livescore.game', { number: gameN }) : '',
                  ].filter(Boolean).join(', ')}
                  title={
                    <>
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate text-xs tabular-nums text-stone-500">
                          {[gameN && t('livescore.game', { number: gameN }), game.league, genderSign(game.gender)].filter(Boolean).join(' · ')}
                        </span>
                        {isMatchEnded
                          ? <StatusPill tone="done">{t('livescore.final', 'Final')}</StatusPill>
                          : breakLabel
                            ? <StatusPill tone="todo">{breakLabel}</StatusPill>
                            : <StatusPill tone="brand"><span aria-hidden="true" className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-red-600 align-middle" /><span className="tabular-nums">{setLabel}</span></StatusPill>}
                      </div>
                      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-0.5 text-left">
                        {teamLine('left', leftName, leftColor, leftSets, leftScore, rightScore)}
                        {teamLine('right', rightName, rightColor, rightSets, rightScore, leftScore)}
                      </div>
                    </>
                  }
                  chips={setResults.length > 0 || game.test
                    ? [
                        // A rehearsal match on the venue relay (the cloud never lists one)
                        ...(game.test ? [<Chip key="test">{t('livescore.testMatch', 'Test match')}</Chip>] : []),
                        ...setResults.map((r) => <Chip key={r.set}><span className="tabular-nums">{r.left}–{r.right}</span></Chip>)
                      ]
                    : undefined}
                />
              )
            })}
            </RowList>
          </Card>
        )}
        {/* Global matches have no database row: their opted-in live screens
            (components/GlobalLiveList); a venue relay lists its own matches */}
        {!loading && !relayLivescoreNow() && <GlobalLiveList onCourts={setGlobalCourts} />}
        {/* Public page with team names: the privacy policy says what is shown */}
        <LegalLinks docs={['privacy', 'terms', 'impressum']} className="mt-8 text-center text-[11px] text-stone-400" />
      </div>
    </div>
  )
}
