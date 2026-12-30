import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import '../../i18n'
import { ClockButton, handAngles } from '../BigClock'

describe('the big clock', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 30, 15, 0, 58)) })
  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('the hands', () => {
    expect(handAngles(new Date(2026, 0, 1, 3, 0, 0))).toEqual({ hour: 90, minute: 0, second: 0 })
    expect(handAngles(new Date(2026, 0, 1, 18, 30, 15))).toMatchObject({ second: 90, minute: 181.5 })
  })

  it('opens from the clock, ticks each second, closes on Escape and lets no key through', () => {
    const under = vi.fn()
    const strip = vi.fn()
    document.addEventListener('keydown', under)
    render(<div onClick={strip}><ClockButton>30/12/2026</ClockButton></div>)
    expect(screen.queryByTestId('big-clock')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Big clock' }))
    expect(strip).not.toHaveBeenCalled()
    expect(screen.getByRole('timer')).toHaveTextContent('15:00:58')
    act(() => { vi.advanceTimersByTime(2000) })
    expect(screen.getByRole('timer')).toHaveTextContent('15:01:00')
    expect(screen.getByTestId('big-clock-face').querySelector('[data-hand=second]').getAttribute('transform')).toBe('rotate(0)')
    fireEvent.keyDown(document.body, { key: 'a' })
    expect(under).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByTestId('big-clock')).toBeNull()
    document.removeEventListener('keydown', under)
  })
})
