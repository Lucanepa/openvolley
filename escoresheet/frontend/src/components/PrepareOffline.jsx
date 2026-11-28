import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, CheckCircle2, Circle, CloudDownload, Loader2, MinusCircle, WifiOff, XCircle } from 'lucide-react'
import KitModal from './manage/KitModal'
import { Button, cn, Notice, ProgressBar } from '../ui'
import { timeLabel } from '../ui/format'
import { useBrowserOnline } from '../hooks/useBrowserOnline'
import { useOfflinePrep } from '../hooks/useOfflinePrep'
import { PREP_ITEMS, prepareForOffline } from '../lib/prepareOffline'

/**
 * Home's "Prepare for offline" (owner 28.11.2026): the entry (a button and
 * the line under it), the dialog that runs it (lib/prepareOffline.js) and
 * its checklist. Signed-in Swiss tool, a scorer (App decides).
 */

/** What is missing in a run's items: one entry per item not done, one per roster not on the device. */
export function missingOf(items) {
  const out = []
  for (const id of PREP_ITEMS) {
    const r = items?.[id]
    if (!r || r.state === 'ok' || r.state === 'na') continue
    if (id === 'rosters' && r.state === 'missing') {
      for (const m of r.missing || []) out.push({ id, roster: m })
    } else out.push({ id })
  }
  return out
}

/** "3 games, 6 rosters, 4 saved teams, photo reading ready" (what the device holds now). */
export function prepSummary(items, t) {
  if (!items) return ''
  const parts = []
  if (items.games && items.games.state !== 'na') parts.push(t('offlinePrep.summary.games', { count: items.games.count || 0 }))
  if (items.rosters && items.rosters.state !== 'na') parts.push(t('offlinePrep.summary.rosters', { count: items.rosters.have || 0 }))
  if (items.savedTeams && items.savedTeams.state !== 'na') parts.push(t('offlinePrep.summary.savedTeams', { count: items.savedTeams.count || 0 }))
  if (items.photo?.state === 'ok' || items.photo?.state === 'na') parts.push(t('offlinePrep.summary.photo'))
  return parts.join(', ')
}

function reasonText(t, r) {
  if (r.reason === 'offline') return t('offlinePrep.detail.offline')
  if (r.reason === 'forbidden') return t('offlinePrep.detail.forbidden')
  return t('offlinePrep.detail.failed')
}

/** The line under an item: what the device holds, or why not. */
function itemDetail(t, id, r) {
  if (!r) return ''
  if (r.state === 'running') return id === 'photo' && r.files ? t('offlinePrep.detail.files', { done: r.files.done, total: r.files.total }) : t('offlinePrep.detail.running')
  if (r.state === 'cancelled') return t('offlinePrep.detail.cancelled')
  if (r.state === 'na') {
    if (r.reason === 'native') return t('offlinePrep.detail.native')
    if (r.reason === 'local') return t('offlinePrep.detail.local')
    return t('offlinePrep.detail.notForAccount')
  }
  switch (id) {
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
    case 'app':
      if (r.state === 'ok') return t('offlinePrep.detail.appSaved')
      return r.reason === 'noWorker' ? t('offlinePrep.detail.noWorker') : t('offlinePrep.detail.appNotReady')
    case 'photo':
      if (r.state === 'ok') return t('offlinePrep.detail.photoReady')
      if (r.reason === 'noWorker') return t('offlinePrep.detail.noWorker')
      return r.reason === 'offline' ? t('offlinePrep.detail.offline') : t('offlinePrep.detail.photoFailed')
    default:
      return ''
  }
}

const STATE_ICON = {
  ok: { icon: CheckCircle2, cls: 'text-emerald-700' },
  na: { icon: CheckCircle2, cls: 'text-emerald-700' },
  missing: { icon: AlertTriangle, cls: 'text-amber-600' },
  failed: { icon: XCircle, cls: 'text-red-600' },
  cancelled: { icon: MinusCircle, cls: 'text-stone-400' },
  running: { icon: Loader2, cls: 'text-stone-500 animate-spin' },
  waiting: { icon: Circle, cls: 'text-stone-300' }
}

