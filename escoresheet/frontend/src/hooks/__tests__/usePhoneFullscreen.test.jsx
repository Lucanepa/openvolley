// The phone scoreboard in a browser opens full screen and sideways (owner
// 02.01.2027): with the tap that led here, else with the next one; once left,
// only the button offers it again. An iPhone's browser cannot.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { renderHook, act, fireEvent, cleanup } from '@testing-library/react'
import { usePhoneFullscreen } from '../usePhoneFullscreen'

const define = (object, key, value) => Object.defineProperty(object, key, { value, configurable: true, writable: true })
function browser({ enabled = true, width = 360, height = 780, allowed = true } = {}) {
  define(window.screen, 'width', width); define(window.screen, 'height', height)
  define(document, 'fullscreenEnabled', enabled); define(document, 'fullscreenElement', null)
  const b = { allowed, lock: vi.fn(() => Promise.resolve()) }
  define(window.screen, 'orientation', { lock: b.lock })
  b.set = (on) => { document.fullscreenElement = on ? document.documentElement : null; fireEvent(document, new Event('fullscreenchange')) }
  b.request = vi.fn(async () => { if (!b.allowed) throw new TypeError('no user gesture'); b.set(true) })
  define(document.documentElement, 'requestFullscreen', b.request)
  return b
}
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

afterEach(() => {
  cleanup()
  for (const k of ['fullscreenEnabled', 'fullscreenElement']) delete document[k]
  delete document.documentElement.requestFullscreen
  for (const k of ['width', 'height', 'orientation']) delete window.screen[k]
})

describe('usePhoneFullscreen', () => {
  it('goes full screen and turns sideways at once while the last tap counts', async () => {
    const b = browser()
    const { result } = renderHook(() => usePhoneFullscreen())
    await settle()
    expect(b.request).toHaveBeenCalledTimes(1)
    expect(b.lock).toHaveBeenCalledWith('landscape')
    expect(result.current.offer).toBe(false)
  })

  it('without a tap: offers the button and goes with the next tap, only once', async () => {
    const b = browser({ allowed: false })
    const { result } = renderHook(() => usePhoneFullscreen())
    await settle()
    expect(result.current.offer).toBe(true)
    b.allowed = true
    fireEvent.click(document.body)
    await settle()
    expect(result.current.offer).toBe(false)
    // the user leaves it: no tap brings it back, the button does
    act(() => b.set(false))
    fireEvent.click(document.body)
    await settle()
    expect(b.request).toHaveBeenCalledTimes(2)
    expect(result.current.offer).toBe(true)
    act(() => result.current.enter())
    await settle()
    expect(result.current.offer).toBe(false)
  })

  it.each([['an iPhone (no full screen for pages)', { enabled: false }], ['a tablet or computer', { width: 1280, height: 800 }]])('%s: nothing, no button', async (_, setup) => {
    const b = browser(setup)
    const { result } = renderHook(() => usePhoneFullscreen())
    await settle()
    expect(b.request).not.toHaveBeenCalled()
    expect(result.current.offer).toBe(false)
  })
})
