import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import Modal from '../Modal'
import { cn } from '../../ui/cn.js'
import { Button } from '../../ui/Button.jsx'
import { TimeInput24 } from '../TimeInput24'
import { splitLocalDateTime, parseLocalDateTimeToISO, roundToMinute } from '../../utils/timeUtils'
import { typedStartNear, startTimeProblem, needsStartChoice } from '../../utils/setStartTime'

function SbButton({ variant = 'secondary', className, ...rest }) {
  return (
    <span className="ov-kit contents">
      <Button variant={variant} size="lg" className={cn('h-11 min-w-[88px]', className)} {...rest} />
    </span>
  )
}

/**
 * "Set N start time". Set 1 proposed from the schedule keeps the scheduled
 * time as its default (owner 18.12.2026), but when the clock is more than 10
 * minutes from it the scorer picks "Now" or "Scheduled" with two big buttons
 * instead of a silently prefilled field. A start that has not happened yet
 * (more than 15 minutes after now) cannot be confirmed: the set would end
 * before it starts ("Start 21:00 · End 14:37", final tests 18.12.2026).
 * `now` is for tests.
 */
export default function SetStartTimeModal({ setIndex, defaultTime, fromSchedule = false, onConfirm, onCancel, now = null }) {
  const { t } = useTranslation()
  const [opened] = useState(() => now || new Date())
  const nowIso = roundToMinute(opened.toISOString())
  const nowClock = splitLocalDateTime(nowIso).time
  // Set 1 proposed from the schedule: another time goes to the remarks, with
  // the reason (owner 2026-11-17: a change must be explained)
  const scheduledClock = fromSchedule ? splitLocalDateTime(defaultTime).time : null
  const choose = fromSchedule && needsStartChoice(defaultTime, opened)
  const [time, setTime] = useState(() => (choose ? '' : splitLocalDateTime(defaultTime).time))
  const [reason, setReason] = useState('')
  const changedFromSchedule = fromSchedule && !!time && time !== scheduledClock
  const reasonMissing = changedFromSchedule && !reason.trim()

  // The entered time on the day nearest to the proposed time (a 00:12 typed
  // under a proposed 23:30 of the day before is today)
  const isoOf = (clock) => typedStartNear(defaultTime, clock) ?? parseLocalDateTimeToISO(splitLocalDateTime(defaultTime).date, clock)
  const startIso = time ? isoOf(time) : null
  const problem = startIso ? startTimeProblem(startIso, opened) : null
  const scheduledInFuture = startTimeProblem(defaultTime, opened) === 'future'

  const handleConfirm = () => {
    if (!time || reasonMissing || problem) return
    onConfirm(startIso, changedFromSchedule ? reason.trim() : '')
  }

  return (
    <Modal
      title={t('scoreboard.dialogs.setStartTime', { defaultValue: 'Set {{set}} start time', set: setIndex })}
      open={true}
      onClose={onCancel}
      width={400}
      hideCloseButton={true}
    >
      <div style={{ padding: '4px 0', textAlign: 'center' }}>
        <p className="text-sm text-stone-600" style={{ marginBottom: '16px' }}>
          {t('scoreboard.confirmStartTimeForSet', { set: t('common.setIndex', { index: setIndex }) })}
        </p>
        {choose && (
          <div className="ov-kit" data-testid="set-start-choice" style={{ display: 'flex', gap: '12px', marginBottom: '16px' }}>
            <Button
              variant={time === nowClock ? 'dark' : 'secondary'}
              size="xl"
              className="h-auto min-h-14 flex-1 py-2 text-lg"
              aria-pressed={time === nowClock}
              onClick={() => setTime(nowClock)}
            >
              {t('scoreboard.startChoiceNow', { time: nowClock, defaultValue: 'Now {{time}}' })}
            </Button>
            <Button
              variant={time === scheduledClock ? 'dark' : 'secondary'}
              size="xl"
              className="h-auto min-h-14 flex-1 py-2 text-lg"
              aria-pressed={time === scheduledClock}
              onClick={() => setTime(scheduledClock)}
            >
              {t('scoreboard.startChoiceScheduled', { time: scheduledClock, defaultValue: 'Scheduled {{time}}' })}
            </Button>
          </div>
        )}
        {choose && !time && (
          <p className="text-sm text-stone-600" style={{ marginBottom: '20px' }} data-testid="set-start-choice-hint">
            {scheduledInFuture
              ? t('scoreboard.startChoiceHintLater', { scheduled: scheduledClock, now: nowClock, defaultValue: 'The match is scheduled for {{scheduled}}, it is {{now}} now. Which time did set 1 start?' })
              : t('scoreboard.startChoiceHint', { scheduled: scheduledClock, now: nowClock, defaultValue: 'The match was scheduled for {{scheduled}}, it is {{now}} now. Which time did set 1 start?' })}
          </p>
        )}
        {(!choose || time) && (
          <div style={{ fontSize: '18px', fontWeight: 600, textAlign: 'center', color: 'var(--text)', marginBottom: '24px' }}>
            <TimeInput24 value={time} onChange={setTime} style={{ fontSize: '18px', fontWeight: 600 }} />
          </div>
        )}
        {problem === 'future' && (
          <p role="alert" className="text-sm font-medium text-red-700" style={{ marginTop: '-12px', marginBottom: '16px' }} data-testid="set-start-future">
            {t('scoreboard.startInFuture', { time, now: nowClock, defaultValue: '{{time}} has not come yet (it is {{now}}): a set cannot start later than now. Choose the time the first service was whistled.' })}
          </p>
        )}
        {fromSchedule && time && !problem && (
          <p className="text-sm text-stone-600" style={{ marginTop: '-12px', marginBottom: changedFromSchedule ? '12px' : '20px' }} aria-live="polite">
            {changedFromSchedule
              ? t('scoreboard.actualStartRemarkHint', { label: t('scoreboard.actualStartTime'), time, scheduled: scheduledClock })
              : t('scoreboard.scheduledStartHint')}
          </p>
        )}
        {changedFromSchedule && !problem && (
          <div style={{ textAlign: 'left', marginBottom: '20px' }}>
            <label htmlFor="set-start-reason" className="text-sm font-medium" style={{ display: 'block', marginBottom: '6px' }}>
              {t('scoreboard.actualStartReasonLabel')}
            </label>
            <input
              id="set-start-reason"
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleConfirm() }}
              placeholder={t('scoreboard.actualStartReasonPlaceholder')}
              maxLength={200}
              aria-required="true"
              aria-invalid={reasonMissing}
              autoComplete="off"
              style={{ width: '100%', minHeight: '44px', padding: '8px 10px', borderRadius: '8px', border: `1px solid ${reasonMissing ? 'var(--ov-danger-text)' : 'var(--border)'}`, background: 'var(--ov-card)', color: 'var(--text)', fontSize: '16px' }}
            />
            {reasonMissing && (
              <p className="text-xs text-stone-500" style={{ marginTop: '4px' }}>{t('scoreboard.actualStartReasonRequired')}</p>
            )}
          </div>
        )}
        {!fromSchedule && setIndex === 1 && (
          <p className="text-sm text-stone-600" style={{ marginTop: '-12px', marginBottom: '20px' }}>
            {t('scoreboard.noScheduledStartHint')}
          </p>
        )}
        <div style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
          <SbButton variant="positive" onClick={handleConfirm} disabled={!time || reasonMissing || !!problem}>
            {t('common.confirm')}
          </SbButton>
          <SbButton onClick={onCancel}>
            {t('common.cancel')}
          </SbButton>
        </div>
      </div>
    </Modal>
  )
}