/** The checklist: one row per item (✓ / ! / ✗ with its words), the rosters not sent named under theirs. */
export function PrepChecklist({ items, t }) {
  return (
    <ul className="m-0 list-none divide-y divide-stone-100 rounded-xl border border-stone-200/70 bg-white p-0" data-testid="offline-prep-list">
      {PREP_ITEMS.map((id) => {
        const r = items?.[id]
        if (r?.state === 'na' && !r.reason) return null // not for this account (no saved-team right)
        const state = r?.state || 'waiting'
        const { icon: Icon, cls } = STATE_ICON[state] || STATE_ICON.waiting
        const missing = id === 'rosters' && state === 'missing' ? (r.missing || []) : []
        return (
          <li key={id} className="flex items-start gap-3 px-3 py-2.5" data-testid={`offline-prep-${id}`} data-state={state}>
            <Icon size={18} aria-hidden className={cn('mt-0.5 shrink-0', cls)} />
            <div className="min-w-0 flex-1">
              <p className="m-0 text-sm font-semibold text-stone-900">
                {t(`offlinePrep.item.${id}`)}
                <span className="sr-only">{`: ${t(`offlinePrep.state.${state}`)}`}</span>
              </p>
              <p className="m-0 mt-0.5 text-xs tabular-nums text-stone-500">{itemDetail(t, id, r)}</p>
              {missing.length > 0 && (
                <ul className="m-0 mt-1.5 list-none space-y-0.5 p-0" data-testid="offline-prep-missing-rosters">
                  {missing.map((m) => (
                    <li key={`${m.game}|${m.side}`} className="text-xs font-medium text-amber-800">
                      {t(`offlinePrep.missing.${m.side}`, { game: m.game, team: m.team || '–' })}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/** The verdict on top of the checklist once a run is done. */
function PrepVerdict({ record, t }) {
  const missing = missingOf(record.items)
  const time = timeLabel(record.at)
  const summary = prepSummary(record.items, t)
  if (!missing.length) {
    return (
      <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5" role="status" data-testid="offline-prep-ready">
        <CheckCircle2 size={20} aria-hidden className="mt-0.5 shrink-0 text-emerald-700" />
        <div className="min-w-0">
          <p className="m-0 text-base font-bold text-emerald-900">{t('offlinePrep.ready')}</p>
          <p className="m-0 mt-0.5 text-xs tabular-nums text-emerald-800">{[summary, t('offlinePrep.preparedAt', { time })].filter(Boolean).join(' · ')}</p>
        </div>
      </div>
    )
  }
  const onlyRosters = missing.every((m) => m.roster)
  return (
    <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5" role="status" data-testid="offline-prep-not-ready">
      <AlertTriangle size={20} aria-hidden className="mt-0.5 shrink-0 text-amber-600" />
      <div className="min-w-0">
        <p className="m-0 text-base font-bold text-amber-900">{t('offlinePrep.notReady', { count: missing.length })}</p>
        <p className="m-0 mt-0.5 text-xs tabular-nums text-amber-900">{[summary, t('offlinePrep.preparedAt', { time })].filter(Boolean).join(' · ')}</p>
        <p className="m-0 mt-1 text-xs text-amber-900">{t(onlyRosters ? 'offlinePrep.rostersHint' : 'offlinePrep.againHint')}</p>
      </div>
    </div>
  )
}

/**
 * Home's entry: the button, and under it what today's run found or why the
 * button waits. Offline with a run of today it still opens the checklist
 * (what is on the device); offline without one it is disabled.
 * `compact`: in the today's games dialog (a quieter button).
 */
export function PrepareOfflineEntry({ userId, onOpen, compact = false, className }) {
  const { t } = useTranslation()
  const online = useBrowserOnline()
  const record = useOfflinePrep(userId)
  const missing = record ? missingOf(record.items).length : 0
  let line = null
  if (record) {
    const time = timeLabel(record.at)
    line = missing
      ? { icon: AlertTriangle, cls: 'text-amber-600', text: t('offlinePrep.lineMissing', { time, count: missing }) }
      : { icon: CheckCircle2, cls: 'text-emerald-700', text: t('offlinePrep.lineReady', { time }) }
  } else if (!online) {
    line = { icon: WifiOff, cls: 'text-stone-400', text: t('offlinePrep.needsConnection') }
  }
  const LineIcon = line?.icon
  return (
    <div className={cn(compact ? '' : 'space-y-1.5', className)} data-testid="offline-prep-entry">
      <Button
        variant={compact ? 'ghost' : 'secondary'}
        size={compact ? 'lg' : undefined}
        block
        icon={CloudDownload}
        disabled={!online && !record}
        onClick={onOpen}
        data-help-id="home-prepare-offline"
        data-testid="offline-prep-open"
        className={compact ? 'bg-white' : 'h-12 rounded-xl text-base font-semibold'}
      >
        {t('offlinePrep.button')}
      </Button>
      {line && (
        <p className={cn('m-0 flex items-center justify-center gap-1.5 text-xs tabular-nums text-stone-500', compact && 'mt-1.5')} data-testid="offline-prep-line">
          <LineIcon size={13} aria-hidden className={cn('shrink-0', line.cls)} />
          <span className="min-w-0">{line.text}</span>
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
export default function PrepareOfflineModal({ open, userId, access, onClose, run = prepareForOffline }) {
  const { t } = useTranslation()
  const online = useBrowserOnline()
  const saved = useOfflinePrep(userId)
  const [phase, setPhase] = useState('idle') // idle | running | done | cancelled
  const [items, setItems] = useState({})
  // the record this opening's run made (also when the store could not keep it)
  const [result, setResult] = useState(null)
  const controllerRef = useRef(null)

  const start = useCallback(async () => {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setItems({})
    setResult(null)
    setPhase('running')
    const res = await run({
      userId,
      access,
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
  }, [run, userId, access])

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
  const doneCount = PREP_ITEMS.filter((id) => items[id] && items[id].state !== 'running').length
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
            <ProgressBar value={doneCount} max={PREP_ITEMS.length} label={t('offlinePrep.running')} />
          </div>
        )}
        {phase === 'cancelled' && <Notice tone="info">{t('offlinePrep.cancelled')}</Notice>}
        {record && !running && phase !== 'cancelled' && <PrepVerdict record={record} t={t} />}
        {(running || (shown && Object.keys(shown).length > 0)) && <PrepChecklist items={shown || {}} t={t} />}
      </div>
    </KitModal>
  )
}
