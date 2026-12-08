// The always-on technical log (owner 2026-12-08): the light level records only
// taps, keys, dialogs, scorer actions, page loads and errors; those lines go
// to the upload of a signed-in device (upload.js), which keeps them in
// IndexedDB until the server took them, and "Send to support" sends the
// newest lines of the device's log (support.js).
import 'fake-indexeddb/auto'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { diag, noteAction, startRecorder, stopRecorder, flushDiagnostics, setDiagTap, diagLevel, LIGHT_KINDS } from '../recorder'
import { installWatchers } from '../watchers'
import { createClickUpload, QUEUE_MAX, SEND_MS } from '../upload'
import { newestLines } from '../support'

const memorySink = () => {
  const lines = []
  return { lines, write: vi.fn(async (batch) => { lines.push(...batch) }) }
}
const kinds = (lines) => lines.map((l) => JSON.parse(l).k)
const frame = () => new Promise((r) => setTimeout(r, 40))

describe('the light level', () => {
  let stop
  afterEach(async () => {
    stop?.()
    stop = null
    setDiagTap(null)
    await stopRecorder()
    document.body.innerHTML = ''
  })

  it('keeps only the light kinds, and taps them at either level', async () => {
    const sink = memorySink()
    const tapped = []
    setDiagTap((l) => tapped.push(l))
    startRecorder({ sink, sessionId: 'lite', storage: window.sessionStorage, level: 'light' })
    expect(diagLevel()).toBe('light')
    noteAction('ui.click', { id: 'point-a' })
    diag('geo.box', { el: 'root#1', w: 1, h: 1 })
    diag('css.vars', { changed: {} })
    diag('dialog.open', { id: 1, title: 'Time-out' })
    diag('dialog.content', { id: 1 })
    diag('action.commit', { key: 'point' })
    diag('page.error', { message: 'x' })
    await flushDiagnostics()
    expect(kinds(sink.lines)).toEqual(['ui.click', 'dialog.open', 'action.commit', 'page.error'])
    expect(kinds(tapped)).toEqual(['ui.click', 'dialog.open', 'action.commit', 'page.error'])
    await stopRecorder()

    const full = memorySink()
    tapped.length = 0
    startRecorder({ sink: full, sessionId: 'full', storage: window.sessionStorage })
    diag('geo.box', { el: 'root#1', w: 1, h: 1 })
    noteAction('ui.key', { key: 'Enter' })
    await flushDiagnostics()
    expect(kinds(full.lines)).toEqual(['geo.box', 'ui.key'])
    expect(kinds(tapped)).toEqual(['ui.key'])
  })

  it('matches the server\'s list of kinds', () => {
    for (const k of ['ui.click', 'ui.key', 'dialog.open', 'dialog.close', 'action.start', 'action.commit', 'action.ui', 'action.drop', 'action.fail', 'page.load', 'page.hide', 'page.show', 'page.reload_request', 'page.error', 'page.rejection', 'page.resource_error']) {
      expect(LIGHT_KINDS.test(k), k).toBe(true)
    }
    for (const k of ['geo.box', 'geo.jump', 'css.vars', 'react.commits', 'db.tx', 'perf.longtask', 'sw.state', 'dialog.content', 'page.visibility', 'page.focus', 'diag.capabilities']) {
      expect(LIGHT_KINDS.test(k), k).toBe(false)
    }
  })

  it('light watchers: clicks, keys and dialogs, no geometry, CSS or engine observers', async () => {
    const ro = vi.fn()
    const po = vi.fn()
    window.ResizeObserver = ro
    window.PerformanceObserver = po
    try {
      const sink = memorySink()
      startRecorder({ sink, sessionId: 'w', storage: window.sessionStorage, level: 'light' })
      stop = installWatchers({ win: window, appVersion: 't', platform: 'web', light: true })
      document.body.innerHTML = '<button data-testid="timeout-a">Time-out</button><input id="field">'
      document.querySelector('[data-testid="timeout-a"]').click()
      const dlg = document.createElement('div')
      dlg.setAttribute('role', 'dialog')
      dlg.setAttribute('aria-label', 'Confirm time-out')
      document.body.appendChild(dlg)
      await frame()
      dlg.remove()
      await frame()
      document.getElementById('field').dispatchEvent(new KeyboardEvent('keydown', { key: '7', bubbles: true }))
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await flushDiagnostics()
      const lines = sink.lines.map((l) => JSON.parse(l))
      expect(lines.map((l) => l.k)).toEqual(['page.load', 'ui.click', 'dialog.open', 'dialog.close', 'ui.key'])
      expect(lines[1].d.id).toBe('timeout-a')
      expect(lines[4].d.key).toBe('Escape')
      expect(ro).not.toHaveBeenCalled()
      expect(po).not.toHaveBeenCalled()
    } finally {
      delete window.ResizeObserver
      delete window.PerformanceObserver
    }
  })
})

