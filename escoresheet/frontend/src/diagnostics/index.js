/**
 * Diagnostics mode (off by default): a compact JSON-lines account of page
 * loads and reloads, layout sizes and jumps, dialogs, user actions, scorer
 * actions and their database transactions, enough to explain from the log
 * alone why the scoreboard pulsed, a dialog flashed or the app reloaded.
 *
 *   switch.js    on / off (Options, OPENVOLLEY_DIAGNOSTICS=1; ?diag=1 only asks)
 *   recorder.js  diag(kind, data): the line format, buffer, flush
 *   redact.js    what a line may carry (no PIN, password, token, signature)
 *   sinks.js     desktop: diagnostics-<date>.jsonl (Rust); else IndexedDB ring
 *   watchers.js  page / geometry / dialog / click observers
 *   jumps.js     size-comes-back detection
 *   reload.js    reloadWithReason(): every app reload with its reason
 *   commits.js   React commits per action (useDiagCommits)
 *   dexie.js     Dexie transactions
 *   popupForward.js  desktop pop-up windows: their lines into the scoretable's file
 *   upload.js    the always-on technical log of a signed-in device, uploaded
 *   support.js   "Send to support": this device's log to OpenVolley's support
 *
 * installDiagnostics() runs first in the scorer app (main.jsx) and the
 * manager (manager-main.jsx, manager-beach-main.jsx) with `light`: off, the
 * always-on technical log runs (owner 2026-12-08: taps, keys, dialogs, scorer
 * actions, page loads and errors, recorder.js LIGHT_KINDS) into the same
 * device store, and a signed-in device uploads it (upload.js). On (diagnostics
 * mode), everything is recorded as before, and the same kinds are uploaded.
 * installPopupDiagnostics() runs in the scoresheet and referee entries
 * (desktop pop-up windows only). Without `light` and off, it only reads the
 * switch: nothing is observed or stored.
 */
import { diagnosticsSwitch, diagnosticsOptionOn, setDiagnosticsOption } from './switch'
import { startRecorder, stopRecorder, diag, diagActive, diagSink, flushDiagnostics, appendLines, diagSessionId, setDiagTap } from './recorder'
import { createDiagnosticsSink } from './sinks'
import { installWatchers } from './watchers'
import { setCommitProfiling, flushCommitCounts } from './commits'
import { installDexieDiagnostics } from './dexie'
import { isDesktopApp, desktopDiagnosticsSink, receivePopupLines } from './popupForward'
import { appVersion, platformName, deviceId, currentSession } from '../utils/identity'
import { getCloudApiUrl } from '../utils/backendConfig'
import { createClickUpload } from './upload'

export { diag, diagActive, noteAction } from './recorder'
export { reloadWithReason } from './reload'
export { useDiagCommits } from './commits'

let state = { on: false, source: null, level: null }
let stopWatchers = null
let stopReceiver = null
// the entry's wish for the always-on light log ({ win }), and its upload
let lightWanted = null
let upload = null

function start({ db, win, source, page = null, level = 'full' }) {
  if (diagActive()) return
  // desktop: the scoretable writes the file and takes the pop-up windows'
  // lines; a pop-up may not write it and sends its lines to the scoretable
  // (popupForward.js: which one this is, the app says)
  const sink = isDesktopApp(win)
    ? desktopDiagnosticsSink({
      win,
      page,
      sessionId: diagSessionId,
      fileSink: createDiagnosticsSink(win),
      onMain: () => {
        if (diagSink() === sink && !stopReceiver) stopReceiver = receivePopupLines({ win, append: appendLines })
      }
    })
    : createDiagnosticsSink(win)
  const light = level === 'light'
  startRecorder({ sink, level })
  if (!light) {
    Promise.resolve(sink.setNative?.(true)).catch(() => {})
    if (db) installDexieDiagnostics(db)
  }
  stopWatchers = installWatchers({ win, appVersion: appVersion(), platform: platformName(win), source, light })
  state = { on: !light, source: light ? null : source, level }
}

/**
 * The background upload of a signed-in device (upload.js), once a page:
 * fed by the recorder's tap, sent on its own timer, on page hide and when
 * the device is back online.
 */
function startUpload({ win, tool, app }) {
  if (upload) return
  upload = createClickUpload({
    url: () => getCloudApiUrl('/api/click-log'),
    session: () => currentSession(),
    meta: () => ({ device_id: deviceId(), app, tool, app_version: appVersion(), platform: platformName(win) })
  })
  setDiagTap(upload.add)
  try {
    win.addEventListener('pagehide', () => upload?.hide())
    win.document.addEventListener('visibilitychange', () => { if (win.document.visibilityState === 'hidden') upload?.hide() })
    win.addEventListener('online', () => { void upload?.flush() })
  } catch { /* no window events: the timer still sends */ }
  void upload.flush()
}

