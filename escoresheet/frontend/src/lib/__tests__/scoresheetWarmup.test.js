// The match-end scoresheet's offline copy installed at Match setup (owner
// 28.11.2026): online once per release, in the background, nothing in the
// native apps or where one service worker serves every page. The service
// worker and the caches are fakes (as in prepareOffline.dexie.test.js).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { SCORESHEET_WARM_KEY, currentRelease, scheduleScoresheetWarmUp, scoresheetWarmUpBlocker, warmUpScoresheet } from '../scoresheetWarmup'

const ORIGIN = 'https://app.example.org'
const SCOPE = `${ORIGIN}/scoresheet/`
const WIN = { location: { href: `${ORIGIN}/` } }
const RELEASE = '26.11.10+abc1234'

const memory = (init = {}) => {
  const m = new Map(Object.entries(init))
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m }
}
const page = (dir) => `<!doctype html><html><head>
  <script type="module" crossorigin src="${dir}assets/index-abc.js"></script>
  <link rel="stylesheet" crossorigin href="${dir}assets/index-ghi.css">
  <script id="vite-plugin-pwa:register-sw" src="${dir}registerSW.js"></script></head><body></body></html>`
const filesOf = (dir) => [`${dir}index.html`, `${dir}assets/index-abc.js`, `${dir}assets/index-ghi.css`, `${dir}registerSW.js`]
const fakeCaches = (paths = []) => {
  const held = new Set(paths.map((p) => `${ORIGIN}${p}`))
  return {
    held,
    add: (ps) => ps.forEach((p) => held.add(`${ORIGIN}${p}`)),
    match: vi.fn(async (url, opts) => {
      const key = opts?.ignoreSearch ? String(url).replace(/[?#].*$/, '') : String(url)
      if (!held.has(key)) return undefined
      return { text: async () => page(key.endsWith('/scoresheet/index.html') ? '/scoresheet/' : '/') }
    })
  }
}
// the browser's service worker container: the app's worker in charge; the
// scoresheet's registered on register() and installed (its precache in) a moment later
const container = (cachesApi, { own = null, fail = false } = {}) => {
  const sw = {
    controller: {},
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getRegistration: vi.fn(async () => own || { scope: `${ORIGIN}/`, installing: null, active: {}, update: vi.fn() }),
    register: vi.fn(async (url, { scope }) => {
      if (fail) throw new Error('404')
      const reg = { scope, installing: {}, waiting: null, active: null, update: vi.fn(async () => {}) }
      setTimeout(() => { reg.installing = null; cachesApi.add(filesOf('/scoresheet/')); reg.active = {} }, 10)
      own = reg
      return reg
    })
  }
  return sw
}
// the web, online, the app's worker in charge
const web = (over = {}) => ({ win: WIN, nav: { serviceWorker: { controller: {} }, onLine: true }, storage: memory(), localServer: () => false, release: RELEASE, ...over })

afterEach(() => {
  delete window.Capacitor
  vi.useRealTimers()
})

describe('the scoresheet\'s offline copy at Match setup', () => {
  it('goes on the web, online, with the app\'s service worker in charge, not done for this release', () => {
    expect(scoresheetWarmUpBlocker(web())).toBeNull()
    // the release: this build's version and commit
    expect(currentRelease()).toMatch(/^0\.0\.0-test/)
  })

  it('native apps and the hall\'s server: nothing to do (they carry or serve the scoresheet)', async () => {
    window.Capacitor = { isNativePlatform: () => true }
    expect(scoresheetWarmUpBlocker(web())).toBe('native')
    delete window.Capacitor
    expect(scoresheetWarmUpBlocker(web({ win: { ...WIN, __TAURI_INTERNALS__: { invoke: () => {} } } }))).toBe('native')
    expect(scoresheetWarmUpBlocker(web({ win: { ...WIN, electronAPI: {} } }))).toBe('native')
    expect(scoresheetWarmUpBlocker(web({ localServer: () => true }))).toBe('local')
    // so Match setup schedules nothing there
    vi.useFakeTimers()
    const start = vi.fn()
    expect(scheduleScoresheetWarmUp({ delayMs: 10, blocker: () => scoresheetWarmUpBlocker(web({ win: { ...WIN, electronAPI: {} } })), start })).toBe(false)
    vi.advanceTimersByTime(60000)
    expect(start).not.toHaveBeenCalled()
  })

  it('offline, or without the app\'s service worker: skipped (the next Match setup tries again)', () => {
    expect(scoresheetWarmUpBlocker(web({ nav: { serviceWorker: { controller: {} }, onLine: false } }))).toBe('offline')
    expect(scoresheetWarmUpBlocker(web({ nav: { serviceWorker: { controller: null }, onLine: true } }))).toBe('no-service-worker')
    expect(scoresheetWarmUpBlocker(web({ nav: { onLine: true } }))).toBe('no-service-worker')
    vi.useFakeTimers()
    const start = vi.fn()
    scheduleScoresheetWarmUp({ delayMs: 10, blocker: () => 'offline', start })
    vi.advanceTimersByTime(60000)
    expect(start).not.toHaveBeenCalled()
  })

  it('already installed for this release: skipped; a copy of an earlier release: brought to this one', () => {
    expect(scoresheetWarmUpBlocker(web({ storage: memory({ [SCORESHEET_WARM_KEY]: RELEASE }) }))).toBe('done')
    expect(scoresheetWarmUpBlocker(web({ storage: memory({ [SCORESHEET_WARM_KEY]: '26.11.9+0ff1ce0' }) }))).toBeNull()
    // storage refused (private mode): installed again, the worker's own check keeps it cheap
    expect(scoresheetWarmUpBlocker(web({ storage: { getItem: () => { throw new Error('denied') } } }))).toBeNull()
  })

  it('online, never opened: its worker is installed once, then the release is noted and the next Match setup skips', async () => {
    const cachesApi = fakeCaches(filesOf('/'))
    const sw = container(cachesApi)
    const storage = memory()
    const nav = { serviceWorker: sw, onLine: true }
    const log = vi.fn()
    expect(await warmUpScoresheet({ win: WIN, nav, cachesApi, storage, release: RELEASE, log })).toBe('ready')
    expect(sw.register).toHaveBeenCalledTimes(1)
    expect(sw.register).toHaveBeenCalledWith(`${SCOPE}sw.js`, { scope: SCOPE })
    expect(cachesApi.held.has(`${SCOPE}index.html`)).toBe(true)
    expect(storage.map.get(SCORESHEET_WARM_KEY)).toBe(RELEASE)
    // the next Match setup: done for this release, nothing scheduled, nothing installed
    expect(scoresheetWarmUpBlocker({ win: WIN, nav, storage, localServer: () => false, release: RELEASE })).toBe('done')
    vi.useFakeTimers()
    const start = vi.fn()
    expect(scheduleScoresheetWarmUp({ delayMs: 10, blocker: () => scoresheetWarmUpBlocker({ win: WIN, nav, storage, localServer: () => false, release: RELEASE }), start })).toBe(false)
    vi.advanceTimersByTime(60000)
    expect(start).not.toHaveBeenCalled()
    expect(sw.register).toHaveBeenCalledTimes(1)
  })

  it('its worker from an earlier release: brought to this one (update), nothing registered again', async () => {
    const cachesApi = fakeCaches([...filesOf('/'), ...filesOf('/scoresheet/')])
    const own = { scope: SCOPE, installing: null, waiting: null, active: {}, update: vi.fn(async () => {}) }
    const sw = container(cachesApi, { own })
    const storage = memory({ [SCORESHEET_WARM_KEY]: '26.11.9+0ff1ce0' })
    expect(await warmUpScoresheet({ win: WIN, nav: { serviceWorker: sw, onLine: true }, cachesApi, storage, release: RELEASE, log: () => {} })).toBe('ready')
    expect(own.update).toHaveBeenCalledTimes(1)
    expect(sw.register).not.toHaveBeenCalled()
    expect(storage.map.get(SCORESHEET_WARM_KEY)).toBe(RELEASE)
  })

  it('its worker not brought to this release (update not reached): the earlier copy stays, the release is not noted', async () => {
    const cachesApi = fakeCaches([...filesOf('/'), ...filesOf('/scoresheet/')])
    const own = { scope: SCOPE, installing: null, waiting: null, active: {}, update: vi.fn(async () => { throw new Error('Failed to fetch') }) }
    const sw = container(cachesApi, { own })
    const storage = memory({ [SCORESHEET_WARM_KEY]: '26.11.9+0ff1ce0' })
    const nav = { serviceWorker: sw, onLine: true }
    expect(await warmUpScoresheet({ win: WIN, nav, cachesApi, storage, release: RELEASE, log: () => {} })).toBe('failed')
    expect(storage.map.get(SCORESHEET_WARM_KEY)).toBe('26.11.9+0ff1ce0')
    expect(sw.register).not.toHaveBeenCalled()
    // so the next Match setup tries again, and once update() is reached the release is noted
    expect(scoresheetWarmUpBlocker({ win: WIN, nav, storage, localServer: () => false, release: RELEASE })).toBeNull()
    own.update.mockResolvedValue(undefined)
    expect(await warmUpScoresheet({ win: WIN, nav, cachesApi, storage, release: RELEASE, log: () => {} })).toBe('ready')
    expect(storage.map.get(SCORESHEET_WARM_KEY)).toBe(RELEASE)
  })

  it('one service worker for every page: the scoresheet is in the app\'s precache, nothing installed', async () => {
    const cachesApi = fakeCaches([...filesOf('/'), ...filesOf('/scoresheet/')])
    const sw = container(cachesApi)
    expect(await warmUpScoresheet({ win: WIN, nav: { serviceWorker: sw, onLine: true }, cachesApi, storage: memory(), release: RELEASE, log: () => {} })).toBe('ready')
    expect(sw.register).not.toHaveBeenCalled()
  })

  it('a failure is only logged, never thrown or shown, and the release not noted: tried again next time', async () => {
    const cachesApi = fakeCaches(filesOf('/'))
    const storage = memory()
    const log = vi.fn()
    const nav = { serviceWorker: container(cachesApi, { fail: true }), onLine: true }
    expect(await warmUpScoresheet({ win: WIN, nav, cachesApi, storage, release: RELEASE, log })).toBe('failed')
    expect(storage.map.has(SCORESHEET_WARM_KEY)).toBe(false)
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/tries again/), 'notReady')
    // a check that throws: the same
    expect(await warmUpScoresheet({ storage, release: RELEASE, log, state: async () => { throw new Error('boom') } })).toBe('failed')
    expect(scoresheetWarmUpBlocker({ win: WIN, nav, storage, localServer: () => false, release: RELEASE })).toBeNull()
  })

  it('one run at a time', async () => {
    let finish
    const state = vi.fn(() => new Promise((r) => { finish = r }))
    const a = warmUpScoresheet({ state, storage: memory(), release: RELEASE, log: () => {} })
    const b = warmUpScoresheet({ state, storage: memory(), release: RELEASE, log: () => {} })
    expect(a).toBe(b)
    finish({ state: 'ok' })
    expect(await a).toBe('ready')
    expect(state).toHaveBeenCalledTimes(1)
  })

  it('never in Match setup\'s way: after a delay, when the page is idle; once even when Match setup mounts again or closes', () => {
    vi.useFakeTimers()
    const idle = vi.fn((fn) => setTimeout(fn, 50))
    const before = window.requestIdleCallback
    window.requestIdleCallback = idle
    try {
      const start = vi.fn()
      expect(scheduleScoresheetWarmUp({ delayMs: 1000, blocker: () => null, start })).toBe(true)
      // a second mount (or React's double mount) while it waits: nothing more
      expect(scheduleScoresheetWarmUp({ delayMs: 1000, blocker: () => null, start })).toBe(false)
      expect(start).not.toHaveBeenCalled()
      vi.advanceTimersByTime(999)
      expect(idle).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(idle).toHaveBeenCalledWith(expect.any(Function), { timeout: 10000 })
      expect(start).not.toHaveBeenCalled()
      vi.advanceTimersByTime(50)
      expect(start).toHaveBeenCalledTimes(1)
      // went offline meanwhile: checked again when it would start
      let why = null
      scheduleScoresheetWarmUp({ delayMs: 10, blocker: () => why, start })
      why = 'offline'
      vi.advanceTimersByTime(1000)
      expect(start).toHaveBeenCalledTimes(1)
    } finally {
      if (before) window.requestIdleCallback = before
      else delete window.requestIdleCallback
    }
  })
})
