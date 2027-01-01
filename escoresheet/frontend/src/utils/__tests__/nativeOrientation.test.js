import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const calls = []
const so = {
  orientation: vi.fn(async () => ({ type: 'portrait-primary' })),
  lock: vi.fn(async ({ orientation }) => {
    await new Promise((r) => setTimeout(r, 5))
    calls.push(`lock:${orientation}`)
  }),
  unlock: vi.fn(async () => { calls.push('unlock') }),
}
// Like a real Capacitor plugin: a Proxy that answers every property with a
// native call, `then` included (one that never settles here).
const pluginProxy = new Proxy(so, {
  get: (target, prop) => (prop in target ? target[prop] : () => new Promise(() => {}))
})
vi.mock('@capacitor/screen-orientation', () => ({ ScreenOrientation: pluginProxy }))

const { lockLandscape, lockPortrait, restOrientation, unlockOrientation } = await import('../nativeOrientation')

describe('nativeOrientation', () => {
  beforeEach(() => {
    calls.length = 0
    vi.clearAllMocks()
  })
  afterEach(() => {
    delete window.Capacitor
  })

  it('does nothing in a browser', async () => {
    await lockLandscape()
    await lockPortrait()
    await unlockOrientation()
    expect(so.lock).not.toHaveBeenCalled()
    expect(so.unlock).not.toHaveBeenCalled()
  })

  describe('in the native app', () => {
    beforeEach(() => {
      window.Capacitor = { isNativePlatform: () => true }
    })

    it('locks landscape on the side the tablet is on, then unlocks', async () => {
      const orientation = { type: 'portrait-primary' }
      Object.defineProperty(window.screen, 'orientation', { value: orientation, configurable: true })
      await lockLandscape()
      expect(so.lock).toHaveBeenCalledWith({ orientation: 'landscape' })
      orientation.type = 'landscape-secondary'
      await lockLandscape()
      expect(so.lock).toHaveBeenLastCalledWith({ orientation: 'landscape-secondary' })
      delete window.screen.orientation
      await unlockOrientation()
      expect(so.unlock).toHaveBeenCalledTimes(1)
      // The plugin's own orientation() is wrong on landscape-natural tablets
      expect(so.orientation).not.toHaveBeenCalled()
    })

    it('locks portrait (the referee view) on the side the device is on', async () => {
      const orientation = { type: 'landscape-primary' }
      Object.defineProperty(window.screen, 'orientation', { value: orientation, configurable: true })
      await lockPortrait()
      expect(so.lock).toHaveBeenCalledWith({ orientation: 'portrait' })
      orientation.type = 'portrait-secondary'
      await lockPortrait()
      expect(so.lock).toHaveBeenLastCalledWith({ orientation: 'portrait-secondary' })
      delete window.screen.orientation
      await lockPortrait()
      expect(so.lock).toHaveBeenLastCalledWith({ orientation: 'portrait' })
    })

    it('away from a scoreboard a phone is upright, a tablet rotates freely', async () => {
      const size = { width: window.screen.width, height: window.screen.height }
      const setScreen = (width, height) => {
        Object.defineProperty(window.screen, 'width', { value: width, configurable: true })
        Object.defineProperty(window.screen, 'height', { value: height, configurable: true })
      }
      setScreen(844, 390)
      await restOrientation()
      setScreen(1280, 800)
      await restOrientation()
      setScreen(size.width, size.height)
      expect(calls).toEqual(['lock:portrait', 'unlock'])
    })

    it('an unlock sent while the lock is in flight runs after it', async () => {
      lockLandscape()
      await unlockOrientation()
      expect(calls).toEqual(['lock:landscape', 'unlock'])
    })

    it('a failed lock does not block the unlock', async () => {
      so.lock.mockRejectedValueOnce(new Error('not supported'))
      await lockLandscape()
      await unlockOrientation()
      expect(so.unlock).toHaveBeenCalledTimes(1)
    })
  })
})
