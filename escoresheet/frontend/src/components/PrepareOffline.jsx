import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, CheckCircle2, ChevronDown, Circle, CloudDownload, Clapperboard, Info, Loader2, MinusCircle, RotateCw, WifiOff, XCircle } from 'lucide-react'
import KitModal from './manage/KitModal'
import { Button, cn, Notice, ProgressBar, Switch } from '../ui'
import { dayTimeLabel, timeLabel } from '../ui/format'
import { useBrowserOnline } from '../hooks/useBrowserOnline'
import { useOfflinePrep } from '../hooks/useOfflinePrep'
import { GUEST_PREP_ID, PREP_EXTRAS, PREP_ITEMS, PREP_TOOLS, prepareForOffline } from '../lib/prepareOffline'
import { formatBytes, removeHelpVideos, setWantsHelpVideos, wantsHelpVideos } from '../lib/helpFiles'
import { readOfflinePrep, writeOfflinePrep } from '../lib/offlinePrep'

/**
 * Home's "Prepare for offline" (owner 28.11.2026): the entry (a button, or
 * what today's run found), the dialog that runs it (lib/prepareOffline.js) and
 * its checklist. Signed-in Swiss tool, a scorer (App decides).
 *
 * "Ready for offline" = the tools a new match needs with no connection are on
 * the device (PREP_TOOLS: the app, the match-end scoresheet PDF, the PDF
 * import, the photo reading): ✓ / ✗ per tool, "N things missing". Today's
 * games, rosters, saved teams, licence lists and the guides (with the help
 * videos when their switch is on, off by default) are extras (PREP_EXTRAS):
 * one info line ("Also prepared: 3 games, 6 rosters, 4 saved teams, 5
 * guides") that opens their list, never a "!" or "✗", never counted.
 */

// The help videos' size before the website's list was read (29.11.2026: 17
// videos with their posters and one language's subtitles)
const VIDEO_BYTES_ABOUT = 36.6 * 1000 * 1000

/** The tools not on the device (one entry each): the extras never count. */
export function missingOf(items) {
  return PREP_TOOLS.filter((id) => {
    const r = items?.[id]
    return !r || (r.state !== 'ok' && r.state !== 'na')
  }).map((id) => ({ id }))
}

/** The extras on the device: "3 games, 6 rosters, 4 saved teams" (items not run left out). */
export function extrasSummary(items, t) {
  if (!items) return ''
  const parts = []
  const shown = (r) => r && r.state !== 'na' && r.state !== 'running' && r.state !== 'cancelled'
  if (shown(items.games)) parts.push(t('offlinePrep.summary.games', { count: items.games.count || 0 }))
  if (shown(items.rosters) && items.rosters.expected) parts.push(t('offlinePrep.summary.rosters', { count: items.rosters.have || 0 }))
  if (shown(items.savedTeams)) parts.push(t('offlinePrep.summary.savedTeams', { count: items.savedTeams.count || 0 }))
  if (shown(items.helpFiles) && items.helpFiles.guides) parts.push(t('offlinePrep.summary.guides', { count: items.helpFiles.guides }))
  if (shown(items.helpFiles) && items.helpFiles.videos) parts.push(t('offlinePrep.summary.videos', { count: items.helpFiles.videos }))
  return parts.join(', ')
}

/** The guides and videos on the device: "5 guides, 17 videos · 37 MB". */
function helpFilesHeld(t, r) {
  if (!r.guides && !r.videos) return t('offlinePrep.detail.helpNone')
  const parts = [t('offlinePrep.summary.guides', { count: r.guides || 0 })]
  if (r.videos) parts.push(t('offlinePrep.summary.videos', { count: r.videos }))
  return `${parts.join(', ')} · ${formatBytes(r.bytes, t)}`
}

function reasonText(t, r) {
  if (r.reason === 'offline') return t('offlinePrep.detail.offline')
  if (r.reason === 'forbidden') return t('offlinePrep.detail.forbidden')
  return t('offlinePrep.detail.failed')
}