/**
 * Start diagnostics when the switch says so (once, before the first render);
 * with `light`, the always-on technical log when it does not, and the
 * upload of a signed-in device either way (`tool`: scorer | manager, `app`:
 * indoor | beach).
 * @param {{ db?: import('dexie').Dexie, win?: Window, page?: string, light?: boolean, tool?: string, app?: string }} [opts]
 * @returns {{ on: boolean, source: string|null, level: 'full'|'light'|null }}
 */
export function installDiagnostics({ db = null, win = typeof window !== 'undefined' ? window : undefined, page = null, light = false, tool = 'scorer', app = 'indoor' } = {}) {
  if (!win) return state
  if (light) {
    lightWanted = { win }
    startUpload({ win, tool, app })
  }
  const sw = diagnosticsSwitch({ win })
  if (!sw.on) {
    state = { on: false, source: sw.source, level: null, ...(sw.asked ? { asked: true } : {}) }
    if (light) start({ win, source: null, page, level: 'light' })
    return state
  }
  // React commits are counted only when on from the start (commits.js)
  setCommitProfiling(true)
  start({ db, win, source: sw.source, page })
  return state
}

/**
 * The scoresheet / referee entries: diagnostics only in the desktop app, where
 * they run in a pop-up window opened from the scoretable (the app says so, and
 * the lines go into the scoretable's file); in a browser, a LAN tablet or the
 * Android app this does nothing.
 * @param {{ db?: import('dexie').Dexie, win?: Window, app: string }} opts
 */
export function installPopupDiagnostics({ db = null, win = typeof window !== 'undefined' ? window : undefined, app = null } = {}) {
  if (!isDesktopApp(win)) return { on: false, source: null }
  return installDiagnostics({ db, win, page: app })
}

/** Stop recording, whatever switched it on (the light log too). */
export async function stopDiagnostics(by = 'stop') {
  if (!state.level && !state.on) return
  diag('diag.stop', { by })
  flushCommitCounts()
  try { stopWatchers?.() } catch { /* ignore */ }
  stopWatchers = null
  try { stopReceiver?.() } catch { /* ignore */ }
  stopReceiver = null
  const sink = diagSink()
  await Promise.resolve(sink?.setNative?.(false)).catch(() => {})
  await stopRecorder()
  try { sink?.close?.() } catch { /* ignore */ }
  state = { on: false, source: null, level: null }
}

/** { on, source, level, option, sink: 'file'|'ring'|'forward'|null } for Options. */
export function diagnosticsState() {
  return { ...state, option: diagnosticsOptionOn(), sink: diagSink()?.kind || null }
}

/**
 * Options > Diagnostics mode. On: records from now on (and from the start of
 * the next load). Off: stops, unless the URL or the desktop's environment
 * switched it on for this run.
 */
export async function setDiagnosticsEnabled(on, { db = null, win = typeof window !== 'undefined' ? window : undefined } = {}) {
  setDiagnosticsOption(on)
  if (on && !state.on) {
    // the light log gives way to the full one (a new page-load id)
    if (state.level === 'light') await stopDiagnostics('options')
    start({ db, win, source: 'options' })
  } else if (!on && state.on && state.source === 'options') {
    await stopDiagnostics('options')
    if (lightWanted) start({ win: lightWanted.win, source: null, level: 'light' })
  }
  return diagnosticsState()
}

/**
 * This device's log as JSONL text ("Send to support"): the browser's and the
 * Android app's ring, the desktop app's newest files (diagnostics_read).
 * '' when there is nothing; null in a desktop pop-up window (its lines are in
 * the scoretable's files).
 */
export async function diagnosticsText({ win = typeof window !== 'undefined' ? window : undefined } = {}) {
  await flushDiagnostics()
  const running = diagSink()
  const sink = (running && (await running.ready?.catch(() => null))) || running || createDiagnosticsSink(win)
  if (typeof sink.exportText !== 'function') return null
  return (await sink.exportText()) || ''
}

/** A session ended on this device: its lines not uploaded yet are dropped. */
export function discardUnsentClicks() {
  return upload ? upload.discard() : Promise.resolve()
}

/**
 * Options > Export diagnostics: the desktop app opens the log folder (the
 * files are there); elsewhere the stored lines download as a .jsonl file.
 * A desktop pop-up window has nothing to export (false).
 * Returns 'folder' | 'file' | 'empty' | false.
 */
export async function exportDiagnostics({ win = typeof window !== 'undefined' ? window : undefined } = {}) {
  await flushDiagnostics()
  const running = diagSink()
  // a desktop window: once the app has said which one (popupForward.js)
  const sink = (running && (await running.ready?.catch(() => null))) || running || createDiagnosticsSink(win)
  if (sink.kind === 'file') return (await sink.openFolder()) ? 'folder' : false
  // a desktop pop-up window: its lines are in the scoretable's file
  if (typeof sink.exportText !== 'function') return false
  const text = await sink.exportText()
  if (!text) return 'empty'
  const blob = new Blob([text], { type: 'application/x-ndjson' })
  const url = URL.createObjectURL(blob)
  const link = win.document.createElement('a')
  link.href = url
  link.download = `openvolley-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`
  win.document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return 'file'
}