describe('the upload of a signed-in device', () => {
  const ok = (status = 200) => ({ status, ok: status < 300, json: async () => ({}) })
  let up
  afterEach(() => up?.close())

  function make({ session = { id: 'acc-1', token: 'tok' }, fetchImpl = vi.fn(async () => ok()), timers = [] } = {}) {
    const box = { session }
    up = createClickUpload({
      url: () => 'https://backend.example/api/click-log',
      session: () => box.session,
      meta: () => ({ device_id: 'dev-1', app: 'indoor', tool: 'scorer', app_version: '26.12.1', platform: 'web' }),
      fetchImpl,
      indexedDB: new IDBFactory(),
      IDBKeyRange,
      setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
      clearTimer: () => {}
    })
    return { box, fetchImpl, timers }
  }

  it('sends with the session, and drops what was taken', async () => {
    const { fetchImpl } = make()
    up.add('{"k":"ui.click","seq":1}')
    up.add('{"k":"ui.key","seq":2}')
    await up.flush()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://backend.example/api/click-log')
    expect(init.headers.Authorization).toBe('Bearer tok')
    const body = JSON.parse(init.body)
    expect(body.lines).toEqual(['{"k":"ui.click","seq":1}', '{"k":"ui.key","seq":2}'])
    expect(body).toMatchObject({ device_id: 'dev-1', tool: 'scorer', app: 'indoor' })
    expect(await up.pending()).toBe(0)
  })

  it('without an account nothing is kept; offline or 5xx keeps the lines and waits longer each time', async () => {
    const down = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    const { box, timers } = make({ session: null, fetchImpl: down })
    up.add('{"k":"ui.click","seq":1}')
    expect(await up.pending()).toBe(0)
    box.session = { id: 'acc-1', token: 'tok' }
    up.add('{"k":"ui.click","seq":2}')
    await up.flush()
    expect(await up.pending()).toBe(1)
    const waits = timers.filter((x) => x.ms >= SEND_MS).map((x) => x.ms)
    await up.flush()
    const later = timers.filter((x) => x.ms >= SEND_MS).map((x) => x.ms)
    expect(Math.max(...later)).toBeGreaterThan(Math.max(...waits))
    expect(await up.pending()).toBe(1)
  })

  it('signed out: the queue goes; another account\'s lines are never sent under this one', async () => {
    const { box, fetchImpl } = make({ fetchImpl: vi.fn(async () => ok(503)) })
    up.add('{"k":"ui.click","seq":1}')
    await up.flush()
    expect(await up.pending()).toBe(1)
    box.session = { id: 'acc-2', token: 'tok2' }
    fetchImpl.mockImplementation(async () => ok())
    await up.flush()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(await up.pending()).toBe(0)
    up.add('{"k":"ui.click","seq":3}')
    box.session = null
    await up.flush()
    expect(await up.pending()).toBe(0)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('keeps at most QUEUE_MAX lines, the newest', async () => {
    make({ fetchImpl: vi.fn(async () => ok(503)) })
    for (let i = 0; i < QUEUE_MAX + 10; i++) up.add(`{"seq":${i}}`)
    // a send started on the way; the next one writes the rest and trims the queue
    await up.flush()
    await up.flush()
    expect(await up.pending()).toBe(QUEUE_MAX)
  })

  it('page hide: the lines still in memory go by keepalive', async () => {
    const { fetchImpl } = make()
    up.add('{"k":"page.hide","seq":9}')
    up.hide()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0][1].keepalive).toBe(true)
  })
})

describe('send to support', () => {
  it('takes the newest lines within the caps', () => {
    expect(newestLines('a\n\nb\nc\n')).toEqual({ text: 'a\nb\nc', lines: 3 })
    expect(newestLines('a\nb\nc', { maxLines: 2 })).toEqual({ text: 'b\nc', lines: 2 })
    expect(newestLines('aaaa\nbbbb\ncccc', { maxBytes: 10 })).toEqual({ text: 'bbbb\ncccc', lines: 2 })
    expect(newestLines('')).toEqual({ text: '', lines: 0 })
  })
})

describe('installDiagnostics with the light log', () => {
  afterEach(() => localStorage.removeItem('ov.diagnostics'))

  it('runs the light log while diagnostics mode is off, and gives way to the full one and back', async () => {
    const { installDiagnostics, setDiagnosticsEnabled, diagnosticsState, stopDiagnostics } = await import('../index')
    try {
      expect(installDiagnostics({ win: window, light: true, tool: 'manager' })).toMatchObject({ on: false, level: 'light' })
      expect(diagLevel()).toBe('light')
      expect(await setDiagnosticsEnabled(true, { win: window })).toMatchObject({ on: true, level: 'full', source: 'options' })
      expect(diagLevel()).toBe('full')
      expect(await setDiagnosticsEnabled(false, { win: window })).toMatchObject({ on: false, level: 'light' })
      expect(diagnosticsState().level).toBe('light')
    } finally {
      await stopDiagnostics()
    }
    expect(diagLevel()).toBe(null)
  })
})