/** The line under an item: what the device holds, or why not. */
function itemDetail(t, id, r) {
  if (!r) return ''
  if (r.state === 'running') return (id === 'photo' || id === 'helpFiles') && r.files ? t('offlinePrep.detail.files', { done: r.files.done, total: r.files.total }) : t('offlinePrep.detail.running')
  if (r.state === 'cancelled') return t('offlinePrep.detail.cancelled')
  if (r.state === 'na') {
    if (r.reason === 'native') return t('offlinePrep.detail.native')
    if (r.reason === 'local') return t('offlinePrep.detail.local')
    if (r.reason === 'noStore') return t('offlinePrep.detail.noStore')
    return t('offlinePrep.detail.notForAccount')
  }
  const noWorker = r.reason === 'noWorker' ? t('offlinePrep.detail.noWorker') : null
  switch (id) {
    case 'app':
      if (r.state === 'ok') return t('offlinePrep.detail.appSaved')
      return noWorker || t('offlinePrep.detail.appNotReady')
    case 'scoresheet':
      if (r.state === 'ok') return t('offlinePrep.detail.scoresheetReady')
      return noWorker || t('offlinePrep.detail.toolFailed')
    case 'pdfImport':
      if (r.state === 'ok') return t('offlinePrep.detail.pdfReady')
      return noWorker || t('offlinePrep.detail.toolFailed')
    case 'photo':
      if (r.state === 'ok') return t('offlinePrep.detail.photoReady')
      if (noWorker) return noWorker
      return r.reason === 'offline' ? t('offlinePrep.detail.offline') : t('offlinePrep.detail.photoFailed')
    case 'games':
      if (r.state === 'failed') return r.fromCopy ? t('offlinePrep.detail.gamesFromCopy', { count: r.count || 0 }) : reasonText(t, r)
      return r.count ? t('offlinePrep.summary.games', { count: r.count }) : t('offlinePrep.detail.noGames')
    case 'rosters': {
      if (!r.expected) return r.state === 'failed' ? reasonText(t, r) : t('offlinePrep.detail.noRosters')
      const have = t('offlinePrep.detail.rosters', { have: r.have || 0, expected: r.expected })
      return r.state === 'failed' ? `${reasonText(t, r)} · ${have}` : have
    }
    case 'savedTeams': {
      const count = t('offlinePrep.summary.savedTeams', { count: r.count || 0 })
      return r.state === 'failed' ? `${reasonText(t, r)} · ${count}` : count
    }
    case 'clubLists': {
      const people = t('offlinePrep.detail.people', { count: r.people || 0 })
      return r.state === 'failed' ? `${reasonText(t, r)} · ${people}` : people
    }
    case 'helpFiles': {
      const held = helpFilesHeld(t, r)
      if (r.state !== 'failed') return held
      if (r.reason === 'quota') return `${t(r.videosOn ? 'offlinePrep.detail.quotaVideos' : 'offlinePrep.detail.quota')} · ${held}`
      if (r.reason === 'partial') return `${t('offlinePrep.detail.partial', { count: r.failedFiles || 1 })} · ${held}`
      return `${reasonText(t, r)} · ${held}`
    }
    default:
      return ''
  }
}

// The tools: ✓ / ✗ (with words, colour never alone)
const TOOL_ICON = {
  ok: { icon: CheckCircle2, cls: 'text-emerald-700' },
  na: { icon: CheckCircle2, cls: 'text-emerald-700' },
  failed: { icon: XCircle, cls: 'text-red-600' },
  cancelled: { icon: MinusCircle, cls: 'text-stone-400' },
  running: { icon: Loader2, cls: 'text-stone-500 animate-spin' },
  waiting: { icon: Circle, cls: 'text-stone-300' }
}
// The extras: neutral, whatever came back (never "!" or "✗")
const EXTRA_ICON = {
  ok: { icon: CheckCircle2, cls: 'text-stone-400' },
  failed: { icon: Info, cls: 'text-stone-400' },
  cancelled: { icon: MinusCircle, cls: 'text-stone-300' },
  running: { icon: Loader2, cls: 'text-stone-400 animate-spin' },
  waiting: { icon: Circle, cls: 'text-stone-300' }
}
// what a screen reader hears after an extra's name
const EXTRA_STATE = { ok: 'updated', failed: 'notUpdated', cancelled: 'cancelled', running: 'running', waiting: 'waiting' }

