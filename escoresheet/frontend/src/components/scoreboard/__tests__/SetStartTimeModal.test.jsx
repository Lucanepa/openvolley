// Set 1 start time (owner 18.12.2026): the scheduled time stays the default,
// and more than 3 minutes from the clock "Now" is offered beside it. No time is
// refused (owner 30.12.2026).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, fireEvent, screen, cleanup } from '@testing-library/react'
import '../../../i18n'
import SetStartTimeModal from '../SetStartTimeModal'

afterEach(cleanup)
const NOW = new Date('2026-12-18T13:37:40Z') // 14:37 in Zürich
const button = (re) => screen.getAllByRole('button').find(b => re.test(b.textContent))

describe('SetStartTimeModal', () => {
  const choices = () => [...screen.getByTestId('set-start-choice').children].map(b => [b.textContent, b.getAttribute('aria-pressed')])

  it('scheduled 21:00 at 14:37: Scheduled first and chosen, confirmed as it is; nothing is refused or explained', () => {
    const onConfirm = vi.fn()
    render(<SetStartTimeModal setIndex={1} defaultTime="2026-12-18T20:00:00.000Z" fromSchedule now={NOW} onConfirm={onConfirm} onCancel={() => {}} />)
    expect(choices()).toEqual([['Scheduled 21:00', 'true'], ['Now 14:37', 'false']])
    expect(document.querySelector('[role=alert]')).toBeNull()
    fireEvent.click(button(/^Confirm$/))
    expect(onConfirm).toHaveBeenCalledWith('2026-12-18T20:00:00.000Z', '')
  })

  it('Now instead of the scheduled time: only its reason is asked', () => {
    const onConfirm = vi.fn()
    render(<SetStartTimeModal setIndex={1} defaultTime="2026-12-18T20:00:00.000Z" fromSchedule now={NOW} onConfirm={onConfirm} onCancel={() => {}} />)
    fireEvent.click(button(/^Now 14:37$/))
    expect(button(/^Confirm$/)).toBeDisabled()
    fireEvent.change(screen.getByRole('textbox', { name: /reason|why/i }), { target: { value: 'Hall free early' } })
    fireEvent.click(button(/^Confirm$/))
    expect(onConfirm).toHaveBeenCalledWith('2026-12-18T13:37:00.000Z', 'Hall free early')
  })

  it('more than 3 minutes apart (14:33 at 14:37): both', () => {
    render(<SetStartTimeModal setIndex={1} defaultTime="2026-12-18T13:33:00.000Z" fromSchedule now={NOW} onConfirm={() => {}} onCancel={() => {}} />)
    expect(choices()).toEqual([['Scheduled 14:33', 'true'], ['Now 14:37', 'false']])
  })

  it.each([['14:34', '2026-12-18T13:34:00.000Z'], ['14:40', '2026-12-18T13:40:00.000Z']])('scheduled %s at 14:37, within 3 minutes: only the scheduled time', (clock, iso) => {
    const onConfirm = vi.fn()
    render(<SetStartTimeModal setIndex={1} defaultTime={iso} fromSchedule now={NOW} onConfirm={onConfirm} onCancel={() => {}} />)
    expect(choices()).toEqual([[`Scheduled ${clock}`, 'true']])
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(button(/^Confirm$/))
    expect(onConfirm).toHaveBeenCalledWith(iso, '')
  })
})
