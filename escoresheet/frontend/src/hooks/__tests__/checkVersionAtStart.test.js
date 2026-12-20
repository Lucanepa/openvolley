import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  checkVersionAtStart, getStartVersion, resetStartVersionForTests, applyServiceWorkerUpdate,
  updatedOnItsOwn, noteAutoApply, AUTO_UPDATE_KEY, UPDATE_DEFERRED, resetUpdateChannelForTests
} from '../useServiceWorker'

// 08.12.2026: a scorer's phone started 3.3.6, switched to a 3.4.2 that had
// waited since November, and only half an hour later to 26.12.1. The web app
// now asks for a newer build at start and applies it before the scorer works;
// the start-up check's Version row says what happened.

function fakeWindow() {
  const listeners = {}
  return {
    listeners,
    document: { body: { inert: false }, documentElement: null, getElementById: () => null },
    addEventListener: vi.fn((t, fn) => { listeners[t] = fn }),
    removeEventListener: vi.fn((t) => { delete listeners[t] })
  }
}

// A registration: update() finds `newBuild` (a worker that installs at once
// or when `finish()` is called), or nothing; `waiting` is a worker already waiting
function fakeServiceWorker({ waiting = null, newBuild = false, installAtOnce = true, updateFails = false, controller = {} } = {}) {
  const reg = { waiting, installing: null }
  const installing = { state: 'installing', handlers: [], addEventListener(t, fn) { this.handlers.push(fn) }, removeEventListener() {} }
  const finish = () => {
    installing.state = 'installed'
    if (reg.waiting) reg.waiting.state = 'redundant'
    reg.waiting = installing
    reg.installing = null
    installing.handlers.forEach((fn) => fn())
  }
  reg.update = vi.fn(async () => {
    if (updateFails) throw new TypeError('Failed to fetch')
    if (!newBuild) return
    reg.installing = installing
    if (installAtOnce) setTimeout(finish, 0)
  })
  const sw = { controller, getRegistration: vi.fn(async () => reg) }
  return { sw, reg, installing, finish }
}

const label = async () => '26.12.9'

beforeEach(() => {
  sessionStorage.clear()
  resetStartVersionForTests()
})

describe('checkVersionAtStart', () => {
  it('up to date: says so with this build, applies nothing', async () => {
    const { sw, reg } = fakeServiceWorker()
    const apply = vi.fn()
    await checkVersionAtStart({ win: fakeWindow(), sw, apply, label })
    expect(reg.update).toHaveBeenCalledTimes(1)
    expect(getStartVersion()).toEqual({ status: 'current', version: '0.0.0-test' })
    expect(apply).not.toHaveBeenCalled()
  })

  it('asks at once: update() before anything else, the row checking meanwhile', async () => {
    const { sw, reg } = fakeServiceWorker()
    const run = checkVersionAtStart({ win: fakeWindow(), sw, label })
    expect(getStartVersion().status).toBe('checking')
    await run
    expect(reg.update).toHaveBeenCalledTimes(1)
  })

  it('a newer build found at start is installed, then applied once, taps held until the reload', async () => {
    const win = fakeWindow()
    const { sw } = fakeServiceWorker({ newBuild: true })
    let row = null
    let inert = null
    const apply = vi.fn(() => { row = getStartVersion(); inert = win.document.body.inert })
    await checkVersionAtStart({ win, sw, apply, label })
    expect(apply).toHaveBeenCalledTimes(1)
    expect(row).toEqual({ status: 'updating', version: '26.12.9' })
    expect(inert).toBe(true)
    expect(Number(sessionStorage.getItem(AUTO_UPDATE_KEY))).toBeGreaterThan(0)
  })

  it('no reload loop: the reloaded page with the build still waiting leaves it to the Home banner', async () => {
    noteAutoApply() // the try a moment ago
    const apply = vi.fn()
    await checkVersionAtStart({ win: fakeWindow(), sw: fakeServiceWorker({ waiting: { state: 'installed' } }).sw, apply, label })
    expect(apply).not.toHaveBeenCalled()
    expect(getStartVersion()).toEqual({ status: 'available', version: '26.12.9' })
  })

  it('a match open in this tab: not applied, the row says after the match (the banner offers it later)', async () => {
    const apply = vi.fn()
    await checkVersionAtStart({ win: fakeWindow(), sw: fakeServiceWorker({ newBuild: true }).sw, apply, label, isBusy: () => true })
    expect(apply).not.toHaveBeenCalled()
    expect(getStartVersion()).toEqual({ status: 'later', version: '26.12.9' })
  })

  it('a match open in another tab (UPDATE_DEFERRED): taps work again, the row says after the match', async () => {
    const win = fakeWindow()
    const apply = vi.fn(async () => UPDATE_DEFERRED)
    await checkVersionAtStart({ win, sw: fakeServiceWorker({ newBuild: true }).sw, apply, label })
    expect(apply).toHaveBeenCalledTimes(1)
    expect(win.document.body.inert).toBe(false)
    expect(getStartVersion().status).toBe('later')
  })

  it("a tap on the check's own buttons does not stop it; a tap on the app does", async () => {
    const inCheck = { closest: (sel) => (sel === '[data-startup-check]' ? {} : null) }
    const onApp = { closest: () => null }

    let w = fakeServiceWorker({ newBuild: true, installAtOnce: false })
    let win = fakeWindow()
    let apply = vi.fn()
    let run = checkVersionAtStart({ win, sw: w.sw, apply, label })
    await vi.waitFor(() => expect(getStartVersion().status).toBe('updating'))
    win.listeners.pointerdown({ target: inCheck })
    win.listeners.keydown({ target: inCheck })
    w.finish()
    await run
    expect(apply).toHaveBeenCalledTimes(1)

    sessionStorage.clear()
    w = fakeServiceWorker({ newBuild: true, installAtOnce: false })
    win = fakeWindow()
    apply = vi.fn()
    run = checkVersionAtStart({ win, sw: w.sw, apply, label })
    await vi.waitFor(() => expect(getStartVersion().status).toBe('updating'))
    win.listeners.pointerdown({ target: onApp })
    w.finish()
    await run
    expect(apply).not.toHaveBeenCalled()
    expect(getStartVersion().status).toBe('available')
    expect(win.document.body.inert).toBe(false)
  })

  it('offline: the row says so at once, nothing applied, nothing held', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const win = fakeWindow()
    const apply = vi.fn()
    await checkVersionAtStart({ win, sw: fakeServiceWorker({ updateFails: true, waiting: { state: 'installed' } }).sw, apply, label })
    expect(getStartVersion().status).toBe('offline')
    expect(apply).not.toHaveBeenCalled()
    expect(win.document.body.inert).toBe(false)
    vi.restoreAllMocks()
  })

  it('no answer in time: could not check, nothing waits for it', async () => {
    const { sw, reg } = fakeServiceWorker()
    reg.update = () => new Promise(() => {})
    await checkVersionAtStart({ win: fakeWindow(), sw, apply: vi.fn(), label, checkMs: 20 })
    expect(getStartVersion().status).toBe('error')
  })

  it('first visit: update() refused while the first install runs, version.json answers: up to date, not could not check', async () => {
    // prod 20.12.2026: Chrome rejects update() with InvalidStateError during the first install
    const fetchSpy = vi.fn(async () => ({ ok: true, json: async () => ({ version: '26.12.9' }) }))
    vi.stubGlobal('fetch', fetchSpy)
    const { sw, reg } = fakeServiceWorker({ controller: null })
    reg.update = vi.fn(async () => { throw new DOMException('invalid state', 'InvalidStateError') })
    await checkVersionAtStart({ win: fakeWindow(), sw, apply: vi.fn(), label })
    expect(fetchSpy).toHaveBeenCalled()
    expect(getStartVersion()).toEqual({ status: 'current', version: '0.0.0-test' })
    vi.unstubAllGlobals()
  })

  it('no worker in control (a first visit): this page came from the network, up to date', async () => {
    const apply = vi.fn()
    await checkVersionAtStart({ win: fakeWindow(), sw: fakeServiceWorker({ newBuild: true, controller: null }).sw, apply, label })
    expect(apply).not.toHaveBeenCalled()
    expect(getStartVersion().status).toBe('current')
  })
})

