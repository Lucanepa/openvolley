import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Modal from '../Modal'
import { Button } from '../../ui/Button.jsx'
import { cn } from '../../ui/cn.js'
import TimeoutCountdown from './TimeoutCountdown.jsx'

// The badge in front of an entry, its letters centred and the same in every
// language: T time-out, S substitution (amber when exceptional), IR improper
// request, DW / DP delay warning / penalty; the card itself for misconduct.
function NoticeBadge({ tone }) {
  const box = 'flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-center text-sm font-bold leading-none'
  if (tone === 'timeout') return <span aria-hidden="true" className={cn(box, 'bg-sky-100 text-sky-800')}>T</span>
  if (tone === 'substitution') return <span aria-hidden="true" className={cn(box, 'bg-stone-100 text-stone-800')}>S</span>
  if (tone === 'exceptional') return <span aria-hidden="true" className={cn(box, 'bg-amber-100 text-amber-900')}>S</span>
  if (tone === 'improper') return <span aria-hidden="true" className={cn(box, 'bg-stone-100 text-stone-800')}>IR</span>
  if (tone === 'delayWarning') return <span aria-hidden="true" className={cn(box, 'bg-yellow-200 text-yellow-900')}>DW</span>
  if (tone === 'delayPenalty') return <span aria-hidden="true" className={cn(box, 'bg-red-100 text-red-800')}>DP</span>
  const card = 'inline-block h-7 w-5 rounded-[3px] shadow-sm ring-1 ring-black/10'
  if (tone === 'yellow') return <span aria-hidden="true" className={box}><span className={cn(card, 'bg-yellow-300')} /></span>
  if (tone === 'red') return <span aria-hidden="true" className={box}><span className={cn(card, 'bg-red-600')} /></span>
  if (tone === 'redYellow') {
    return <span aria-hidden="true" className={box}><span className={cn(card, 'bg-[linear-gradient(90deg,#e2001a_50%,#fde047_50%)]')} /></span>
  }
  if (tone === 'redYellowApart') {
    return (
      <span aria-hidden="true" className={cn(box, 'gap-0.5')}>
        <span className={cn(card, 'w-4 bg-red-600')} />
        <span className={cn(card, 'w-4 bg-yellow-300')} />
      </span>
    )
  }
  return <span aria-hidden="true" className={cn(box, 'bg-stone-100 text-stone-700')}>!</span>
}

// "7 IN": the shirt number in a filled circle, IN green and OUT red
function SubSide({ number, word, tone }) {
  const colour = tone === 'in' ? 'bg-green-700' : 'bg-red-600'
  return (
    <span className={cn('inline-flex items-center gap-1 whitespace-nowrap', tone === 'in' ? 'text-green-700' : 'text-red-600')}>
      <span className={cn('inline-flex h-7 min-w-7 items-center justify-center rounded-full px-1.5 text-sm font-bold tabular-nums text-white', colour)}>{number}</span>
      {word}
    </span>
  )
}

// One column's entries; the column head names the team
function NoticeList({ notices, className }) {
  return (
    <ul role="list" className={cn('m-0 flex list-none flex-col gap-2 p-0', className)}>
      {notices.map(n => (
        <li key={n.key} className="flex items-center gap-3 rounded-xl border border-stone-200/70 bg-stone-50 px-3 py-2.5">
          <NoticeBadge tone={n.tone} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2 text-base font-semibold leading-snug text-stone-900">
              <span>{n.title}</span>
              {n.sub
                ? (
                  <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1 font-semibold">
                    <SubSide number={n.sub.in} word="IN" tone="in" />
                    <span className="text-stone-500">–</span>
                    <SubSide number={n.sub.out} word="OUT" tone="out" />
                  </span>
                )
                : n.detail && <span className="font-medium text-stone-700">{n.detail}</span>}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-sm text-stone-600">
              <span>{n.setLabel}</span>
              {n.score && <span className="tabular-nums">{n.score}</span>}
            </div>
          </div>
        </li>
      ))}
    </ul>
  )
}

