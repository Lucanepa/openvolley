import ToolbarClock from './scoreboard/ToolbarClock'
import { ClockButton } from './BigClock'
import { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import i18n from '../i18n'
import ConnectionStatus from './ConnectionStatus'
import { useConnectionSummary, useBrowserOffline, isConnectionDown } from '../hooks/useConnectionSummary'
import { dayTimeLabel } from '../ui/format.js'
import UserButton from './auth/UserButton'
import TabletStatusIndicator from './TabletStatusIndicator'
import ConnectTabletsModal from './connect/ConnectTabletsModal'
import { useScaledLayout } from '../hooks/useScaledLayout'
import { BellIcon, SatelliteDishIcon, ClipboardIcon, ZoomInIcon, HomeIcon } from './icons'
import { ChevronDown, ChevronUp, Maximize, Menu, Minimize, Power, Tablet, Users, Whistle, Wifi, WifiOff, X } from 'lucide-react'
import { isAndroidScorer, isDesktopScoretable, requestAndroidQuit, requestDesktopQuit } from '../utils/appLifecycle'
import { canOfferDashboards, openScorerDashboard } from '../utils/scorerDashboards'
import { cn } from '../ui/cn.js'
import { useCollapseTransition } from '../hooks/useCollapseTransition'
import { SwitchTrack } from '../ui/Switch.jsx'
import { FOCUS_RING_INSET } from '../ui/Button.jsx'
import { MenuPopover } from '../ui/MenuPopover.jsx'
import {
  FOCUS_RING, KIT_SCOPE, HEADER_BAR, HEADER_BTN, HEADER_BTN_ON, MENU_ROW, MENU_SUBROW, MENU_ROW_ON,
  MENU_NEST, MENU_SEP, MENU_ICON, MENU_COUNT, STATUS_PILL, STATUS_TONES, HEADER_SWITCH
} from './chromeClasses'

// Below this width the bar's controls lose their words (isCompactBar): with
// the alarm bell, all three tablets and Login the full bar needs about 720 px
// (Chromium, 2026-10-15). A longer connection status ("Sign in to sync", or
// in French) needs more: the bar measures itself for that (fullBarFrom).
const COMPACT_BAR_BELOW = 720

// One object for every render: the header re-checks its fit when queueStats
// changes
const NO_QUEUE_STATS = { pending: 0, error: 0 }

const FlagBox = ({ children }) => (
  <span
    style={{
      width: '20px',
      height: '14px',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      flex: '0 0 20px',
    }}
  >
    {children}
  </span>
)

// Small flag SVG components
const FlagGB = () => (
  <svg className="flag" width="20" height="14" viewBox="0 0 60 42" style={{ borderRadius: '2px', boxShadow: '0 0 1px rgba(0,0,0,0.3)' }}>
    <rect width="60" height="42" fill="#012169" />
    <path d="M0,0 L60,42 M60,0 L0,42" stroke="#fff" strokeWidth="7" />
    <path d="M0,0 L60,42 M60,0 L0,42" stroke="#C8102E" strokeWidth="4" clipPath="url(#gbClip)" />
    <path d="M30,0 V42 M0,21 H60" stroke="#fff" strokeWidth="12" />
    <path d="M30,0 V42 M0,21 H60" stroke="#C8102E" strokeWidth="7" />
  </svg>
)

const FlagIT = () => (
  <svg className="flag" width="20" height="14" viewBox="0 0 60 42" style={{ borderRadius: '2px', boxShadow: '0 0 1px rgba(0,0,0,0.3)' }}>
    <rect width="20" height="42" fill="#009246" />
    <rect x="20" width="20" height="42" fill="#fff" />
    <rect x="40" width="20" height="42" fill="#CE2B37" />
  </svg>
)

const FlagDE = () => (
  <svg className="flag" width="20" height="14" viewBox="0 0 60 42" style={{ borderRadius: '2px', boxShadow: '0 0 1px rgba(0,0,0,0.3)' }}>
    <rect width="60" height="14" fill="#000" />
    <rect y="14" width="60" height="14" fill="#DD0000" />
    <rect y="28" width="60" height="14" fill="#FFCE00" />
  </svg>
)

const FlagFR = () => (
  <svg className="flag" width="20" height="14" viewBox="0 0 60 42" style={{ borderRadius: '2px', boxShadow: '0 0 1px rgba(0,0,0,0.3)' }}>
    <rect width="20" height="42" fill="#002395" />
    <rect x="20" width="20" height="42" fill="#fff" />
    <rect x="40" width="20" height="42" fill="#ED2939" />
  </svg>
)

const FlagCH = () => (
  <svg
    className="flag"
    width="14"
    height="14"
    viewBox="0 0 32 32"
    style={{
      borderRadius: '2px',
      boxShadow: '0 0 1px rgba(0,0,0,0.3)',
    }}
  >
    {/* Red background */}
    <rect width="32" height="32" fill="#ff0000" />

    {/* Vertical arm */}
    <rect x="14" y="6" width="4" height="20" fill="#fff" />

    {/* Horizontal arm */}
    <rect x="6" y="14" width="20" height="4" fill="#fff" />
  </svg>
)


// Language options with flag components
const languages = [
  { code: 'en', Flag: FlagGB, label: 'EN' },
  { code: 'it', Flag: FlagIT, label: 'IT' },
  { code: 'de', Flag: FlagDE, label: 'DE' },
  { code: 'de-CH', Flag: FlagCH, label: 'DE-CH' },
  { code: 'fr', Flag: FlagFR, label: 'FR' }
]

// The match chip popover's first line names the header's connection state
// (the pill's word), not a fixed "Not synced". Its own component, mounted only
// while the popover is open: useConnectionSummary keeps a live sync-queue
// query, and in MainHeader it re-rendered the whole header on every queue
// change, about twice a point on the scorer tablet (review 5a).
function MatchInfoConnectionLine({ offlineMode, connectionStatuses, queueStats, t }) {
  const connection = useConnectionSummary({ connectionStatuses, queueStats })
  return (
    <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-stone-500">{offlineMode ? t('header.offline') : connection.pillText}</div>
  )
}

export default function MainHeader({
  connectionStatuses,
  connectionDebugInfo,
  showMatchSetup,
  matchId,
  currentMatch,
  // the match whose tablets the chip counts: the one the relay publishes
  // (App relayPublishedMatch); currentMatch when not given
  tabletMatch,
  matchInfoMenuOpen,
  setMatchInfoMenuOpen,
  matchInfoData,
  matchStatus,
  currentOfficialMatch,
  currentTestMatch,
  isFullscreen,
  toggleFullscreen,
  offlineMode,
  hideAccount = false,
  setOfflineMode,
  onOpenSetup,
  onRetryErrors,
  queueStats = NO_QUEUE_STATS,
  dashboardServer = null, // { enabled, dashboardCount, refereePin, onOpenOptions }
  collapsible = false, // Only allow collapsing on Scoreboard page
  startCollapsed = false, // Collapse when this turns true (the scoring screen's phone layout)
  onTriggerAlarm = null, // Trigger scorer attention alarm
  alarmEnabled = false, // Only show alarm when sync/dashboard is active
  currentPage = 'home',
  onToggleHelp = null,
  helpPanelOpen = false,
}) {
  const { t } = useTranslation()
  const { scaleFactor, userScaleOverride, setUserScaleOverride } = useScaledLayout()
  const [languageMenuOpen, setLanguageMenuOpen] = useState(false)
  const [scaleMenuOpen, setScaleMenuOpen] = useState(false)
  // Online wanted, nothing answers (no network, no local server): the switch
  // stays on but turns grey (owner, 23.11.2026: "like I'd like it online but
  // I can't"). No sync-queue query: the header must not re-render per point.
  const browserOffline = useBrowserOffline()
  const connectionDown = !offlineMode && isConnectionDown({ connectionStatuses, browserOffline })

  // Scale options: 50%, 75%, 100%, 125%, 150% (25% steps, max 150%)
  const scaleOptions = [0.5, 0.75, 1.0, 1.25, 1.5]
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 })
  const [editingSize, setEditingSize] = useState({ width: '', height: '' })
  const [isEditing, setIsEditing] = useState(false)
  const [dashboardMenuOpen, setDashboardMenuOpen] = useState(false)
  const dashboardButtonRef = useRef(null)
  // WxH indicator hidden by default - can be toggled via settings if needed
  const [showViewportSize] = useState(() => {
    const saved = localStorage.getItem('showViewportSize')
    return saved === 'true' // Default to hidden
  })
  // Folded from the first frame on the phone scoring layout (no fold animation, no jump)
  const [isCollapsed, setIsCollapsed] = useState(() => !!startCollapsed)
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false)
  // Connect tablets: every role's link, QR code and PIN over the hall Wi-Fi,
  // the laptop's own Wi-Fi, the cloud or Bluetooth (the desktop app replaces
  // its native Help menu with this row)
  const [lanTabletsOpen, setLanTabletsOpen] = useState(false)
  // A phone or tablet: Home's menu offers the referee and bench dashboards
  const [offerDashboards] = useState(() => canOfferDashboards())
  const actionsMenuRef = useRef(null)
  const matchChipRef = useRef(null)
  const touchStartY = useRef(0)
  const headerRef = useRef(null)
  const rightGroupRef = useRef(null)
  // Use version from package.json (injected by Vite at build time)
  const currentVersion = __APP_VERSION__

  // Check if compact mode (viewport width <= 960px)
  const isCompactMode = viewportSize.width > 0 && viewportSize.width <= 960
  // A phone's width (either way up) or an upright 7" tablet (600 px): the
  // bar's controls lose their words and the match chip gives up its arrow and
  // shrinks (2026-10-13: at 384px it covered the connection status and pushed
  // the menu off-screen; 2026-10-15: at 600-760 px it covered the tablet
  // status and the alarm bell). Also wider, where the full bar was measured
  // not to fit (fullBarFrom).
  // a narrow phone with a match: the time alone, so the match number is not cut
  const clockTight = !!matchId && viewportSize.width > 0 && viewportSize.width < 385
  const [fullBarFrom, setFullBarFrom] = useState(COMPACT_BAR_BELOW)
  const isCompactBar = viewportSize.width > 0 && viewportSize.width < fullBarFrom

  // Effective collapsed state - only collapse when collapsible is true
  const effectivelyCollapsed = collapsible && isCollapsed
  // Animated only while it collapses or expands, not on an app scale change
  const headerTransition = useCollapseTransition(effectivelyCollapsed)

  // What the bar says changed (a shorter status, another language, a smaller
  // scale): try the full bar again; the check below puts the compact one back
  // before paint if it still does not fit (CodeRabbit, #20). Before the
  // check, so a measurement in the same commit has the last word
  useLayoutEffect(() => {
    setFullBarFrom(COMPACT_BAR_BELOW)
  }, [i18n.language, offlineMode, connectionStatuses, queueStats, scaleFactor])

  // The full bar does not fit (a long connection status, a translation):
  // the compact one from this width down, until the window is wider or the
  // bar's content changes. Checked before paint, and again when a group
  // grows later (Connecting -> Sign in to sync, a tablet turned on)
  useLayoutEffect(() => {
    const bar = headerRef.current
    const right = rightGroupRef.current
    if (isCompactBar || effectivelyCollapsed || !bar || !right || !viewportSize.width) return
    const check = () => {
      const barBox = bar.getBoundingClientRect()
      if (!barBox.width) return
      const padRight = parseFloat(getComputedStyle(bar).paddingRight) || 0
      if (right.getBoundingClientRect().right > barBox.right - padRight + 1) {
        setFullBarFrom(viewportSize.width + 1)
      }
    }
    check()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(check)
    for (const group of bar.children) observer.observe(group)
    return () => observer.disconnect()
  }, [isCompactBar, effectivelyCollapsed, viewportSize.width, scaleFactor])

  // The phone scoring layout fills the screen: the header starts folded
  // away (its thin bar opens it again). Leaving it, the header is open again:
  // a fold is kept only within the layout it was made in (retest R1
  // 18.12.2026: back at 1280x800 the header stayed a 16 px strip)
  useEffect(() => {
    setIsCollapsed(!!startCollapsed)
  }, [startCollapsed])

  // Handle touch events for swipe to show/hide header (compact mode only for touch)
  useEffect(() => {
    // Touch swipe only works in compact mode when collapsible
    if (!isCompactMode || !collapsible) {
      return
    }

    const handleTouchStart = (e) => {
      touchStartY.current = e.touches[0].clientY
    }

    const handleTouchEnd = (e) => {
      const touchEndY = e.changedTouches[0].clientY
      const deltaY = touchEndY - touchStartY.current

      // If touch started near top of screen (within 60px) and swiped down
      if (touchStartY.current < 60 && deltaY > 30) {
        setIsCollapsed(false)
      }
      // If touch started anywhere and swiped up significantly
      else if (deltaY < -50 && !isCollapsed) {
        setIsCollapsed(true)
      }
    }

    document.addEventListener('touchstart', handleTouchStart)
    document.addEventListener('touchend', handleTouchEnd)

    return () => {
      document.removeEventListener('touchstart', handleTouchStart)
      document.removeEventListener('touchend', handleTouchEnd)
    }
  }, [isCompactMode, isCollapsed, collapsible])

  // Track viewport dimensions
  useEffect(() => {
    const updateViewportSize = () => {
      const newSize = {
        width: window.innerWidth,
        height: window.innerHeight
      }
      setViewportSize(newSize)
      // Update editing values if not currently editing
      if (!isEditing) {
        setEditingSize({
          width: newSize.width.toString(),
          height: newSize.height.toString()
        })
      }
    }

    // Set initial size
    const initialSize = {
      width: window.innerWidth,
      height: window.innerHeight
    }
    setViewportSize(initialSize)
    setEditingSize({
      width: initialSize.width.toString(),
      height: initialSize.height.toString()
    })

    // Update on resize
    window.addEventListener('resize', updateViewportSize)
    return () => window.removeEventListener('resize', updateViewportSize)
  }, [isEditing])

  // The header menu closes on Escape, on a press outside it (a dialog opened
  // from it counts as outside: ui/MenuPopover.jsx) and when the screen changes
  // (new match, setup, home): it stayed open over Match setup and covered
  // 'Create match'.
  useEffect(() => {
    setActionsMenuOpen(false)
  }, [matchId, showMatchSetup, currentPage])

  // The match chip's popover: one popup at a time. A press anywhere outside
  // it closes it (ui/MenuPopover.jsx), also on a button that stops its click
  // (the scoreboard's Match menu opened over it, UI tour 14.11); the menus
  // close themselves on a press outside them, the chip included.

  // The dashboard server popover opens under its pill (ui/MenuPopover.jsx)
  const openDashboardMenu = () => setDashboardMenuOpen(!dashboardMenuOpen)

  // Handle viewport resize
  const handleResizeViewport = () => {
    const width = parseInt(editingSize.width)
    const height = parseInt(editingSize.height)

    if (!isNaN(width) && !isNaN(height) && width > 0 && height > 0) {
      try {
        // Try to resize the window
        // Note: window.resizeTo() only works if:
        // 1. The window was opened by window.open() (popup)
        // 2. In Electron apps (which this appears to be)
        // 3. In some browser extensions

        // Set minimum sizes for safety
        const minWidth = 300
        const minHeight = 200
        const safeWidth = Math.max(width, minWidth)
        const safeHeight = Math.max(height, minHeight)

        if (typeof window.resizeTo === 'function') {
          window.resizeTo(safeWidth, safeHeight)
          // Update state after a brief delay to allow resize to complete
          setTimeout(() => {
            setViewportSize({
              width: window.innerWidth,
              height: window.innerHeight
            })
          }, 100)
        } else {
          // If resizeTo is not available, just update the display
          setViewportSize({ width: safeWidth, height: safeHeight })
        }
      } catch (e) {
        console.warn('Could not resize window:', e)
        // Still update the display even if resize fails
        setViewportSize({ width, height })
      }
    } else {
      // Invalid input, revert to current size
      setEditingSize({
        width: viewportSize.width.toString(),
        height: viewportSize.height.toString()
      })
    }
    setIsEditing(false)
  }

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      handleResizeViewport()
    } else if (e.key === 'Escape') {
      setEditingSize({
        width: viewportSize.width.toString(),
        height: viewportSize.height.toString()
      })
      setIsEditing(false)
    }
  }

  const renderMatchInfoMenu = (match, matchData) => {
    if (!matchData) return null

    return (
      <MenuPopover
        open
        onClose={() => setMatchInfoMenuOpen?.(false)}
        anchorRef={matchChipRef}
        label={t('header.match')}
        role="dialog"
        align="center"
        closeLabel={t('common.close', 'Close')}
        panelProps={{ 'data-match-info-menu': '' }}
        className="min-w-[280px] gap-2 p-3 text-center text-stone-800"
        bodyClassName="flex flex-col gap-2 text-center"
      >
        {/* Match Number */}
        <MatchInfoConnectionLine offlineMode={offlineMode} connectionStatuses={connectionStatuses} queueStats={queueStats} t={t} />
        <div className="text-sm font-bold text-stone-900 tabular-nums">
          {t('header.match')} {(matchData.match.gameNumber || matchData.match.game_n) ? (matchData.match.gameNumber || matchData.match.game_n) : t('header.notSet')}
        </div>

        {/* Match ID - for debugging/support */}
        {matchId && (
          <div className="font-mono text-[10px] text-stone-500">
            ID: {matchId}
          </div>
        )}

        {/* Teams */}
        <div className="text-sm font-medium text-stone-700">
          {(matchData.homeTeam?.name && matchData.awayTeam?.name)
            ? `${matchData.homeTeam.name} - ${matchData.awayTeam.name}`
            : t('header.notSet')}
        </div>

        {/* Date and Time */}
        <div className="text-xs tabular-nums text-stone-500">
          {/* The kick-off in Zürich time, as setup and the schedule give it
              (it read UTC: 18:20 for a 19:20 game) */}
          {matchData.match.scheduledAt
            ? (dayTimeLabel(matchData.match.scheduledAt) || String(matchData.match.scheduledAt))
            : t('header.notSet')}
        </div>

        {/* PIN or TEST */}
        <div className={cn(
          'rounded-lg border px-3 py-1.5 text-sm font-semibold',
          matchData.match.test || (matchData.match.global === true && !matchData.match.gamePin)
            ? 'border-amber-200 bg-amber-50 text-[11px] uppercase tracking-[0.08em] text-amber-800'
            : 'border-stone-200 bg-stone-50 font-mono tracking-[0.3em] text-stone-900'
        )}>
          {matchData.match.global === true
            ? (matchData.match.gamePin || t('home.tool.global', 'Global'))
            : matchData.match.easy === true
            ? t('header.unofficial', 'Unofficial')
            : matchData.match.test ? t('header.test') : (matchData.match.gamePin || 'N/A')}
        </div>
      </MenuPopover>
    )
  }

  const renderMatchInfoButton = (match) => {
    // Hide button if no match exists or no valid match number (unless it's a test match)
    if (!match || (!match.test && match.global !== true && !match.gameNumber && !match.game_n)) return null

    const isTest = match?.test
    const isEasy = match?.easy === true
    const isGlobal = match?.global === true
    const matchNumber = match?.gameNumber || match?.game_n || 'N/A'
    // An easy match says it is unofficial (domain/easyMatch.js)
    const fullText = isGlobal
      ? t('home.match', 'Match')
      : isEasy
      ? t('header.easyMatch', 'Easy match · unofficial')
      : isTest ? t('header.testMatch') : t('header.matchNumber', { number: matchNumber })
    const buttonText = isCompactBar
      ? (isGlobal ? t('home.match', 'Match') : isEasy ? t('header.unofficial', 'Unofficial') : isTest ? t('header.test') : `#${matchNumber}`)
      : fullText

    // On a phone the chip gets the room the header leaves it (an alarm bell
    // and the tablet status take some): no arrow, and a label that ends in
    // "…" instead of spilling over its border onto the collapse button and
    // "?" (emulator 2026-10-14, 360 px with a tablet on)
    return (
      <div className={cn('relative flex h-8 w-auto items-center justify-center', isCompactBar ? 'min-w-0 gap-1' : 'gap-1.5')}>
        <span className={KIT_SCOPE}>
          <button
            ref={matchChipRef}
            type="button"
            data-match-info-menu
            aria-expanded={matchInfoMenuOpen}
            aria-label={isCompactBar ? fullText : undefined}
            title={isCompactBar ? fullText : undefined}
            onClick={(e) => {
              e.stopPropagation()
              // One header popup at a time: on a phone they overlap
              if (!matchInfoMenuOpen) setActionsMenuOpen(false)
              setMatchInfoMenuOpen(!matchInfoMenuOpen)
            }}
            className={cn(
              // a 44 px tap area around the 28 px chip (A5-F17)
              "relative inline-flex h-7 items-center justify-center gap-1 rounded-full border text-xs font-semibold tabular-nums transition-colors cursor-pointer before:absolute before:inset-x-0 before:-inset-y-2 before:content-['']",
              isCompactBar ? 'min-w-0 px-2' : 'min-w-[100px] px-3',
              FOCUS_RING,
              isTest
                ? 'border-amber-300 bg-amber-100 text-amber-800 hover:bg-amber-200/70'
                : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-100'
            )}
          >
            <span className={isCompactBar ? 'truncate' : undefined}>{buttonText}</span>
            {!isCompactBar && (
              <ChevronDown size={13} aria-hidden="true" className={cn('transition-transform', matchInfoMenuOpen && 'rotate-180')} />
            )}
          </button>
        </span>

        {/* Header collapse toggle button */}
        {collapsible && (
          <span className={KIT_SCOPE}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setIsCollapsed(!isCollapsed)
              }}
              className={cn(HEADER_BTN, 'h-7 w-7 shrink-0 px-0')}
              aria-label={isCollapsed ? t('header.showHeader') : t('header.hideHeader')}
              title={isCollapsed ? t('header.showHeader') : t('header.hideHeader')}
            >
              <ChevronUp size={15} aria-hidden="true" className={cn('transition-transform', isCollapsed && 'rotate-180')} />
            </button>
          </span>
        )}

        {/* Collapsible Match Info Menu - hide when header is collapsed */}
        {matchInfoMenuOpen && matchInfoData && !effectivelyCollapsed && renderMatchInfoMenu(match, matchInfoData)}
      </div>
    )
  }

  // One look for every row of the header menus (desktop and compact).
  // Global is for any country: no Swiss German (the German one, 'de', stays)
  const shownLanguages = hideAccount ? languages.filter(l => l.code !== 'de-CH') : languages
  const currentLanguage = languages.find(l => l.code === i18n.language)
  const CurrentFlag = currentLanguage ? currentLanguage.Flag : FlagGB
  const isCurrentScale = (scale) => userScaleOverride === scale || (userScaleOverride === null && scale === 1.0)

  const languageOptions = (
    <div className={MENU_NEST}>
      {shownLanguages.map((lang) => (
        <button
          type="button"
          key={lang.code}
          aria-pressed={i18n.language === lang.code}
          onClick={(e) => {
            e.stopPropagation()
            i18n.changeLanguage(lang.code)
            setLanguageMenuOpen(false)
          }}
          className={cn(MENU_SUBROW, i18n.language === lang.code && MENU_ROW_ON)}
        >
          <FlagBox><lang.Flag /></FlagBox>
          <span>{lang.label}</span>
        </button>
      ))}
    </div>
  )

  const scaleOptionsList = (
    <div className={MENU_NEST}>
      {scaleOptions.map((scale) => (
        <button
          type="button"
          key={scale}
          aria-pressed={isCurrentScale(scale)}
          onClick={(e) => {
            e.stopPropagation()
            setUserScaleOverride(scale === 1.0 ? null : scale)
            setScaleMenuOpen(false)
          }}
          className={cn(MENU_SUBROW, 'justify-center tabular-nums', isCurrentScale(scale) && MENU_ROW_ON)}
        >
          <span>{Math.round(scale * 100)}%{scale === 1.0 ? ` (${t('header.default', 'Default')})` : ''}</span>
        </button>
      ))}
    </div>
  )

  // Desktop app: closing the window only hides it to the tray (the tablets
  // stay connected), so quitting is a menu row that asks first
  // (utils/appLifecycle.js, src-tauri/src/lifecycle.rs). Android app: the same
  // question as its Back button, which a locked tablet does not show.
  const quitRow = (isDesktopScoretable() || isAndroidScorer()) && (
    <>
      <div className={MENU_SEP} />
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          setActionsMenuOpen(false)
          if (isAndroidScorer()) requestAndroidQuit()
          else requestDesktopQuit()
        }}
        className={MENU_ROW}
        data-testid="header-quit-app"
      >
        <span className={MENU_ICON}><Power size={15} /></span>
        <span>{t('appLifecycle.trayQuit', 'Quit OpenVolley…')}</span>
      </button>
    </>
  )

  // Home only, on a phone or tablet (the Android/iOS app, or a browser on
  // one): use this device as the referee or a bench dashboard (owner
  // 2026-11-10). Bundled in the app, so it opens offline there
  // (utils/scorerDashboards.js); the dashboard has a way back.
  // (App keeps showMatchSetup on after Home; without a match it is Home)
  const onHome = !matchId
  const dashboardRows = onHome && offerDashboards && (
    <>
      <div className={MENU_SEP} />
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          setActionsMenuOpen(false)
          openScorerDashboard('referee')
        }}
        className={MENU_ROW}
        data-testid="header-referee-dashboard"
      >
        <span className={MENU_ICON}><Whistle size={15} /></span>
        <span>{t('dashboards.referee', 'Referee dashboard')}</span>
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          setActionsMenuOpen(false)
          openScorerDashboard('bench')
        }}
        className={MENU_ROW}
        data-testid="header-bench-dashboard"
      >
        <span className={MENU_ICON}><Users size={15} /></span>
        <span>{t('dashboards.bench', 'Bench dashboard')}</span>
      </button>
      <div className={MENU_SEP} />
    </>
  )

  const helpButton = onToggleHelp && (
    <span className={KIT_SCOPE}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onToggleHelp()
        }}
        aria-pressed={helpPanelOpen}
        className={cn(HEADER_BTN, 'w-9 px-0 text-sm font-bold', helpPanelOpen && HEADER_BTN_ON)}
        title={t('contextHelp.helpButton', 'Help')}
        data-testid="header-help"
      >
        ?
      </button>
    </span>
  )

  // Fullscreen sits in the bar next to ? and the menu (one click, not a menu row)
  const fullscreenButton = (
    <span className={KIT_SCOPE}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          toggleFullscreen()
        }}
        aria-pressed={!!isFullscreen}
        className={cn(HEADER_BTN, 'w-9 px-0', isFullscreen && HEADER_BTN_ON)}
        aria-label={isFullscreen ? t('header.exitFullscreen') : t('header.fullscreen')}
        title={isFullscreen ? t('header.exitFullscreen') : t('header.fullscreen')}
      >
        {isFullscreen ? <Minimize size={16} aria-hidden="true" /> : <Maximize size={16} aria-hidden="true" />}
      </button>
    </span>
  )

  return (
    <div style={{ position: 'relative', zIndex: 1000 }}>
      <div
        ref={headerRef}
        data-diag="header"
        className={effectivelyCollapsed ? 'bg-white' : HEADER_BAR}
        style={{
          display: 'flex',
          height: effectivelyCollapsed ? '0px' : `${40 * scaleFactor}px`,
          minHeight: effectivelyCollapsed ? '0px' : `${40 * scaleFactor}px`,
          maxHeight: effectivelyCollapsed ? '0px' : `${40 * scaleFactor}px`,
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: effectivelyCollapsed ? '0' : `0 ${Math.round((isCompactBar ? 8 : 12) * scaleFactor)}px`,
          flexShrink: 0,
          gap: `${Math.round((isCompactBar ? 6 : 10) * scaleFactor)}px`,
          overflow: effectivelyCollapsed ? 'hidden' : 'visible',
          transition: headerTransition,
          fontSize: `${Math.round(14 * scaleFactor)}px`
        }}>
        {/* Left: Online/Offline Toggle + Connection Status. Wider than a
            phone, it and the right group share the room left and right of
            the match chip equally, so the chip sits in the middle of the bar
            and moves aside when a group needs more: centred over the bar, it
            covered the tablet status at 600-760 px (2026-10-15) */}
        <div style={{ flex: isCompactBar ? '0 0 auto' : '1 1 0', display: 'flex', alignItems: 'center', gap: isCompactBar ? '4px' : '8px' }}>
          {/* Online/Offline Toggle */}
          <span className={KIT_SCOPE}>
            <button
              type="button"
              role="switch"
              aria-checked={!offlineMode}
              onClick={() => setOfflineMode(!offlineMode)}
              data-connection-down={connectionDown ? '' : undefined}
              title={offlineMode ? t('header.switchToOnline') : connectionDown ? t('header.onlineButNoConnection') : t('header.switchToOffline')}
              // room to its right before the connection chip: a mis-tap there went offline (A5-F17)
              className={cn(HEADER_SWITCH, isCompactBar ? 'pl-1.5' : 'mr-2')}
            >
              <span className={isCompactBar ? 'sr-only' : undefined}>{offlineMode ? t('header.offline') : t('header.online')}</span>
              {/* Toggle Switch: emerald when online (no brand red on the scoreboard, R4).
                  The Wi-Fi icon in its thumb says what it switches: on a phone
                  its word is hidden and a bare switch top left said nothing
                  (owner, 2026-10-23). In the thumb, not beside it: beside it,
                  it cut the match chip to "#40..." at 360 px. */}
              <SwitchTrack
                checked={!offlineMode}
                className={offlineMode ? undefined : connectionDown ? 'bg-stone-300' : 'bg-emerald-500'}
                thumbIcon={offlineMode
                  ? <WifiOff size={11} strokeWidth={2.75} aria-hidden="true" data-testid="header-online-icon" className="text-stone-400" />
                  : <Wifi size={11} strokeWidth={2.75} aria-hidden="true" data-testid="header-online-icon" className={connectionDown ? 'text-stone-400' : 'text-emerald-600'} />}
              />
            </button>
          </span>

          {/* Connection Status - only show in online mode */}
          {!offlineMode && (
            <ConnectionStatus
              connectionStatuses={connectionStatuses}
              connectionDebugInfo={connectionDebugInfo}
              queueStats={queueStats}
              onRetryErrors={onRetryErrors}
              position="left"
              size="normal"
              compact={isCompactBar}
            />
          )}

          {/* Alarm Bell Button - visible if alarm is enabled and match is active */}
          {alarmEnabled && onTriggerAlarm && matchId && (
            <span className={KIT_SCOPE}>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onTriggerAlarm()
                }}
                aria-label={t('header.alarmBellNotify')}
                title={t('header.alarmBellNotify')}
                className={cn(HEADER_BTN, HEADER_BTN_ON, 'w-9 px-0')}
              >
                <BellIcon size={14} />
              </button>
            </span>
          )}

          {/* Dashboard Server Indicator */}
          {dashboardServer?.enabled && (
            <div ref={dashboardButtonRef} style={{ position: 'relative' }}>
              <span className={KIT_SCOPE}>
                <button
                  type="button"
                  onClick={openDashboardMenu}
                  aria-expanded={dashboardMenuOpen}
                  title={`${dashboardServer.dashboardCount || 0} dashboard(s) connected${dashboardServer.refereePin ? ` | PIN: ${dashboardServer.refereePin}` : ''}`}
                  className={cn(STATUS_PILL, FOCUS_RING, dashboardServer.dashboardCount > 0 ? STATUS_TONES.ok.pill : STATUS_TONES.info.pill)}
                >
                  <SatelliteDishIcon size={12} />
                  {dashboardServer.dashboardCount > 0 ? (
                    <span className="tabular-nums">{dashboardServer.dashboardCount}</span>
                  ) : (
                    <span>{t('header.connectDevices')}</span>
                  )}
                  {dashboardServer.refereePin && dashboardServer.dashboardCount > 0 && (
                    <span className="rounded bg-stone-100 px-1.5 py-px font-mono text-[10px] tracking-[0.15em] text-stone-700">
                      {dashboardServer.refereePin}
                    </span>
                  )}
                  <ChevronDown size={12} aria-hidden="true" className={cn('transition-transform', dashboardMenuOpen && 'rotate-180')} />
                </button>
              </span>

              {/* Dashboard Connection Info Dropdown */}
              {dashboardMenuOpen && (
                <MenuPopover
                  open
                  onClose={() => setDashboardMenuOpen(false)}
                  anchorRef={dashboardButtonRef}
                  label={t('header.dashboardConnectionInfo')}
                  role="dialog"
                  align="start"
                  closeLabel={t('common.close', 'Close')}
                  className="w-[280px] p-3 text-stone-800"
                  bodyClassName="space-y-3 text-sm"
                >
                  <div className="menu-own-title border-b border-stone-100 pb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-stone-500">
                    {t('header.dashboardConnectionInfo')}
                  </div>

                  {/* Server Status */}
                  <div className="flex items-center gap-2">
                    <span className={cn('inline-block h-2 w-2 rounded-full', dashboardServer.serverRunning ? 'bg-emerald-500' : 'bg-red-500')}></span>
                    <span className="text-xs font-semibold text-stone-800">
                      {dashboardServer.serverRunning ? t('header.serverRunning') : t('header.serverNotRunning')}
                    </span>
                  </div>

                  {/* IP Address - Prominent Display */}
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-center">
                    <div className="mb-1 text-[11px] text-stone-500">
                      {t('header.connectDevicesToIp')}
                    </div>
                    <div className="font-mono text-base font-semibold text-emerald-800">
                      {dashboardServer.serverIP || t('header.notAvailable')}
                      {dashboardServer.serverPort && dashboardServer.serverPort !== 80 && dashboardServer.serverPort !== 443 && (
                        <span className="text-stone-500">:{dashboardServer.serverPort}</span>
                      )}
                    </div>
                  </div>

                  {/* Connection URLs */}
                  {dashboardServer.serverIP && (
                    <div className="rounded-lg border border-stone-200 bg-stone-50 p-2.5">
                      <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                        {t('header.dashboardUrls')}
                      </div>
                      <div className="flex flex-col gap-1.5 font-mono text-[11px] text-stone-700">
                        {dashboardServer.connectionUrl && (
                          <div className="break-all">
                            <span className="mr-1 text-stone-500">{t('header.referee')}:</span>
                            <span>{dashboardServer.connectionUrl}/referee</span>
                          </div>
                        )}
                        {dashboardServer.connectionUrl && (
                          <div className="break-all">
                            <span className="mr-1 text-stone-500">{t('header.bench')}:</span>
                            <span>{dashboardServer.connectionUrl}/bench</span>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Connected Dashboards Count */}
                  <div className="rounded-lg border border-stone-200 bg-stone-50 p-2.5">
                    <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                      {t('header.connectedDevices')}
                    </div>
                    <div className="flex gap-4 text-xs text-stone-700">
                      <div>
                        <span className="text-stone-500">{t('header.total')}: </span>
                        <span className="font-semibold tabular-nums">{dashboardServer.dashboardCount || 0}</span>
                      </div>
                      <div>
                        <span className="text-stone-500">{t('header.referees')}: </span>
                        <span className="font-semibold tabular-nums">{dashboardServer.refereeCount || 0}</span>
                      </div>
                      <div>
                        <span className="text-stone-500">{t('header.bench')}: </span>
                        <span className="font-semibold tabular-nums">{dashboardServer.benchCount || 0}</span>
                      </div>
                    </div>
                  </div>

                  {/* PIN */}
                  {dashboardServer.refereePin && (
                    <div className="rounded-lg border border-stone-200 bg-stone-50 p-2.5">
                      <div className="mb-1 text-[11px] text-stone-500">{t('header.matchPin')}</div>
                      <div className="font-mono text-lg font-semibold tracking-[0.3em] text-stone-900">
                        {dashboardServer.refereePin}
                      </div>
                    </div>
                  )}

                  {/* More Options Button */}
                  <button
                    type="button"
                    onClick={() => {
                      setDashboardMenuOpen(false)
                      dashboardServer.onOpenOptions?.()
                    }}
                    className={cn('inline-flex h-10 w-full items-center justify-center rounded-lg border border-stone-300 bg-white px-4 text-sm font-medium tracking-normal text-stone-700 hover:bg-stone-50 transition-colors cursor-pointer', FOCUS_RING)}
                  >
                    {t('header.moreOptions')}
                  </button>
                </MenuPopover>
              )}
            </div>
          )}

          {/* Tablet Status Indicator */}
          {(tabletMatch !== undefined ? tabletMatch : currentMatch) && <TabletStatusIndicator match={tabletMatch !== undefined ? tabletMatch : currentMatch} compact={isCompactBar} />}
        </div>

        {/* Center: Collapsible Match Info Menu, between the two equal groups */}
        {/* Only show when match has a gamePin set OR is a test match */}
        {!effectivelyCollapsed && (((showMatchSetup || matchId) && currentMatch && (currentMatch.gamePin || currentMatch.test || currentMatch.global === true)) || (!matchId && matchStatus && (currentOfficialMatch || currentTestMatch) && ((currentOfficialMatch || currentTestMatch)?.gamePin || (currentOfficialMatch || currentTestMatch)?.test || (currentOfficialMatch || currentTestMatch)?.global === true))) ? (
          <div style={{
            // In the row, between the two groups: centred over the bar it
            // covered the connection status on a phone and the tablet status
            // at 600-760 px. On a phone its label shrinks to fit.
            position: 'relative',
            flex: isCompactBar ? '0 1 auto' : '0 0 auto',
            minWidth: 0,
            zIndex: 101
          }}>
            {(showMatchSetup || matchId) && currentMatch ? (
              renderMatchInfoButton(currentMatch)
            ) : (
              renderMatchInfoButton(currentOfficialMatch || currentTestMatch)
            )}
          </div>
        ) : null}

        {/* Right: Home Button, Version and Fullscreen */}
        <div ref={rightGroupRef} style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: isCompactBar ? '6px' : 'clamp(8px, 1.5vw, 12px)',
          flex: isCompactBar ? '0 0 auto' : '1 1 0',
          alignSelf: 'stretch',
          position: 'relative'
        }}>
          {/* date and time on every page (owner 30.12.2026); the scoring
              screen has them in its own toolbar, except on a phone. Up to a
              small tablet (960 px) the time is under the date: beside it, it ran
              into the match chip */}
          {(isCompactBar || currentPage !== 'scoreboard') && (
            <span className={cn('toolbar-clock shrink-0 text-stone-500', isCompactBar || isCompactMode ? 'text-[10px] leading-tight' : 'text-xs')}>
              <ClockButton data-testid="header-clock" data-stacked={isCompactBar || isCompactMode || undefined} data-tight={clockTight || undefined}><ToolbarClock date={!clockTight} /></ClockButton>
            </span>
          )}

          {/* Compact Mode: Collapsible Actions Menu */}
          {isCompactMode ? (
            <>
              {/* Help Button */}
              {helpButton}

              {/* User Button - hidden in offline mode */}
              {!offlineMode && <UserButton inMatch={!!matchId} compact={isCompactBar} />}

              <div ref={actionsMenuRef} style={{ position: 'relative' }}>
                <span className={KIT_SCOPE}>
                  <button
                    type="button"
                    aria-expanded={actionsMenuOpen}
                    onClick={(e) => {
                      e.stopPropagation()
                      if (!actionsMenuOpen) setMatchInfoMenuOpen?.(false)
                      setActionsMenuOpen(!actionsMenuOpen)
                    }}
                    className={cn(HEADER_BTN, isCompactBar && 'w-9 px-0', actionsMenuOpen && HEADER_BTN_ON)}
                    aria-label={isCompactBar ? t('header.menu', 'Menu') : undefined}
                    title={isCompactBar ? t('header.menu', 'Menu') : undefined}
                  >
                    {isCompactBar ? (
                      actionsMenuOpen ? <X size={16} aria-hidden="true" /> : <Menu size={16} aria-hidden="true" />
                    ) : (
                      // The menu, named as one: it said "Fullscreen" (or "Exit"),
                      // so a tap on "Fullscreen" opened a menu instead (owner's
                      // tablet, 16.11.2026). Fullscreen is the menu's first row.
                      <>
                        <Menu size={14} aria-hidden="true" />
                        <span>{t('header.menu', 'Menu')}</span>
                        <ChevronDown size={12} aria-hidden="true" className={cn('transition-transform', actionsMenuOpen && 'rotate-180')} />
                      </>
                    )}
                  </button>
                </span>

                {/* Expanded Actions Menu */}
                {actionsMenuOpen && (
                  <MenuPopover
                    open
                    onClose={() => setActionsMenuOpen(false)}
                    anchorRef={actionsMenuRef}
                    label={t('header.menu', 'Menu')}
                    role="group"
                    align="end"
                    closeLabel={t('common.close', 'Close')}
                    className="min-w-[220px]"
                  >
                    {/* Fullscreen Action */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleFullscreen()
                        setActionsMenuOpen(false)
                      }}
                      className={MENU_ROW}
                    >
                      <span className={MENU_ICON}>{isFullscreen ? <Minimize size={15} /> : <Maximize size={15} />}</span>
                      <span>{isFullscreen ? t('header.exitFullscreen') : t('header.fullscreen')}</span>
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setLanTabletsOpen(true)
                        setActionsMenuOpen(false)
                      }}
                      className={MENU_ROW}
                      data-testid="header-connect-tablets"
                    >
                      <span className={MENU_ICON}><Tablet size={15} /></span>
                      <span>{t('connectTablets.title', 'Connect tablets')}</span>
                    </button>

                    {dashboardRows}

                    {/* Version (about) */}
                    <div className={cn(MENU_ROW, 'cursor-default text-stone-500 hover:bg-transparent')} data-testid="header-version">
                      <span className={MENU_ICON}><ClipboardIcon size={14} /></span>
                      <span className="flex-1 tabular-nums">{t('header.versionLabel', 'Version {{version}}', { version: currentVersion })}</span>
                    </div>

                    {/* Language Selector Action */}
                    <button
                      type="button"
                      aria-expanded={languageMenuOpen}
                      onClick={(e) => {
                        e.stopPropagation()
                        setLanguageMenuOpen(!languageMenuOpen)
                      }}
                      className={cn(MENU_ROW, languageMenuOpen && 'bg-stone-100')}
                    >
                      <span className={MENU_ICON}><CurrentFlag /></span>
                      <span>{currentLanguage?.label || 'EN'}</span>
                    </button>

                    {/* Language Options - nested dropdown */}
                    {languageMenuOpen && languageOptions}

                    {/* Display Scale Selector - Compact Mode */}
                    <button
                      type="button"
                      aria-expanded={scaleMenuOpen}
                      onClick={(e) => {
                        e.stopPropagation()
                        setScaleMenuOpen(!scaleMenuOpen)
                      }}
                      className={cn(MENU_ROW, scaleMenuOpen && 'bg-stone-100')}
                    >
                      <span className={MENU_ICON}><ZoomInIcon size={14} /></span>
                      <span className="flex-1">{t('header.scale', 'Scale')}</span>
                      <span className={MENU_COUNT}>{Math.round(scaleFactor * 100)}%</span>
                    </button>

                    {/* Scale Options - nested dropdown (Compact) */}
                    {scaleMenuOpen && scaleOptionsList}

                    {/* Home Action - only show when not on home screen */}
                    {matchId && onOpenSetup && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          onOpenSetup()
                          setActionsMenuOpen(false)
                        }}
                        className={MENU_ROW}
                      >
                        <span className={MENU_ICON}><HomeIcon size={14} /></span>
                        <span>{t('common.home')}</span>
                      </button>
                    )}

                    {quitRow}
                  </MenuPopover>
                )}
              </div>
            </>
          ) : (
            /* Desktop Mode: Unified hamburger menu + Fullscreen button */
            <>
              {/* Viewport Size Display - Editable (hidden by default) */}
              {showViewportSize && (
                <div className="flex items-center gap-1 whitespace-nowrap text-xs tabular-nums text-stone-500">
                  {isEditing ? (
                    <>
                      <input
                        type="number"
                        aria-label={t('header.viewportWidth', 'Viewport width')}
                        value={editingSize.width}
                        onChange={(e) => setEditingSize({ ...editingSize, width: e.target.value })}
                        onKeyDown={handleKeyDown}
                        onBlur={handleResizeViewport}
                        autoFocus
                        className="h-7 w-[60px] rounded-md border border-stone-300 bg-white px-1 text-center text-xs text-stone-800 focus:outline-none focus:ring-2 focus:ring-red-500"
                      />
                      <span>×</span>
                      <input
                        type="number"
                        aria-label={t('header.viewportHeight', 'Viewport height')}
                        value={editingSize.height}
                        onChange={(e) => setEditingSize({ ...editingSize, height: e.target.value })}
                        onKeyDown={handleKeyDown}
                        onBlur={handleResizeViewport}
                        className="h-7 w-[60px] rounded-md border border-stone-300 bg-white px-1 text-center text-xs text-stone-800 focus:outline-none focus:ring-2 focus:ring-red-500"
                      />
                    </>
                  ) : (
                    <span
                      onClick={() => {
                        setEditingSize({
                          width: viewportSize.width.toString(),
                          height: viewportSize.height.toString()
                        })
                        setIsEditing(true)
                      }}
                      className="cursor-pointer rounded px-1 py-0.5 transition-colors hover:bg-stone-100 hover:text-stone-800"
                      title={t('header.clickToEditViewport')}
                    >
                      {viewportSize.width} × {viewportSize.height}
                    </span>
                  )}
                </div>
              )}

              {/* Help Button */}
              {helpButton}

              {fullscreenButton}

              {/* Unified Menu Button (hamburger) */}
              <div ref={actionsMenuRef} style={{ position: 'relative' }}>
                <button
                  type="button"
                  aria-expanded={actionsMenuOpen}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (!actionsMenuOpen) setMatchInfoMenuOpen?.(false)
                    setActionsMenuOpen(!actionsMenuOpen)
                    setLanguageMenuOpen(false)
                    setScaleMenuOpen(false)
                  }}
                  className={cn(HEADER_BTN, 'w-9 px-0', actionsMenuOpen && HEADER_BTN_ON)}
                  aria-label={t('header.menu', 'Menu')}
                  title={t('header.menu', 'Menu')}
                >
                  {actionsMenuOpen ? <X size={16} aria-hidden="true" /> : <Menu size={16} aria-hidden="true" />}
                </button>

                {/* Unified Actions Menu */}
                {/* Stays mounted while closed (hidden): the account dialogs opened from
                    it (login, profile, my matches) belong to its UserButton. */}
                  <MenuPopover
                    open={actionsMenuOpen}
                    keepMounted
                    onClose={() => setActionsMenuOpen(false)}
                    anchorRef={actionsMenuRef}
                    label={t('header.menu', 'Menu')}
                    role="group"
                    align="end"
                    closeLabel={t('common.close', 'Close')}
                    className="min-w-[240px]"
                  >
                    {/* Home Action - only show when not on home screen */}
                    {matchId && onOpenSetup && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          onOpenSetup()
                          setActionsMenuOpen(false)
                        }}
                        className={MENU_ROW}
                      >
                        <span className={MENU_ICON}><HomeIcon size={14} /></span>
                        <span>{t('common.home')}</span>
                      </button>
                    )}

                    {/* Login / account rows - hidden in offline mode. Inline, not a
                        nested dropdown: the panel's scroll box clipped it. */}
                    {!offlineMode && !hideAccount && (
                      <UserButton inline inMatch={!!matchId} onAction={() => setActionsMenuOpen(false)} />
                    )}

                    {/* Divider */}
                    <div className={MENU_SEP} />

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setLanTabletsOpen(true)
                        setActionsMenuOpen(false)
                      }}
                      className={MENU_ROW}
                      data-testid="header-connect-tablets"
                    >
                      <span className={MENU_ICON}><Tablet size={15} /></span>
                      <span>{t('connectTablets.title', 'Connect tablets')}</span>
                    </button>

                    {dashboardRows}

                    {/* Language Selector */}
                    <button
                      type="button"
                      aria-expanded={languageMenuOpen}
                      onClick={(e) => {
                        e.stopPropagation()
                        setLanguageMenuOpen(!languageMenuOpen)
                      }}
                      className={cn(MENU_ROW, languageMenuOpen && 'bg-stone-100')}
                    >
                      <span className={MENU_ICON}><CurrentFlag /></span>
                      <span className="flex-1">{t('header.language', 'Language')}</span>
                      <ChevronDown size={14} aria-hidden="true" className={cn('text-stone-400 transition-transform', languageMenuOpen && 'rotate-180')} />
                    </button>

                    {/* Language Options - nested */}
                    {languageMenuOpen && languageOptions}

                    {/* Display Scale Selector */}
                    <button
                      type="button"
                      aria-expanded={scaleMenuOpen}
                      onClick={(e) => {
                        e.stopPropagation()
                        setScaleMenuOpen(!scaleMenuOpen)
                      }}
                      className={cn(MENU_ROW, scaleMenuOpen && 'bg-stone-100')}
                    >
                      <span className={MENU_ICON}><ZoomInIcon size={14} /></span>
                      <span className="flex-1">{t('header.scale', 'Scale')}</span>
                      <span className={MENU_COUNT}>{Math.round(scaleFactor * 100)}%</span>
                      <ChevronDown size={14} aria-hidden="true" className={cn('text-stone-400 transition-transform', scaleMenuOpen && 'rotate-180')} />
                    </button>

                    {/* Scale Options - nested */}
                    {scaleMenuOpen && scaleOptionsList}

                    {/* Version (about) */}
                    <div className={cn(MENU_ROW, 'cursor-default text-stone-500 hover:bg-transparent')} data-testid="header-version">
                      <span className={MENU_ICON}><ClipboardIcon size={14} /></span>
                      <span className="flex-1 tabular-nums">{t('header.versionLabel', 'Version {{version}}', { version: currentVersion })}</span>
                    </div>

                    {quitRow}
                  </MenuPopover>

              </div>
            </>
          )}
        </div>

      </div>
      {lanTabletsOpen && <ConnectTabletsModal open onClose={() => setLanTabletsOpen(false)} match={currentMatch || null} />}
      {/* Show thin expand bar when header is collapsed. It stays 16px high
          (the phone layout counts on it), but over the phone scoring screen
          its middle takes taps 48px down, over the screen's title (no
          button there): the bar alone was too small a target on a phone
          (2026-10-20). Elsewhere the toolbar below has buttons there. Its
          width stays clear of the phone header's Undo and Menu buttons
          (2 x 44px + gaps, 106px from the right edge): 100% - 224px keeps
          a 6px gap on a 320-360px phone, where 40% alone covered Undo. */}
      {effectivelyCollapsed && (
        <span className={KIT_SCOPE}>
          <button
            type="button"
            onClick={() => setIsCollapsed(false)}
            aria-label={t('header.showHeader')}
            title={t('header.showHeader')}
            className={cn('relative flex h-4 w-full cursor-pointer items-center justify-center overflow-visible border-0 border-b border-stone-200/70 bg-white p-0 text-stone-400 transition-colors hover:bg-stone-100', FOCUS_RING_INSET)}
          >
            <ChevronDown size={14} aria-hidden="true" />
            {startCollapsed && <span aria-hidden="true" data-testid="header-expand-target" className="absolute left-1/2 top-0 h-12 w-[min(40%,calc(100%_-_224px),200px)] -translate-x-1/2" />}
          </button>
        </span>
      )}
    </div>
  )
}
