import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, CloudOff, Download, Gauge, Loader2, X } from 'lucide-react'
import { cn, FOCUS_RING } from '../ui'
import { internetNumbers } from '../utils/internetCheck'

// All services shown to the user, each with its row from the dialog's first
// frame: a service whose check has not answered yet reads 'Connecting'. The
// list used to start with Database and Cloud sync only and add API, Server,
// WebSocket and Scoreboard as each check answered 'connected' (App's
// checkConnectionStatuses runs after the first render), so a 2-row dialog grew
// to 6 rows half a second to a second later and read as a second dialog
// (owner 27.11.2026).
const DISPLAY_KEYS = ['db', 'supabase', 'api', 'server', 'websocket', 'scoreboard']

// The fallback services: the app needs the database and one sync path (cloud
// or relay, primaryOk below), so one of these not reached is no issue of its
// own. It reads quiet (a dash, stone text), never a red cross; before it was
// left out of the list.
const FALLBACK_KEYS = new Set(['api', 'server', 'websocket', 'scoreboard'])

const isPending = (status) => !status || status === 'unknown' || status === 'connecting'

// The "Internet" row (App: useInternetCheck, utils/internetCheck.js): the
// connection to the OpenVolley server, measured once per opening, shown with
// its numbers. Fine when good or not measured here (no cloud on this page);
// slow or offline keeps the heading neutral, as a fallback service not
// reached does.
const isInternetFine = (status) => status === 'good' || status === 'not_checked'

// The "Version" row (hooks/useStartupVersion, useServiceWorker
// checkVersionAtStart): checking holds the heading as a service does;
// updating holds the countdown, the reload into the new build comes next
const NEW_VERSION = new Set(['updating', 'later', 'available', 'restart'])

const AUTO_DISMISS_SECONDS = 5

const isStatusOk = (status) => {
  return status === 'connected' ||
    status === 'live' ||
    status === 'scheduled' ||
    status === 'synced' ||
    status === 'syncing' ||
    status === 'test_mode' ||
    status === 'not_applicable' ||
    status === 'not_available' ||
    status === 'not_configured' ||
    status === 'no_match'
}

