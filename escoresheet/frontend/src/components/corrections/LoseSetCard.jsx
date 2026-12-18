// "Set lost (fault found later)" (owner 18.12.2026; Swiss exam Q116,
// Casebook 4.22): a fault found after the end of a set. The team at fault
// (the set's winner, chosen first) and the score of the fault (its last
// substitution in the set when it had one, else chosen by the scorer: no
// silent default), then the result as it will be, before anything is staged
// or saved. The board and the list both use it.
import { useMemo, useState } from 'react'
import { X } from 'lucide-react'
import { cn } from '../../ui/cn.js'
import { Button } from '../../ui/Button.jsx'
import { Select } from '../../ui/Select.jsx'
import { SegmentedControl } from '../../ui/SegmentedControl.jsx'
import { compareBySeq, tr, teamLabel, displaySetNumber, teamAKeyOf, otherTeam, scoreBeforeEvent } from '../../domain/describe'
import { planLoseSet, rectifyMoments, rectifyErrorText } from '../../domain/rectify'
import { scoreFromPointEvents } from '../../domain/rules'
import { HIT } from './shared.jsx'

const setOf = (e) => e?.setIndex ?? 1

export default function LoseSetCard({ t, ctx, events, sets, setIndex, busy = false, onClose, onConfirm }) {
  const set = displaySetNumber(setIndex, ctx.match)
  const now = scoreFromPointEvents(events, setIndex)
  const winner = now.homePoints >= now.awayPoints ? 'home' : 'away'
  const aKey = teamAKeyOf(ctx.match)
  const ab = (sc) => `A ${sc[aKey]}:${sc[otherTeam(aKey)]} B`
  const [team, setTeam] = useState(winner)
  // the scores before the set's last point (its final score is no fault moment)
  const moments = useMemo(() => rectifyMoments(events, { setIndex }, ctx)
    .filter(m => !(m.score.home === now.homePoints && m.score.away === now.awayPoints)), [events, setIndex, ctx, now.homePoints, now.awayPoints])
  const prefill = (k) => {
    const sub = events.filter(e => e.type === 'substitution' && setOf(e) === setIndex && e.payload?.team === k).sort(compareBySeq).pop()
    const at = sub ? scoreBeforeEvent(events, sub) : null
    return (at && moments.find(m => m.score.home === at.home && m.score.away === at.away)?.key) || ''
  }
  const [momentKey, setMomentKey] = useState(() => prefill(winner))
  const moment = moments.find(m => m.key === momentKey) || null
  const plan = useMemo(() => (moment ? planLoseSet(events, sets, { setIndex, team, moment }, ctx) : null), [events, sets, setIndex, team, moment, ctx])
  const pick = (k) => { setTeam(k); setMomentKey(prefill(k)) }
  return (
    <div className="ov-kit rounded-2xl bg-white p-4 shadow-2xl sm:p-5" data-testid="lose-set-card">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="min-w-0 flex-1 text-base font-bold text-stone-900">{tr(t, 'correctionBoard.loseSetTitle', 'Set {{set}} lost by the team at fault', { set })}</h2>
        <Button variant="ghost" size="md" icon={X} className={cn(HIT, 'w-9 px-0')} onClick={onClose} aria-label={tr(t, 'corrections.action.close', 'Close')} />
      </div>
      <p className="text-sm text-stone-600">{tr(t, 'correctionBoard.loseSetHint', 'For a fault found after the set (a player not on the roster, an illegal substitution): the team at fault keeps its points at the score of the fault, the opponent gets the points it needs to win the set. Later sets stay.')}</p>
      <p className="mt-3 text-sm font-medium text-stone-800">{tr(t, 'correctionBoard.loseSetTeam', 'Team at fault')}</p>
      <SegmentedControl className="mt-1" value={team} onChange={pick}
        options={[aKey, otherTeam(aKey)].map(k => ({ value: k, label: `${k === aKey ? 'A' : 'B'} · ${teamLabel(k, ctx)?.name || ''}` }))} />
      <label className="mt-3 block text-sm font-medium text-stone-800" htmlFor="board-lose-set-moment">{tr(t, 'correctionBoard.loseSetMoment', 'Score at the fault')}</label>
      <Select id="board-lose-set-moment" size="lg" block className="mt-1" value={momentKey} onChange={(e) => setMomentKey(e.target.value)} data-testid="board-lose-set-moment"
        placeholder={tr(t, 'correctionBoard.loseSetChoose', 'Choose the score')}
        options={moments.map(m => ({ value: m.key, label: m.label }))} />
      <div className="mt-4 rounded-xl border border-stone-200/70 bg-stone-50/60 p-3 text-sm" data-testid="board-lose-set-preview">
        {!plan ? (
          <p className="text-stone-600">{tr(t, 'correctionBoard.loseSetPick', 'Choose the score at which the fault happened (for example when the illegal player came on court).')}</p>
        ) : plan.error ? (
          <p className="text-red-700">{rectifyErrorText(plan, t)}</p>
        ) : (
          <>
            <p className="font-semibold tabular-nums text-stone-900">
              {tr(t, 'correctionBoard.loseSetPreview', 'Set {{set}}: {{before}} → {{after}} · match {{matchBefore}} → {{matchAfter}}', {
                set, before: ab(plan.preview.set.before), after: ab(plan.preview.set.after), matchBefore: plan.preview.match.before, matchAfter: plan.preview.match.after
              })}
              {plan.preview.match.dropped?.length > 0 && `, ${tr(t, plan.preview.match.dropped.length > 1 ? 'correctionBoard.loseSetDroppedMany' : 'correctionBoard.loseSetDropped',
                plan.preview.match.dropped.length > 1 ? 'sets {{sets}} no longer count' : 'set {{sets}} no longer counts',
                { sets: plan.preview.match.dropped.map(i => displaySetNumber(i, ctx.match)).join(', ') })}`}
            </p>
            {plan.preview.match.goesOn && (
              <p className="mt-1 text-amber-900">{tr(t, 'correctionBoard.loseSetGoesOn', 'The match is no longer decided: after saving, it goes on with the next set on the scoring screen; the approval and the signatures after the match are cleared.')}</p>
            )}
          </>
        )}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-stone-100 pt-3">
        <Button variant="secondary" size="lg" onClick={onClose}>{tr(t, 'corrections.action.cancel', 'Cancel')}</Button>
        <Button variant="danger" size="lg" disabled={!plan || !!plan.error || busy} loading={busy} onClick={() => onConfirm(plan)} data-testid="board-lose-set-apply">
          {tr(t, 'correctionBoard.loseSetApply', 'Score set {{set}} again', { set })}
        </Button>
      </div>
    </div>
  )
}
