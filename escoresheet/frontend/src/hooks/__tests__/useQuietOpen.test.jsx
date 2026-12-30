import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { QUIET_OPEN_MS, useQuietOpen } from '../useQuietOpen'

afterEach(() => vi.useRealTimers())

describe('useQuietOpen: the next dialog is drawn once its content is there', () => {
  it('ready: shown, said once; a later load does not hide it', () => {
    const onShown = vi.fn()
    const { result, rerender } = renderHook(({ ready }) => useQuietOpen(ready, onShown), { initialProps: { ready: false } })
    expect(result.current).toBe(false)
    expect(onShown).not.toHaveBeenCalled()
    rerender({ ready: true })
    expect(result.current).toBe(true)
    rerender({ ready: false })
    expect(result.current).toBe(true)
    expect(onShown).toHaveBeenCalledTimes(1)
  })
  it('a slow answer: shown after a moment; without onShown at once', () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useQuietOpen(false, () => {}))
    act(() => { vi.advanceTimersByTime(QUIET_OPEN_MS) })
    expect(result.current).toBe(true)
    expect(renderHook(() => useQuietOpen(false)).result.current).toBe(true)
  })
})
