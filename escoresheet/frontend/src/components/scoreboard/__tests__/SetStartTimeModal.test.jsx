// Set 1 start time (owner 18.12.2026): the scheduled time stays the default,
// and 10+ minutes from the clock "Now" is offered beside it; a
// start that has not happened yet cannot be confirmed (final tests 18.12.2026:
// "Start 21:00 · End 14:37 · Duration empty" was approvable).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, fireEvent, screen, cleanup } from '@testing-library/react'
import '../../../i18n'
import SetStartTimeModal from '../SetStartTimeModal'

afterEach(cleanup)
const NOW = new Date('2026-12-18T13:37:00Z') // 14:37 in Zürich
const button = (re) => screen.getAllByRole('button').find(b => re.test(b.textContent))

describe('SetStartTimeModal', () => {
  it('scheduled 21:00 at 14:37: two big choices, Scheduled first, Now chosen (21:00 is still ahead); Scheduled cannot be confirmed, Now can', () => {
    const onConfirm = vi.fn()
    render(<SetStartTimeModal setIndex={1} defaultTime="2026-12-18T20:00:00.000Z" fromSchedule now={NOW} onConfirm={onConfirm} onCancel={() => {}} />)
    expect(screen.getByTestId('set-start-choice')).toBeTruthy()
    expect([...screen.getByTestId('set-start-choice').children].map(b => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['Scheduled 21:00', 'false'], ['Now 14:37', 'true']])
    fireEvent.click(button(/^Scheduled 21:00$/))
    expect(screen.getByTestId('set-start-future').textContent).toContain('21:00')
    expect(button(/^Confirm$/)).toBeDisabled()
    fireEvent.click(button(/^Now 14:37$/))
    expect(screen.queryByTestId('set-start-future')).toBeNull()
    // a time other than the scheduled one needs its reason, as before
    expect(button(/^Confirm$/)).toBeDisabled()
    fireEvent.change(screen.getByRole('textbox', { name: /reason|why/i }), { target: { value: 'Hall free early' } })
    fireEvent.click(button(/^Confirm$/))
    expect(onConfirm).toHaveBeenCalledWith('2026-12-18T13:37:00.000Z', 'Hall free early')
  })

  it('scheduled 13:00 at 14:37: Scheduled is chosen and can be confirmed at once', () => {
    const onConfirm = vi.fn()
    render(<SetStartTimeModal setIndex={1} defaultTime="2026-12-18T12:00:00.000Z" fromSchedule now={NOW} onConfirm={onConfirm} onCancel={() => {}} />)
    expect([...screen.getByTestId('set-start-choice').children].map(b => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['Scheduled 13:00', 'true'], ['Now 14:37', 'false']])
    fireEvent.click(button(/^Confirm$/))
    expect(onConfirm).toHaveBeenCalledWith('2026-12-18T12:00:00.000Z', '')
  })

  it('scheduled 14:30 at 14:37: prefilled with the scheduled time, as before', () => {
    const onConfirm = vi.fn()
    render(<SetStartTimeModal setIndex={1} defaultTime="2026-12-18T13:30:00.000Z" fromSchedule now={NOW} onConfirm={onConfirm} onCancel={() => {}} />)
    expect(screen.queryByTestId('set-start-choice')).toBeNull()
    fireEvent.click(button(/^Confirm$/))
    expect(onConfirm).toHaveBeenCalledWith('2026-12-18T13:30:00.000Z', '')
  })

  it('set 2 proposed a few minutes ahead (the interval) is fine; an hour ahead is refused', () => {
    const onConfirm = vi.fn()
    const { unmount } = render(<SetStartTimeModal setIndex={2} defaultTime="2026-12-18T13:45:00.000Z" now={NOW} onConfirm={onConfirm} onCancel={() => {}} />)
    fireEvent.click(button(/^Confirm$/))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    unmount()
    render(<SetStartTimeModal setIndex={2} defaultTime="2026-12-18T14:45:00.000Z" now={NOW} onConfirm={onConfirm} onCancel={() => {}} />)
    expect(screen.getByTestId('set-start-future')).toBeTruthy()
    expect(button(/^Confirm$/)).toBeDisabled()
  })
})