/**
 * The referee tablets' summary of what the scorer recorded since the last
 * rally: time-outs, substitutions and sanctions, oldest first, in one column
 * per team (`leftTeam` is the one on the referee's left). OK closes it; it closes by
 * itself at `deadline` (10 s after its last entry came in).
 * `timeout` ({ countdown }) is the running time-out when one of the entries
 * is a time-out: its ring shows here (data-recorded-countdown), and moves to
 * the court when the popup closes (CountdownFlight).
 */
export default function RecordedNoticePopup({ notices, deadline, leftTeam = 'home', onClose, timeout = null, scoreFont = 'inherit' }) {
  const { t } = useTranslation()
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!deadline) return undefined
    const left = deadline - Date.now()
    if (left <= 0) { onClose(); return undefined }
    // the clock as the popup opens (or gets an entry), not when it last ticked
    setNow(Date.now())
    const close = setTimeout(onClose, left)
    const tick = setInterval(() => setNow(Date.now()), 250)
    return () => { clearTimeout(close); clearInterval(tick) }
  }, [deadline, onClose])

  if (!notices?.length) return null
  const seconds = deadline ? Math.max(0, Math.ceil((deadline - now) / 1000)) : 0
  // one column per team, on the side the referee sees it on the court
  const sideOf = (team) => ({ side: team, team: notices.find(n => n.team?.key === team)?.team || null, notices: notices.filter(n => n.team?.key === team) })
  const left = sideOf(leftTeam === 'away' ? 'away' : 'home')
  const right = sideOf(left.side === 'home' ? 'away' : 'home')
  const noTeam = notices.filter(n => n.team?.key !== 'home' && n.team?.key !== 'away')

  return (
    <Modal open={true} onClose={onClose} width={720} hideCloseButton={true}>
      <div className="ov-kit" data-testid="referee-recorded-popup">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h3 className="m-0 text-lg font-bold text-stone-900">
            {t('refereeDashboard.recorded.title', 'Recorded by the scorer')}
          </h3>
          {notices.length > 1 && (
            <span className="rounded-full bg-stone-900 px-2.5 py-0.5 text-sm font-semibold text-white">{notices.length}</span>
          )}
        </div>
        {timeout && (
          <div className="mb-3 flex justify-center">
            <div data-recorded-countdown="" role="timer" aria-label={t('refereeDashboard.recorded.timeoutLeft', 'Time-out: {{s}} s left', { s: timeout.countdown })}>
              <TimeoutCountdown countdown={timeout.countdown} fontFamily={scoreFont} />
            </div>
          </div>
        )}
        <div aria-live="polite" className="mb-4 max-h-[min(calc(var(--ov-vh100)*0.55),calc(var(--ov-vh100)*0.85-13rem))] overflow-y-auto overscroll-contain" data-testid="referee-recorded-list">
          {noTeam.length > 0 && <NoticeList notices={noTeam} className="mb-2" />}
          <div className="grid grid-cols-2 gap-3">
            {[left, right].map(col => (
              <section key={col.side} data-side={col.side} className="min-w-0">
                {col.team && (
                  <div className="sticky top-0 z-10 mb-1.5 flex min-w-0 items-center gap-1.5 bg-white py-0.5 text-sm font-semibold text-stone-800">
                    <span aria-hidden="true" className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: col.team.color }} />
                    <span className="truncate">{col.team.name}{col.team.letter ? ` (${col.team.letter})` : ''}</span>
                  </div>
                )}
                <NoticeList notices={col.notices} />
              </section>
            ))}
          </div>
        </div>
        <Button variant="dark" size="xl" block className="h-14 text-base tabular-nums" onClick={onClose}>
          {deadline ? `${t('common.ok', 'OK')} (${seconds}s)` : t('common.ok', 'OK')}
        </Button>
      </div>
    </Modal>
  )
}