describe('an old build waiting while a newer one is out (08.12.2026)', () => {
  const originalLocation = window.location
  const originalSW = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')
  afterEach(() => {
    Object.defineProperty(window, 'location', { value: originalLocation, configurable: true, writable: true })
    if (originalSW) Object.defineProperty(navigator, 'serviceWorker', originalSW)
    else delete navigator.serviceWorker
    resetUpdateChannelForTests()
    vi.restoreAllMocks()
  })

  function stub({ installAtOnce }) {
    const old = { state: 'installed', postMessage: vi.fn() }
    const fake = fakeServiceWorker({ waiting: old, newBuild: true, installAtOnce })
    let onControllerChange = () => {}
    fake.installing.postMessage = vi.fn(() => onControllerChange())
    fake.sw.addEventListener = vi.fn((t, fn) => { if (t === 'controllerchange') onControllerChange = fn })
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: fake.sw })
    const replace = vi.fn()
    Object.defineProperty(window, 'location', { value: { href: 'https://app.test/', replace }, configurable: true, writable: true })
    return { ...fake, old, replace }
  }

  it('the update at start ends in the newest build, not in the one waiting', async () => {
    const { sw, installing, old, replace } = stub({ installAtOnce: true })
    await checkVersionAtStart({ win: fakeWindow(), sw, label, apply: () => applyServiceWorkerUpdate({ notify: false, askOtherTabs: async () => false }) })
    expect(installing.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
    expect(old.postMessage).not.toHaveBeenCalled()
    expect(replace).toHaveBeenCalledTimes(1)
  })

  it('Refresh on the banner too: a build still installing wins over the old one waiting', async () => {
    const { reg, installing, old, finish, replace } = stub({ installAtOnce: false })
    await reg.update()
    setTimeout(finish, 10)
    await applyServiceWorkerUpdate({ notify: false, askOtherTabs: async () => false })
    expect(installing.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
    expect(old.postMessage).not.toHaveBeenCalled()
    expect(replace).toHaveBeenCalledTimes(1)
  })
})

describe('updatedOnItsOwn (the activity log: app.update atStart)', () => {
  it('true right after this tab applied an update on its own, not otherwise', () => {
    expect(updatedOnItsOwn()).toBe(false)
    noteAutoApply()
    expect(updatedOnItsOwn()).toBe(true)
    expect(updatedOnItsOwn({ storage: null })).toBe(false)
  })
})