export default function StartupConnectivityModal({
  open,
  connectionStatuses = {},
  // The internet measurement (useInternetCheck); its row is shown when given
  internet = null,
  // The version check (useStartupVersion); its row is shown when given
  version = null,
  onDismiss,
  onGoOffline
}) {
  const { t, i18n } = useTranslation()
  const hasAutoDismissed = useRef(false)
  // True only while a countdown interval runs, so a stale 0 left from an
  // earlier opening can never dismiss a reopened modal at once.
  const counting = useRef(false)
  const [countdown, setCountdown] = useState(AUTO_DISMISS_SECONDS)

  // Reset on every open/close: the component stays mounted while closed, so
  // the countdown must not keep its 0 into the next opening.
  useEffect(() => {
    if (open) hasAutoDismissed.current = false
    setCountdown(AUTO_DISMISS_SECONDS)
  }, [open])

  // App is ready when DB works AND at least one sync path works (cloud backend OR WebSocket).
  // The status key is still called 'supabase'; it is the OpenVolley backend now.
  const dbOk = isStatusOk(connectionStatuses.db)
  const supabaseOk = isStatusOk(connectionStatuses.supabase)
  const websocketOk = connectionStatuses.websocket === 'connected'
  const primaryOk = dbOk && (supabaseOk || websocketOk)

  const coreChecked = ['db', 'supabase', 'websocket'].every(key =>
    connectionStatuses[key] !== 'unknown' && connectionStatuses[key] !== 'connecting'
  )
  const hasErrors = coreChecked && !primaryOk
  // Scoring needs only the local database: once the checks are done it can go
  // on, synced or not (the queue keeps retrying, the header shows 'Offline').
  // Only a synced start closes by itself; online with both sync paths down the
  // scorer chooses (Dismiss or Go Offline), as before.
  const canContinue = primaryOk || (hasErrors && dbOk)

  // Every row has answered. Until then the heading reads 'Connecting...' and
  // no countdown runs: the heading said 'All services connected!' (and the
  // 5 s countdown ran) as soon as the database and the cloud answered, over
  // rows still reading 'Connecting'. Dismiss is offered as soon as the sync
  // works (canContinue), only the countdown waits.
  // The internet row, when shown, answers within ~2.5 s (measureInternet's
  // budget; the hook's watchdog on top), so it holds the countdown no longer.
  const internetStatus = internet ? (internet.status || 'unknown') : null
  const allAnswered = DISPLAY_KEYS.every(key => !isPending(connectionStatuses[key])) &&
    (!internet || !isPending(internetStatus)) && version?.status !== 'checking'
  const allFine = DISPLAY_KEYS.every(key => isStatusOk(connectionStatuses[key])) &&
    (!internet || isInternetFine(internetStatus))
  const settledOk = primaryOk && allAnswered && version?.status !== 'updating'

  // Reloaded without network: nothing to wait for, resume silently. The header's
  // connection indicator shows 'Offline'; offline mode is NOT switched on (that
  // would persist and hide this check and the sign-in banner on later loads).
  const [browserOffline, setBrowserOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false)
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const update = () => setBrowserOffline(navigator.onLine === false)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])
  useEffect(() => {
    if (open && browserOffline && !hasAutoDismissed.current) {
      hasAutoDismissed.current = true
      onDismiss?.()
    }
  }, [open, browserOffline, onDismiss])

  // Countdown once the sync works and every row has answered. The updater only counts down: calling
  // onDismiss (a parent setState) from inside it would update App while this
  // component renders. The effect below dismisses when it reaches 0.
  useEffect(() => {
    if (!open || !settledOk || hasAutoDismissed.current) return

    setCountdown(AUTO_DISMISS_SECONDS)

    const interval = setInterval(() => {
      counting.current = true
      setCountdown(prev => (prev <= 1 ? 0 : prev - 1))
    }, 1000)

    return () => {
      counting.current = false
      clearInterval(interval)
    }
  }, [open, settledOk])

  // Auto-dismiss when the countdown reaches 0 (once per opening)
  useEffect(() => {
    if (open && settledOk && counting.current && countdown === 0 && !hasAutoDismissed.current) {
      hasAutoDismissed.current = true
      onDismiss?.()
    }
  }, [open, settledOk, countdown, onDismiss])

  if (!open || browserOffline) return null

  const labelMap = {
    api: t('connectionStatus.api', 'API'),
    server: t('connectionStatus.server', 'Server'),
    websocket: t('connectionStatus.webSocket', 'WebSocket'),
    scoreboard: t('connectionStatus.scoreboard', 'Scoreboard'),
    db: t('connectionStatus.database', 'Database'),
    supabase: t('connectionStatus.cloud', 'Cloud sync')
  }


  const getStatusIcon = (status, key) => {
    if (isPending(status)) {
      return <Loader2 size={18} className="animate-spin text-stone-400" aria-hidden="true" />
    }
    // Offline is a normal state in a hall without internet, not an error
    if (status === 'offline') {
      return <CloudOff size={18} className="text-stone-500" aria-hidden="true" />
    }
    const dash = <span className="text-base leading-none text-stone-500" aria-hidden="true">–</span>
    if (status === 'not_available' || status === 'not_configured') return dash
    if (isStatusOk(status)) {
      return <Check size={18} strokeWidth={2.5} className="text-green-600" aria-hidden="true" />
    }
    if (FALLBACK_KEYS.has(key)) return dash
    return <X size={18} strokeWidth={2.5} className="text-red-600" aria-hidden="true" />
  }

  const getStatusText = (status) => {
    if (isPending(status)) return t('connectionStatus.connecting', 'Connecting')
    if (status === 'connected' || status === 'synced' || status === 'syncing' || status === 'live') return t('connectionStatus.connected', 'Connected')
    if (status === 'not_available') return t('connectionStatus.naStatic', 'N/A (static)')
    if (status === 'not_configured') return t('connectionStatus.notConfigured', 'Not configured')
    if (status === 'disconnected') return t('connectionStatus.disconnected', 'Disconnected')
    if (status === 'error') return t('connectionStatus.error', 'Error')
    if (status === 'offline') return t('connectionStatus.offline', 'Offline')
    if (status === 'auth_required') return t('connectionStatus.signInToSync', 'Sign in to sync')
    return t('connectionStatus.unknown', 'Unknown')
  }

  const getTextClass = (status, key) => {
    if (isPending(status)) return 'text-stone-500'
    if (status === 'not_available' || status === 'not_configured' || status === 'offline') return 'text-stone-500'
    if (isStatusOk(status)) return 'text-green-700'
    if (FALLBACK_KEYS.has(key)) return 'text-stone-500'
    return 'text-red-700'
  }

  const getInternetIcon = (status) => {
    if (isPending(status)) return <Loader2 size={18} className="animate-spin text-stone-400" aria-hidden="true" />
    if (status === 'good') return <Check size={18} strokeWidth={2.5} className="text-green-600" aria-hidden="true" />
    if (status === 'slow') return <Gauge size={18} strokeWidth={2.25} className="text-amber-600" aria-hidden="true" />
    if (status === 'offline') return <CloudOff size={18} className="text-stone-500" aria-hidden="true" />
    return <span className="text-base leading-none text-stone-500" aria-hidden="true">–</span>
  }

  const getInternetText = (status) => {
    if (isPending(status)) return t('connectionStatus.internetMeasuring', 'Measuring')
    if (status === 'good') return t('connectionStatus.internetGood', 'Good')
    if (status === 'slow') return t('connectionStatus.internetSlow', 'Slow')
    if (status === 'offline') return t('connectionStatus.offline', 'Offline')
    return t('connectionStatus.notMeasured', 'Not measured')
  }

  const getInternetTextClass = (status) => {
    if (status === 'good') return 'text-green-700'
    if (status === 'slow') return 'text-amber-700'
    return 'text-stone-500'
  }

  const internetShownNumbers = internet && !isPending(internetStatus) ? internetNumbers(internet, t, i18n?.language) : ''

  const getVersionIcon = (status) => {
    if (status === 'checking' || status === 'updating') return <Loader2 size={18} className="animate-spin text-stone-400" aria-hidden="true" />
    if (status === 'current') return <Check size={18} strokeWidth={2.5} className="text-green-600" aria-hidden="true" />
    if (NEW_VERSION.has(status)) return <Download size={18} strokeWidth={2.25} className="text-sky-600" aria-hidden="true" />
    if (status === 'offline') return <CloudOff size={18} className="text-stone-500" aria-hidden="true" />
    return <span className="text-base leading-none text-stone-500" aria-hidden="true">–</span>
  }

  // Without the new build's number (version.json not read): the update's plain words
  const getVersionText = ({ status, version: v }) => {
    if (status === 'checking') return t('connectionStatus.versionChecking', 'Checking')
    if (status === 'current') return t('connectionStatus.versionCurrent', { version: v, defaultValue: 'Up to date · {{version}}' })
    if (status === 'updating') return v ? t('connectionStatus.versionUpdating', { version: v, defaultValue: 'New version {{version}}: updating…' }) : t('update.reloading', 'Updating OpenVolley…')
    if (status === 'later') return v ? t('connectionStatus.versionLater', { version: v, defaultValue: 'New version {{version}}: after the match' }) : t('options.updateAvailable', 'Update available!')
    if (status === 'available') return v ? t('connectionStatus.versionAvailable', { version: v, defaultValue: 'New version {{version}} available' }) : t('options.updateAvailable', 'Update available!')
    if (status === 'restart') return t('update.restartToFinish', { version: v, defaultValue: 'Restart to finish the update to {{version}}' })
    if (status === 'offline') return t('connectionStatus.versionOffline', 'Could not check (offline)')
    if (status === 'error') return t('connectionStatus.versionError', 'Could not check')
    return v || '' // the apps: their version
  }

  const versionTextClass = version?.status === 'current' ? 'text-green-700' : NEW_VERSION.has(version?.status) ? 'text-sky-700' : 'text-stone-500'

  // data-startup-check: a tap in here is no work on the app, the update at
  // start goes on (useServiceWorker checkVersionAtStart)
  // Everything fine: this notice only counts down and goes by itself. Then it
  // has no backdrop and lets taps through, so a tap meant for the screen below
  // is not lost to it (A5-F20).
  const selfClosing = settledOk
  return (
    <div
      data-startup-check=""
      data-self-closing={selfClosing ? '' : undefined}
      className={`ov-kit fixed inset-0 flex items-center justify-center p-4 ${selfClosing ? '' : 'bg-stone-900/50 backdrop-blur-sm'}`}
      style={{ zIndex: 2000, pointerEvents: selfClosing ? 'none' : 'auto' }}
      onClick={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
    >
      {/* max-h + scroll: all the rows from the start, so a phone held
          sideways (390 px high) still reaches the buttons */}
      {/* the card itself always takes taps: only the area around it lets them through,
          else a tap on Dismiss landed on the button under it (Support & feedback) */}
      <div role="dialog" aria-modal="true" aria-labelledby="startup-connectivity-title" className="max-h-[85vh] w-full max-w-sm overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl" style={{ pointerEvents: 'auto' }}>
        <h3 id="startup-connectivity-title" className="mb-3 text-center text-lg font-bold text-stone-900">
          {/* From the rows: 'Connecting...' while one has not answered; then
              'All services connected!' only when every row is fine, 'Connected
              via local server' when the relay carries the sync without the
              cloud, and the plain 'Connection status' for any other result (a
              fallback service not reached, no sync path: the note below says
              which) */}
          {!allAnswered
            ? t('startupConnectivity.connecting', 'Connecting...')
            : primaryOk && allFine
              ? t('startupConnectivity.allConnected', 'All services connected!')
              : primaryOk && !supabaseOk
                ? t('startupConnectivity.connectedViaServer', 'Connected via local server')
                : t('connectionStatus.title', 'Connection status')}
        </h3>

        <div className="divide-y divide-stone-100">
          {DISPLAY_KEYS.map((key) => {
            const status = connectionStatuses[key] || 'unknown'
            return (
              <div
                key={key}
                data-service={key}
                data-status={status}
                className={cn('flex min-h-10 items-center gap-3 py-2 transition-opacity', status === 'unknown' && 'opacity-70')}
              >
                <div className="flex w-6 shrink-0 justify-center">
                  {getStatusIcon(status, key)}
                </div>
                <span className="min-w-[90px] text-sm font-semibold text-stone-900">
                  {labelMap[key] || key}
                </span>
                <span className={cn('ml-auto text-xs font-medium', getTextClass(status, key))}>
                  {getStatusText(status)}
                </span>
              </div>
            )
          })}
          {internet && (
            <div
              data-service="internet"
              data-status={internetStatus}
              title={t('connectionStatus.internetHint', 'Measured to the OpenVolley server: round trip (median of 3 requests) and one 256 KB download. Nothing is stored.')}
              className={cn('flex min-h-10 items-center gap-3 py-2 transition-opacity', internetStatus === 'unknown' && 'opacity-70')}
            >
              <div className="flex w-6 shrink-0 justify-center">
                {getInternetIcon(internetStatus)}
              </div>
              <span className="min-w-[90px] text-sm font-semibold text-stone-900">
                {t('connectionStatus.internet', 'Internet')}
              </span>
              <span className="ml-auto flex min-w-0 flex-wrap items-baseline justify-end gap-x-1.5 text-right text-xs font-medium">
                <span className={getInternetTextClass(internetStatus)}>{getInternetText(internetStatus)}</span>
                {internetShownNumbers && (
                  <span data-testid="internet-numbers" className="tabular-nums text-stone-500">{internetShownNumbers}</span>
                )}
              </span>
            </div>
          )}
          {version && (
            <div
              data-service="version"
              data-status={version.status}
              className="flex min-h-10 items-center gap-3 py-2"
            >
              <div className="flex w-6 shrink-0 justify-center">
                {getVersionIcon(version.status)}
              </div>
              <span className="min-w-[90px] text-sm font-semibold text-stone-900">
                {t('connectionStatus.version', 'Version')}
              </span>
              <span className={cn('ml-auto text-right text-xs font-medium tabular-nums', versionTextClass)}>
                {getVersionText(version)}
              </span>
            </div>
          )}
        </div>

        {/* Venue mode: the local server carries the match, the cloud copy waits */}
        {primaryOk && !supabaseOk && connectionStatuses.supabase === 'offline' && (
          <p className="mt-4 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-center text-xs leading-snug text-stone-600">
            {t('startupConnectivity.cloudWaits', 'No internet: cloud sync starts as soon as this device is online. Matches are kept here and on the local server.')}
          </p>
        )}

        {/* Info when some connections failed */}
        {hasErrors && (
          <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-center text-sm leading-snug text-amber-800">
            {t('startupConnectivity.noConnection', 'No server or cloud connection available. Scoring still works offline.')}
            <br />
            <span className="text-xs text-stone-600">
              {t('startupConnectivity.backgroundRetry', 'Connection will keep retrying in the background.')}
            </span>
          </div>
        )}

        {/* Buttons */}
        <div className="mt-5 flex flex-col items-center gap-2.5">
          {canContinue && (
            /* Dismiss: synced (with countdown), or checks done and scoring works locally (no countdown) */
            <button
              type="button"
              onClick={onDismiss}
              className={cn('inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white transition-colors hover:bg-slate-800', FOCUS_RING)}
            >
              {t('startupConnectivity.dismiss', 'Dismiss')}
              {settledOk && (
                <span className="text-xs font-normal tabular-nums text-white/70">
                  ({countdown}s)
                </span>
              )}
            </button>
          )}
          {!primaryOk && (
            /* Go Offline - when primary checks fail or still connecting */
            <button
              type="button"
              onClick={onGoOffline}
              className={cn('inline-flex h-11 w-full items-center justify-center rounded-xl border border-stone-300 bg-white px-4 text-sm font-semibold text-stone-700 transition-colors hover:bg-stone-50', FOCUS_RING)}
            >
              {t('startupConnectivity.goOffline', 'Go offline')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
