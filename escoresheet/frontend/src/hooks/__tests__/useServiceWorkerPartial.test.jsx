import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useServiceWorker, applyUpdateAtStart } from '../useServiceWorker'

// 24.12.2026, livescore 26.12.14, Chrome 143 on Windows, two guest devices:
// navigator.serviceWorker was there, getRegistration was not a function. The
// call in the hook's effect threw, and the whole page became the crash screen.
const originalSW = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')
function stubServiceWorker(value) {
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value })
}

afterEach(() => {
  if (originalSW) Object.defineProperty(navigator, 'serviceWorker', originalSW)
  else delete navigator.serviceWorker
  vi.useRealTimers()
})

describe('a browser whose navigator.serviceWorker is incomplete', () => {
  it.each([['an empty object', {}], ['undefined', undefined]])('useServiceWorker: %s, the page mounts without updates', (_, value) => {
    vi.useFakeTimers()
    stubServiceWorker(value)
    const { result, unmount } = renderHook(() => useServiceWorker())
    expect(result.current.needRefresh).toBe(false)
    expect(result.current.offlineReady).toBe(false)
    // nor does the check every 5 minutes throw
    expect(() => vi.advanceTimersByTime(5 * 60 * 1000)).not.toThrow()
    unmount()
  })

  it('useServiceWorker: a complete one still reports a waiting update', async () => {
    const reg = { waiting: {}, addEventListener: vi.fn(), removeEventListener: vi.fn() }
    stubServiceWorker({ getRegistration: vi.fn(async () => reg) })
    const { result, unmount } = renderHook(() => useServiceWorker())
    await act(async () => {})
    expect(result.current.needRefresh).toBe(true)
    unmount()
  })

  it('applyUpdateAtStart does nothing', () => {
    const apply = vi.fn()
    expect(() => applyUpdateAtStart({ sw: {}, apply, allowed: () => true, note: () => {}, graceMs: 1 })).not.toThrow()
    expect(apply).not.toHaveBeenCalled()
  })
})