function PrepRow({ id, r, t, extra = false }) {
  const state = r?.state || 'waiting'
  const { icon: Icon, cls } = (extra ? EXTRA_ICON : TOOL_ICON)[state] || (extra ? EXTRA_ICON : TOOL_ICON).waiting
  const notSent = extra && id === 'rosters' && state === 'ok' ? (r.missing || []) : []
  return (
    <li className="flex items-start gap-3 px-3 py-2.5" data-testid={`offline-prep-${id}`} data-state={state}>
      <Icon size={18} aria-hidden className={cn('mt-0.5 shrink-0', cls)} />
      <div className="min-w-0 flex-1">
        <p className={cn('m-0 text-sm font-semibold', extra ? 'text-stone-700' : 'text-stone-900')}>
          {t(id === 'helpFiles' && r?.videosOn ? 'offlinePrep.item.helpFilesVideos' : `offlinePrep.item.${id}`)}
          <span className="sr-only">{`: ${t(`offlinePrep.state.${extra ? EXTRA_STATE[state] || 'waiting' : state}`)}`}</span>
        </p>
        <p className="m-0 mt-0.5 text-xs tabular-nums text-stone-500">{itemDetail(t, id, r)}</p>
        {notSent.length > 0 && (
          <>
            <ul className="m-0 mt-1.5 list-none space-y-0.5 p-0" data-testid="offline-prep-not-sent">
              {notSent.map((m) => (
                <li key={`${m.game}|${m.side}`} className="text-xs text-stone-600">
                  {t(`offlinePrep.missing.${m.side}`, { game: m.game, team: m.team || '–' })}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </li>
  )
}

/**
 * The checklist: the tools (✓ / ✗ with their words), then the extras' one
 * line ("Also prepared: …"), which opens their list (neutral, each roster
 * not sent yet named).
 */
export function PrepChecklist({ items, t, running = false }) {
  const [open, setOpen] = useState(false)
  const extras = PREP_EXTRAS.filter((id) => !(items?.[id]?.state === 'na' && !items[id].reason)) // not for this account
  const extrasRunning = running && extras.some((id) => !items?.[id] || items[id].state === 'running')
  const summary = extrasSummary(items, t)
  return (
    <div className="space-y-2">
      <ul className="m-0 list-none divide-y divide-stone-100 rounded-xl border border-stone-200/70 bg-white p-0" data-testid="offline-prep-list">
        {PREP_TOOLS.map((id) => <PrepRow key={id} id={id} r={items?.[id]} t={t} />)}
      </ul>
      {extras.length > 0 && (
        <div className="rounded-xl border border-stone-200/70 bg-stone-50" data-testid="offline-prep-extras">
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-xs text-stone-600"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            data-testid="offline-prep-extras-toggle"
          >
            {extrasRunning
              ? <Loader2 size={14} aria-hidden className="shrink-0 animate-spin text-stone-400" />
              : <Info size={14} aria-hidden className="shrink-0 text-stone-400" />}
            <span className="min-w-0 flex-1 tabular-nums" data-testid="offline-prep-also">
              {extrasRunning ? t('offlinePrep.alsoPreparing') : summary ? t('offlinePrep.alsoPrepared', { list: summary }) : t('offlinePrep.alsoNotUpdated')}
            </span>
            <ChevronDown size={14} aria-hidden className={cn('shrink-0 text-stone-400 transition-transform', open && 'rotate-180')} />
          </button>
          {open && (
            <ul className="m-0 list-none divide-y divide-stone-100 border-t border-stone-200/70 p-0" data-testid="offline-prep-extras-list">
              {extras.map((id) => <PrepRow key={id} id={id} r={items?.[id]} t={t} extra />)}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * "Also save the help videos": off by default, remembered on the device
 * (lib/helpFiles.js). On: the next run saves them (the dialog runs again);
 * off: they are deleted at once. Neutral like the extras.
 */
function HelpVideosSwitch({ t, on, held, busy, disabled, onChange }) {
  const size = formatBytes(held?.videoBytes || VIDEO_BYTES_ABOUT, t)
  return (
    <div className="flex items-start gap-3 rounded-xl border border-stone-200/70 bg-white px-3 py-2.5" data-testid="offline-prep-videos">
      <Clapperboard size={18} aria-hidden className="mt-0.5 shrink-0 text-stone-400" />
      <div className="min-w-0 flex-1">
        <p className="m-0 text-sm font-semibold text-stone-800" id="offline-prep-videos-label">{t('offlinePrep.videos.label')}</p>
        <p className="m-0 mt-0.5 text-xs text-stone-500 tabular-nums" data-testid="offline-prep-videos-hint">
          {on && held?.videos ? t('offlinePrep.videos.hintOn', { count: held.videos, size: formatBytes(held.bytes, t) }) : t('offlinePrep.videos.hint', { size })}
        </p>
      </div>
      {busy
        ? <Loader2 size={18} aria-hidden className="mt-0.5 shrink-0 animate-spin text-stone-400" />
        : null}
      <Switch
        checked={on}
        onCheckedChange={onChange}
        disabled={disabled || busy}
        aria-labelledby="offline-prep-videos-label"
        className="mt-0.5"
        data-testid="offline-prep-videos-switch"
      />
    </div>
  )
}

/** The verdict on top of the checklist once a run is done: the tools only. */
function PrepVerdict({ record, t }) {
  const missing = missingOf(record.items)
  const time = timeLabel(record.at)
  if (!missing.length) {
    return (
      <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5" role="status" data-testid="offline-prep-ready">
        <CheckCircle2 size={20} aria-hidden className="mt-0.5 shrink-0 text-emerald-700" />
        <div className="min-w-0">
          <p className="m-0 text-base font-bold text-emerald-900">{t('offlinePrep.ready')}</p>
          <p className="m-0 mt-0.5 text-xs tabular-nums text-emerald-800">{[t('offlinePrep.readyDetail'), t('offlinePrep.preparedAt', { time })].join(' · ')}</p>
        </div>
      </div>
    )
  }
  return (
    <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5" role="status" data-testid="offline-prep-not-ready">
      <AlertTriangle size={20} aria-hidden className="mt-0.5 shrink-0 text-amber-600" />
      <div className="min-w-0">
        <p className="m-0 text-base font-bold text-amber-900">{t('offlinePrep.notReady', { count: missing.length })}</p>
        <p className="m-0 mt-0.5 text-xs tabular-nums text-amber-900">{t('offlinePrep.preparedAt', { time })}</p>
        <p className="m-0 mt-1 text-xs text-amber-900">{t('offlinePrep.againHint')}</p>
      </div>
    </div>
  )
}

/**
 * Home's entry: the button; after today's run, in its place, a row with what
 * the run found, its date and time below, and a round arrow on the right that
 * prepares again (owner 30.12.2026). Offline the arrow still opens the
 * checklist (what is on the device); offline without a run the button is
 * disabled, with the reason under it.
 */
export function PrepareOfflineEntry({ userId, onOpen, className }) {
  const { t } = useTranslation()
  const online = useBrowserOnline()
  const record = useOfflinePrep(userId)
  if (record) {
    const missing = missingOf(record.items).length
    const StateIcon = missing ? AlertTriangle : CheckCircle2
    return (
      <div className={cn('flex min-h-12 items-center gap-2.5 rounded-xl border border-stone-300 bg-white py-1 pl-3.5 pr-1', className)} data-testid="offline-prep-entry">
        <StateIcon size={20} aria-hidden className={cn('shrink-0', missing ? 'text-amber-600' : 'text-emerald-700')} />
        <div className="min-w-0 flex-1 text-left" data-testid="offline-prep-line">
          <p className="m-0 text-base font-semibold leading-tight text-stone-900">{missing ? t('offlinePrep.notReady', { count: missing }) : t('offlinePrep.ready')}</p>
          <p className="m-0 mt-0.5 text-xs tabular-nums text-stone-500">{dayTimeLabel(record.at)}</p>
        </div>
        <Button
          variant="ghost"
          icon={RotateCw}
          onClick={onOpen}
          aria-label={t('offlinePrep.again')}
          title={t('offlinePrep.again')}
          data-help-id="home-prepare-offline"
          data-testid="offline-prep-open"
          className="h-11 w-11 shrink-0 px-0"
        />
      </div>
    )
  }
  return (
    <div className={cn('space-y-1.5', className)} data-testid="offline-prep-entry">
      <Button
        variant="secondary"
        block
        icon={CloudDownload}
        disabled={!online}
        onClick={onOpen}
        data-help-id="home-prepare-offline"
        data-testid="offline-prep-open"
        className="h-12 rounded-xl text-base font-semibold"
      >
        {t('offlinePrep.button')}
      </Button>
      {!online && (
        <p className="m-0 flex items-center justify-center gap-1.5 text-xs text-stone-500" data-testid="offline-prep-line">
          <WifiOff size={13} aria-hidden className="shrink-0 text-stone-400" />
          <span className="min-w-0">{t('offlinePrep.needsConnection')}</span>
        </p>
      )}
    </div>
  )
}

/**
 * The dialog: online, it runs at once (the tap on the entry is the request),
 * with each item's progress and Cancel; then the checklist, "Ready for
 * offline" or what is missing, and "Prepare again". Offline it shows today's
 * run (if any) and why it cannot run now.
 */
export default function PrepareOfflineModal({ open, userId, access, onClose, run = prepareForOffline, removeVideos = removeHelpVideos }) {
  const { t, i18n } = useTranslation()
  const online = useBrowserOnline()
  const saved = useOfflinePrep(userId)
  const [phase, setPhase] = useState('idle') // idle | running | done | cancelled
  const [items, setItems] = useState({})
  // the record this opening's run made (also when the store could not keep it)
  const [result, setResult] = useState(null)
  const [videosOn, setVideosOn] = useState(() => wantsHelpVideos())
  const [removing, setRemoving] = useState(false)
  const controllerRef = useRef(null)

  const start = useCallback(async () => {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setItems({})
    setResult(null)
    setPhase('running')
    const res = await run({
      // a guest's record is kept under GUEST_PREP_ID; the run itself has no account
      userId: userId === GUEST_PREP_ID ? null : userId,
      access,
      lang: i18n?.resolvedLanguage || i18n?.language,
      signal: controller.signal,
      onProgress: ({ item, result, files }) => {
        if (controller.signal.aborted) return
        setItems((prev) => ({ ...prev, [item]: result || { ...(prev[item] || {}), state: 'running', ...(files ? { files } : {}) } }))
      }
    })
    if (controllerRef.current !== controller) return
    controllerRef.current = null
    if (res?.cancelled || controller.signal.aborted) {
      setItems((prev) => Object.fromEntries(Object.entries(prev).map(([k, v]) => [k, v?.state === 'running' ? { state: 'cancelled' } : v])))
      setPhase('cancelled')
      return
    }
    if (res?.record) {
      setItems(res.record.items)
      setResult(res.record)
    }
    setPhase('done')
  }, [run, userId, access, i18n])

  // The videos' switch: on saves them with a new run, off deletes them now
  // (the checklist and today's record then say what stays)
  const switchVideos = async (next) => {
    setWantsHelpVideos(next)
    setVideosOn(next)
    if (next) {
      if (online) start()
      return
    }
    setRemoving(true)
    try {
      const held = await removeVideos()
      const patch = (r) => (r ? { ...r, ...held, videosOn: false, ...(r.state === 'failed' && r.reason === 'quota' && held.guides ? { state: 'ok', reason: undefined } : {}) } : r)
      setItems((prev) => (prev.helpFiles ? { ...prev, helpFiles: patch(prev.helpFiles) } : prev))
      setResult((prev) => (prev?.items?.helpFiles ? { ...prev, items: { ...prev.items, helpFiles: patch(prev.items.helpFiles) } } : prev))
      const today = readOfflinePrep(userId)
      if (today?.items?.helpFiles) writeOfflinePrep({ ...today, items: { ...today.items, helpFiles: patch(today.items.helpFiles) } })
    } catch (e) {
      console.warn('[prepareOffline] videos not removed:', e?.message || e)
    } finally {
      setRemoving(false)
    }
  }

  // one run per opening (the tap on the entry is the request); closing or
  // leaving stops it. (React's development double mount starts it again:
  // the first run's answer is dropped.)
  useEffect(() => {
    if (!open) {
      setPhase('idle')
      return undefined
    }
    if (online) start()
    return () => {
      controllerRef.current?.abort()
      controllerRef.current = null
    }
    // `online` turning true later is a "Prepare again", not a new run
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const cancel = () => {
    controllerRef.current?.abort()
    controllerRef.current = null
    // the item under way stops there (no spinner left turning)
    setItems((prev) => Object.fromEntries(Object.entries(prev).map(([k, v]) => [k, v?.state === 'running' ? { state: 'cancelled' } : v])))
    setPhase('cancelled')
  }

  const running = phase === 'running'
  // the run of this opening, else (offline, nothing run yet) today's run
  const shown = phase === 'idle' ? saved?.items || null : items
  const record = phase === 'done' ? result : (phase === 'idle' ? saved : null)
  const guestItems = userId === GUEST_PREP_ID
  const doneCount = (guestItems ? PREP_TOOLS : PREP_ITEMS).filter((id) => items[id] && items[id].state !== 'running').length
  // closing stops a run (what came before stays on the device)
  const close = () => {
    controllerRef.current?.abort()
    controllerRef.current = null
    onClose?.()
  }

  return (
    <KitModal
      open={open}
      onClose={close}
      layout="sections"
      size="md"
      title={t('offlinePrep.title')}
      description={t('offlinePrep.intro')}
      icon={CloudDownload}
      closeLabel={t('common.close', 'Close')}
      footer={running ? (
        <Button variant="secondary" size="lg" onClick={cancel} data-testid="offline-prep-cancel">{t('common.cancel', 'Cancel')}</Button>
      ) : (
        <>
          <Button variant="secondary" size="lg" onClick={start} disabled={!online} data-testid="offline-prep-again">{t('offlinePrep.again')}</Button>
          <Button variant="dark" size="lg" onClick={close} data-testid="offline-prep-done">{t('offlinePrep.done')}</Button>
        </>
      )}
    >
      <div className="space-y-3" data-testid="offline-prep" data-phase={phase}>
        {!online && !running && (
          <Notice tone="warning">{saved ? t('offlinePrep.offlineWithCopy', { time: timeLabel(saved.at) }) : t('offlinePrep.needsConnection')}</Notice>
        )}
        {running && (
          <div className="space-y-1.5" role="status" aria-live="polite">
            <p className="m-0 flex items-center gap-2 text-sm font-semibold text-stone-800">
              <Loader2 size={16} aria-hidden className="animate-spin text-stone-400" />
              {t('offlinePrep.running')}
            </p>
            <ProgressBar value={doneCount} max={(guestItems ? PREP_TOOLS : PREP_ITEMS).length} label={t('offlinePrep.running')} />
          </div>
        )}
        {phase === 'cancelled' && <Notice tone="info">{t('offlinePrep.cancelled')}</Notice>}
        {record && !running && phase !== 'cancelled' && <PrepVerdict record={record} t={t} />}
        {(running || (shown && Object.keys(shown).length > 0)) && <PrepChecklist items={shown || {}} t={t} running={running} />}
        <HelpVideosSwitch
          t={t}
          on={videosOn}
          held={shown?.helpFiles}
          busy={removing || (running && videosOn && shown?.helpFiles?.state === 'running')}
          disabled={running || (!online && !videosOn)}
          onChange={switchVideos}
        />
      </div>
    </KitModal>
  )
}
