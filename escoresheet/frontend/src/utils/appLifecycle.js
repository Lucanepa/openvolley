/**
 * Closing and quitting the scorer app, the right way for where it runs.
 *
 * - tauri (the desktop app's scoretable window): the window's close button
 *   hides the app to the tray, it keeps serving the tablets
 *   (src-tauri/src/lifecycle.rs). The app sends `ov-app-lifecycle` events:
 *   `close-requested` (every close: take it, `app_close_ack`, and ask "Keep
 *   OpenVolley running in the tray?" with Hide window, Quit completely and
 *   Keep open; Quit completely quits without a second question unless there
 *   is something to warn about) and `quit-requested` (the tray's
 *   "Quit OpenVolley…": take it (`app_quit_ack`), ask, then quit). The page
 *   reports its handler, tray texts, the texts of the app's own native quit
 *   question and whether a match is live (`app_page_state`), and says when
 *   its handler is gone (`app_page_gone`: e.g. it crashed into its error
 *   screen), so the app then asks natively instead of waiting for a page
 *   that no longer answers. The header menu's "Quit OpenVolley…" asks the
 *   same question (requestDesktopQuit). A quit request closes the first-close
 *   notice if it is open. Quitting closes every app window (the scoresheet
 *   windows too): the one question says so ("Also closes: Scoresheet (2
 *   windows)", `app_windows`), and that a scoresheet window is still saving a
 *   PDF when it is. Keep running brings back scoresheet windows the request
 *   left hidden (`app_quit_cancel`).
 * - capacitor (the Android app): the Back button on the app's first page
 *   closes an open dialog first (a confirm is cancelled, a modal gets
 *   Escape / its close button); with none open it asks "Exit OpenVolley?"
 *   (MainActivity calls window.__ovAndroidBack; on Exit the app's own plugin
 *   "OpenVolleyApp" finishes the activity). The in-app view of the
 *   scoresheet keeps its own Back (a history entry, openAppWindow.js), so
 *   Back closes it first.
 * - web (a browser): leaving or reloading the page while a match is live
 *   asks first (beforeunload; the browser shows its own generic text).
 *
 * Every question goes through askConfirm (the in-app dialog), never
 * window.confirm.
 *
 * A confirmed quit (desktop) or Exit (Android) first writes the open match's
 * last backup file (utils/nativeBackup flushNativeBackups, 1.5 s at most):
 * the app exits at once after it, and a backup still in its quiet window
 * went with it. The OS ending the desktop app (logout, shutdown, SIGTERM;
 * the installer's --quit) sends `flush-requested`: nothing is asked, the
 * activity log and the backup are written and the page says so
 * (`app_flush_done`); the app exits then, or after 2 s without it
 * (lifecycle.rs FLUSH_TIMEOUT). Windows' and macOS' own session end cannot
 * wait for the page, and the app's native quit question does not ask it.
 * Android writes the backup when the app goes to the background too: it may
 * end the app there without a word (a swipe from the recent apps).
 */

import i18n from 'i18next'
import { askChoice, askConfirm } from './askConfirm.js'
import { getConfirmSnapshot, hasConfirmHost, settleConfirm } from '../ui/uiStore.js'
import { detectAppPlatform, isInAppView, pdfBusyInAppWindows } from './openAppWindow.js'
import { isLeavingAllowed, resetLeaveGuardForTests } from './leaveGuard.js'
import { desktopWindowRoleOnce, knownDesktopWindowRole } from '../diagnostics/popupForward.js'

import { emitActivity, flushActivityNow } from './activity/bus'
import { flushNativeBackups, QUIT_BACKUP_WAIT_MS } from './nativeBackup'
export { allowLeaving } from './leaveGuard.js'

export const LIFECYCLE_EVENT = 'ov-app-lifecycle'

const t = (key, fallback, opts) => {
  try {
    const s = i18n.t(key, { defaultValue: fallback, ...opts })
    return typeof s === 'string' && s ? s : fallback
  } catch {
    return fallback
  }
}

// ---------------------------------------------------------------------------
// The match the app is scoring: 'none' | 'official' | 'test'

let live = 'none'
const liveListeners = new Set()

/** 'official' / 'test' for a live match, else 'none'. */
export function liveOf(match) {
  if (!match || match.status !== 'live') return 'none'
  return match.test ? 'test' : 'official'
}

/** The app's live match changed (App.jsx). */
export function setLiveMatch(next) {
  const value = next === 'official' || next === 'test' ? next : 'none'
  if (value === live) return
  live = value
  liveListeners.forEach((l) => l(value))
}

export const getLiveMatch = () => live

/** Follow the live match (e.g. the update notice hides during a match).
 *  @returns {() => void} unsubscribe */
export function onLiveMatchChange(listener) {
  const l = (value) => listener(value)
  liveListeners.add(l)
  return () => liveListeners.delete(l)
}

// ---------------------------------------------------------------------------
// Questions (plain data, tested)

/** What a window is called in the quit question: a scoresheet window (its
 *  page title, or the app's title before the page set one) by its translated
 *  name, anything else by its title. */
function windowName(title) {
  const printable = [...String(title ?? '')].filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127).join('')
  const clean = printable.trim().slice(0, 60).trim()
  return !clean || /scoresheet/i.test(clean) ? t('appLifecycle.windowScoresheet', 'Scoresheet') : clean
}

/**
 * "Also closes: Scoresheet (2 windows)": the other app windows a quit closes,
 * grouped by name in the order they were opened; '' without any.
 * @param {string[]} titles their window titles (app_windows)
 */
export function windowsLine(titles = []) {
  const groups = new Map()
  for (const title of Array.isArray(titles) ? titles : []) {
    const name = windowName(title)
    groups.set(name, (groups.get(name) || 0) + 1)
  }
  if (groups.size === 0) return ''
  const list = [...groups].map(([name, count]) => t('appLifecycle.quitWindowGroup', count === 1 ? `${name} (1 window)` : `${name} (${count} windows)`, { name, count }))
  return t('appLifecycle.quitAlsoCloses', `Also closes: ${list.join(', ')}`, { windows: list.join(', ') })
}

/**
 * "Quit OpenVolley?" in the desktop app.
 * @param {{ live?: 'none'|'official'|'test', wifi?: boolean, bluetooth?: boolean, windows?: string[], pdfBusy?: boolean }} state
 *   wifi / bluetooth: the laptop's own network for the tablets is on (it stops with the app);
 *   windows: the titles of the other app windows the quit closes too (app_windows);
 *   pdfBusy: one of them is still making / saving a PDF
 */
export function quitQuestion({ live: liveNow = 'none', wifi = false, bluetooth = false, windows = [], pdfBusy = false } = {}) {
  const lines = []
  if (liveNow === 'official') {
    lines.push(t('appLifecycle.quitMatchLive', 'A match is in progress. It is saved on this computer: start OpenVolley again and continue it from the home screen.'))
  } else if (liveNow === 'test') {
    lines.push(t('appLifecycle.quitTestMatchLive', 'A test match is in progress. It is saved on this computer: start OpenVolley again and continue it from the home screen.'))
  }
  lines.push(t('appLifecycle.quitTablets', "Tablets on this computer's network will disconnect."))
  if (wifi && bluetooth) lines.push(t('appLifecycle.quitWifiBluetooth', "The laptop's Wi-Fi and Bluetooth network for tablets will stop."))
  else if (wifi) lines.push(t('appLifecycle.quitWifi', "The laptop's Wi-Fi for tablets will stop."))
  else if (bluetooth) lines.push(t('appLifecycle.quitBluetooth', "The laptop's Bluetooth network for tablets will stop."))
  const closes = windowsLine(windows)
  if (closes) lines.push(closes)
  if (pdfBusy) lines.push(t('appLifecycle.quitPdfBusy', 'A PDF is still being saved in the scoresheet window.'))
  const title = liveNow === 'official'
    ? t('appLifecycle.quitTitleMatch', 'Quit OpenVolley during the match?')
    : liveNow === 'test'
      ? t('appLifecycle.quitTitleTestMatch', 'Quit OpenVolley during the test match?')
      : t('appLifecycle.quitTitle', 'Quit OpenVolley?')
  return {
    title,
    message: lines.join('\n\n'),
    confirmLabel: t('appLifecycle.quitConfirm', 'Quit OpenVolley'),
    cancelLabel: t('appLifecycle.keepRunning', 'Keep running'),
    tone: 'danger',
  }
}

/** Closing the desktop window: keep it running (tray, or minimised), or quit
 *  completely (askChoice: 'confirm' hides, 'alt' quits). */
export function closeNotice({ tray = true } = {}) {
  const quit = { altLabel: t('appLifecycle.closeNoticeQuit', 'Quit completely'), altTone: 'danger' }
  return tray
    ? {
        title: t('appLifecycle.closeNoticeTitle', 'Keep OpenVolley running in the tray?'),
        message: t('appLifecycle.closeNoticeBody', 'Tablets stay connected while it runs. Open it again from the OpenVolley icon in the tray.'),
        confirmLabel: t('appLifecycle.closeNoticeHide', 'Hide window'),
        cancelLabel: t('appLifecycle.closeNoticeKeep', 'Keep open'),
        ...quit,
      }
    : {
        title: t('appLifecycle.closeNoticeTitleNoTray', 'Keep OpenVolley running?'),
        message: t('appLifecycle.closeNoticeBodyNoTray', 'Tablets stay connected while it runs: the window is minimised.'),
        confirmLabel: t('appLifecycle.closeNoticeMinimise', 'Minimise window'),
        cancelLabel: t('appLifecycle.closeNoticeKeep', 'Keep open'),
        ...quit,
      }
}

/** "Exit OpenVolley?" on Android's Back button. */
export function exitQuestion({ live: liveNow = 'none' } = {}) {
  const inMatch = liveNow !== 'none'
  return {
    title: inMatch
      ? t('appLifecycle.exitTitleMatch', 'Exit OpenVolley during the match?')
      : t('appLifecycle.exitTitle', 'Exit OpenVolley?'),
    message: inMatch
      ? t('appLifecycle.exitMatchBody', 'The match is saved on this device: open OpenVolley again to continue it.')
      : undefined,
    confirmLabel: t('appLifecycle.exitConfirm', 'Exit'),
    cancelLabel: t('appLifecycle.stay', 'Stay'),
    tone: inMatch ? 'danger' : 'default',
  }
}

/** The tray's texts and the app's native quit question, in the page's
 *  language (Rust falls back to English). The native question is the app's
 *  own fallback when the page cannot ask (lifecycle.rs). */
export function trayLabels() {
  // {{count}} stays in the text: the app fills it in (lifecycle.rs)
  const tablets = t('appLifecycle.trayTablets', '{{count}} tablets connected', { count: '{{count}}' })
  const updateReady = t('update.trayReady', 'Restart to update to {{version}}', { version: '{{version}}' })
  return {
    tooltip: t('appLifecycle.trayTooltip', 'OpenVolley eScoresheet'),
    show: t('appLifecycle.trayShow', 'Show OpenVolley'),
    quit: t('appLifecycle.trayQuit', 'Quit OpenVolley…'),
    noTablets: t('appLifecycle.trayNoTablets', 'No tablets connected'),
    oneTablet: t('appLifecycle.trayOneTablet', '1 tablet connected'),
    tablets: tablets.includes('{{count}}') ? tablets : '{{count}} tablets connected',
    matchLive: t('appLifecycle.trayMatchLive', 'Match in progress'),
    testMatchLive: t('appLifecycle.trayTestMatchLive', 'Test match in progress'),
    quitTitle: t('appLifecycle.quitTitle', 'Quit OpenVolley?'),
    quitTitleMatch: t('appLifecycle.quitTitleMatch', 'Quit OpenVolley during the match?'),
    quitTitleTestMatch: t('appLifecycle.quitTitleTestMatch', 'Quit OpenVolley during the test match?'),
    quitBody: t('appLifecycle.quitTablets', "Tablets on this computer's network will disconnect."),
    quitMatchBody: t('appLifecycle.quitMatchLive', 'A match is in progress. It is saved on this computer: start OpenVolley again and continue it from the home screen.'),
    quitTestMatchBody: t('appLifecycle.quitTestMatchLive', 'A test match is in progress. It is saved on this computer: start OpenVolley again and continue it from the home screen.'),
    quitConfirm: t('appLifecycle.quitConfirm', 'Quit OpenVolley'),
    keepRunning: t('appLifecycle.keepRunning', 'Keep running'),
    // a downloaded update (updater.rs): the tray item and the status line;
    // {{version}} stays in the text, the app fills it in
    updateReady: updateReady.includes('{{version}}') ? updateReady : 'Restart to update to {{version}}',
    updateStatus: t('update.trayStatus', 'Update ready'),
    // the other app windows the quit closes, in the native question;
    // {{windows}}, {{name}} and {{count}} stay for the app to fill in
    alsoCloses: keep(t('appLifecycle.quitAlsoCloses', 'Also closes: {{windows}}', { windows: '{{windows}}' }), ['{{windows}}'], 'Also closes: {{windows}}'),
    windowGroupOne: keep(t('appLifecycle.quitWindowGroup_one', '{{name}} ({{count}} window)', { name: '{{name}}', count: '{{count}}' }), ['{{name}}'], '{{name}} ({{count}} window)'),
    windowGroupOther: keep(t('appLifecycle.quitWindowGroup_other', '{{name}} ({{count}} windows)', { name: '{{name}}', count: '{{count}}' }), ['{{name}}', '{{count}}'], '{{name}} ({{count}} windows)'),
    windowScoresheet: t('appLifecycle.windowScoresheet', 'Scoresheet'),
  }
}

/** `text` when it still has every placeholder the app fills in, else `fallback`. */
const keep = (text, placeholders, fallback) => (placeholders.every((p) => text.includes(p)) ? text : fallback)

// ---------------------------------------------------------------------------
// Desktop app (Tauri)

function tauriInvoke(win) {
  try {
    const internals = win?.__TAURI_INTERNALS__
    return typeof internals?.invoke === 'function' ? internals.invoke.bind(internals) : null
  } catch {
    return null
  }
}

function hasOpener(win) {
  try {
    return !!win.opener
  } catch {
    return false
  }
}

/**
 * The desktop app's scoretable window (not a pop-up: a scoresheet or referee
 * window; not a browser).
 *
 * The page's own metadata proves nothing: in a pop-up on Linux (WebKitGTK)
 * __TAURI_INTERNALS__.metadata.currentWindow.label says "main" (measured in
 * the real app, 2026-10-08), so a pop-up took itself for the scoretable (and
 * could apply an update and reload). A pop-up is known by any of:
 * - its metadata naming another window (Windows, macOS);
 * - window.opener: every app pop-up is a window.open() child of the
 *   scoretable (popups.rs keeps the opener), while the app opens the
 *   scoretable itself, with none;
 * - the app's own answer (desktopWindowRole: only the scoretable may append to
 *   the diagnostics file), asked once (resolveDesktopWindow, at start) and
 *   kept. Until it has answered, the first two decide.
 * Synchronous for the callers that need it (the header's quit row, the
 * lifecycle handlers, the update banner).
 */
export function isDesktopScoretable(win = typeof window !== 'undefined' ? window : undefined) {
  if (!tauriInvoke(win)) return false
  const label = win.__TAURI_INTERNALS__?.metadata?.currentWindow?.label
  if (label && label !== 'main') return false
  if (hasOpener(win)) return false
  return knownDesktopWindowRole(win)?.popup !== true
}

/**
 * Ask the app once which window this page is in (kept for
 * isDesktopScoretable); resolves to isDesktopScoretable(win) with the answer.
 * Outside the desktop app: false, nothing asked.
 */
export async function resolveDesktopWindow(win = typeof window !== 'undefined' ? window : undefined) {
  if (!tauriInvoke(win)) return false
  await desktopWindowRoleOnce(win)
  return isDesktopScoretable(win)
}

let desktopWin = null
let tray = true
// The quit question and the first-close notice are separate: a quit request
// while the notice is open replaces the notice (noticeAbort).
let quitAsking = false
let noticeAbort = null
let handlerSeq = 0

/** A promise that settles within `ms` (a stuck command must not hold the dialog). */
function within(promise, ms, fallback) {
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
  ])
}

/** Whether the laptop's own Wi-Fi / Bluetooth for the tablets is on (stops with the app). */
async function laptopNetworks(invoke) {
  const [wifi, bt] = await Promise.all([
    within(invoke('hotspot_status'), 1500, null),
    within(invoke('bluetooth_status'), 1500, null),
  ])
  // a hotspot switched on outside the app (external) is not stopped by it
  return { wifi: !!(wifi?.active && !wifi?.external), bluetooth: !!(bt?.active && !bt?.external) }
}

/** The titles of the other app windows (the scoresheets, hidden ones too)
 *  the quit closes; [] when the app does not say in time. */
async function appWindows(invoke) {
  const titles = await within(invoke('app_windows'), 1500, [])
  return Array.isArray(titles) ? titles.filter((x) => typeof x === 'string') : []
}

/** Whether a scoresheet window this page opened is still making / saving a PDF. */
function pdfBusyNow() {
  try {
    return pdfBusyInAppWindows()
  } catch {
    return false
  }
}

/** Tell the app this page took its quit request (its question is on screen);
 *  without it the app asks natively after a few seconds (lifecycle.rs). */
function ackQuit(invoke) {
  Promise.resolve(invoke('app_quit_ack')).catch((e) => console.warn('[app] app_quit_ack failed', e))
}

/** The in-app dialog can show: a <UiHost /> is mounted. An injected `ask`
 *  (tests) is taken as able to. */
const defaultCanAsk = (ask) => (ask === askConfirm ? hasConfirmHost() : true)

/**
 * Ask "Quit OpenVolley?" and quit on confirm. The header menu's "Quit
 * OpenVolley…", the tray's (through `quit-requested`) and the close
 * question's Quit completely (`fromClose`) all end here. `fromClose`: the
 * scorer chose to quit already, so the question comes only when it has more
 * to say than the close question did (a live match, the laptop's network for
 * the tablets, other app windows, a PDF still saving).
 * @returns {Promise<boolean>} true when the app is quitting
 */
export async function requestDesktopQuit(win = desktopWin || window, ask = askConfirm, { canAsk = defaultCanAsk, fromClose = false } = {}) {
  const invoke = tauriInvoke(win)
  if (!invoke) return false
  // No dialog host (the page crashed into its error screen): do not take the
  // request; the app asks natively.
  if (!canAsk(ask)) return false
  // Taken: the question is (or already was) on screen.
  ackQuit(invoke)
  if (quitAsking) return false
  quitAsking = true
  // The first-close notice gives way to the quit question.
  noticeAbort?.abort()
  let quitting = false
  try {
    const [nets, windows] = await Promise.all([laptopNetworks(invoke), appWindows(invoke)])
    const pdfBusy = pdfBusyNow()
    const nothingMore = fromClose && live === 'none' && !nets.wifi && !nets.bluetooth && windows.length === 0 && !pdfBusy
    // ONE question for every app window: the quit closes the scoresheets too
    if (!nothingMore && !(await ask(quitQuestion({ live, ...nets, windows, pdfBusy })))) return false
    // The activity log's last line and the match's last backup file, written
    // before the app goes (app_quit exits at once). Both waits are bounded:
    // a slow disk never holds the quit.
    emitActivity('app.quit', {})
    await Promise.all([flushActivityNow(800), flushNativeBackups(QUIT_BACKUP_WAIT_MS)])
    quitting = true
    await invoke('app_quit')
    return true
  } catch (e) {
    console.error('[app] quit failed', e)
    quitting = false
    return false
  } finally {
    quitAsking = false
    // Keep running: scoresheet windows hidden to the tray come back with the
    // scoretable (the quit request showed only the scoretable)
    if (!quitting) Promise.resolve(invoke('app_quit_cancel')).catch((e) => console.warn('[app] app_quit_cancel failed', e))
  }
}

/**
 * The OS ends the desktop app (`flush-requested`): nothing is asked. The
 * activity log's last line and the match's last backup file, as a confirmed
 * quit writes them, then `app_flush_done`, whatever the writes did: the app
 * exits on it, or after its own timeout when this page is stuck.
 */
async function flushBeforeOsExit(invoke) {
  try {
    emitActivity('app.quit', {})
    await Promise.all([flushActivityNow(800), flushNativeBackups(QUIT_BACKUP_WAIT_MS)])
  } catch (e) {
    console.warn('[app] last files before the OS ends the app', e)
  }
  Promise.resolve(invoke('app_flush_done')).catch((e) => console.warn('[app] app_flush_done failed', e))
}

async function showCloseNotice(win, choose, ask) {
  const invoke = tauriInvoke(win)
  if (!invoke) return
  // Taken (a question is on screen): without it the app hides on the next
  // close without asking, so a stuck page never keeps the window
  Promise.resolve(invoke('app_close_ack')).catch((e) => console.warn('[app] app_close_ack failed', e))
  if (quitAsking || noticeAbort) return
  const controller = new AbortController()
  noticeAbort = controller
  let answer = 'cancel'
  try {
    answer = await choose({ ...closeNotice({ tray }), signal: controller.signal })
  } catch (e) {
    console.error('[app] close question failed', e)
  } finally {
    if (noticeAbort === controller) noticeAbort = null
  }
  // taken away for the quit question (the tray's Quit meanwhile)
  if (controller.signal.aborted) return
  try {
    if (answer === 'confirm') await invoke('app_hide')
    else if (answer === 'alt') await requestDesktopQuit(win, ask, { fromClose: true })
  } catch (e) {
    console.error('[app] hide failed', e)
  }
}

function installDesktop(win, ask, choose) {
  const invoke = tauriInvoke(win)
  desktopWin = win
  // This install's handler: the app forgets it on app_page_gone, and a late
  // report of an uninstalled one (StrictMode, remounts) cannot revive it.
  const handler = `${Date.now().toString(36)}-${++handlerSeq}`
  const report = () => {
    Promise.resolve(invoke('app_page_state', { handler, labels: trayLabels(), live }))
      .then((info) => { if (info && typeof info.tray === 'boolean') tray = info.tray })
      .catch((e) => console.warn('[app] app_page_state failed', e))
  }
  const onEvent = (event) => {
    const type = event?.detail?.type
    if (type === 'close-requested') showCloseNotice(win, choose, ask)
    else if (type === 'quit-requested') requestDesktopQuit(win, ask)
    else if (type === 'flush-requested') flushBeforeOsExit(invoke)
  }
  win.addEventListener(LIFECYCLE_EVENT, onEvent)
  liveListeners.add(report)
  // A language's texts load after the switch (i18n/index.js): report again
  // once they are there, or the tray keeps the fallback (English) ones.
  i18n.on?.('languageChanged', report)
  i18n.store?.on?.('added', report)
  report()
  return () => {
    win.removeEventListener(LIFECYCLE_EVENT, onEvent)
    liveListeners.delete(report)
    i18n.off?.('languageChanged', report)
    i18n.store?.off?.('added', report)
    if (desktopWin === win) desktopWin = null
    // e.g. the page crashed into its error screen: nothing here answers
    // "close" / "quit" any more, so the app must not wait for it
    Promise.resolve(invoke('app_page_gone', { handler })).catch((e) => console.warn('[app] app_page_gone failed', e))
  }
}

// ---------------------------------------------------------------------------
// Android app (Capacitor)

/** The app's own native plugin (android/.../AppExitPlugin.java). */
let exitPlugin = null
function androidExit(win) {
  const cap = win.Capacitor
  if (!exitPlugin && typeof cap?.registerPlugin === 'function') exitPlugin = cap.registerPlugin('OpenVolleyApp')
  return exitPlugin?.exitApp?.()
}

/**
 * Back while a dialog is open closes that dialog, like Back does anywhere on
 * Android. Returns true when there was one (Back then never asks to exit):
 * - an in-app confirm (askConfirm; also "Exit OpenVolley?" itself): cancelled;
 * - a modal: Escape (kit modals close on it), or its close button for the
 *   legacy modals that have one (data-modal-close). A decision modal without
 *   one stays: it needs an answer.
 */
function isShown(el, view) {
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    const s = view?.getComputedStyle?.(n)
    if (s && (s.display === 'none' || s.visibility === 'hidden')) return false
  }
  return true
}

function closeOpenDialog(win) {
  const confirm = getConfirmSnapshot()
  if (confirm) {
    settleConfirm(confirm.id, false)
    return true
  }
  const doc = win.document
  // only the ones on screen: the tablet header menu stays mounted but hidden
  // while closed (MainHeader keepMounted), and swallowed every Back
  const modals = [...(doc?.querySelectorAll?.('[aria-modal="true"]') || [])].filter((m) => isShown(m, doc.defaultView))
  if (modals.length === 0) return false
  const modal = modals[modals.length - 1]
  const close = modal.querySelector?.('[data-modal-close]')
  if (close) {
    close.click()
    return true
  }
  const active = doc.activeElement
  const target = active && modal.contains?.(active) ? active : modal
  const KeyboardEventCtor = win.KeyboardEvent || globalThis.KeyboardEvent
  target.dispatchEvent(new KeyboardEventCtor('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
  return true
}

// Screens with unsaved work take Android's Back before the exit question
// (the roster editor asks "Discard?" or goes back); the newest one answers.
const backHandlers = []
/** @param {() => (boolean|void|Promise<unknown>)} handler false = not handled
 *  @returns {() => void} remove */
export function pushBackHandler(handler) {
  backHandlers.push(handler)
  return () => { const i = backHandlers.lastIndexOf(handler); if (i >= 0) backHandlers.splice(i, 1) }
}

function installAndroid(win, ask) {
  let open = false
  // MainActivity: Back with no page to go back to. Returns true when handled
  // (the app then neither exits nor goes to the background by itself).
  win.__ovAndroidBack = () => {
    if (closeOpenDialog(win)) return true
    const screen = backHandlers[backHandlers.length - 1]
    if (screen && screen() !== false) return true
    if (open) return true // a second Back while it asks: keep asking
    open = true
    Promise.resolve(ask(exitQuestion({ live })))
      // the match's last backup file first (bounded, as on the desktop)
      .then((ok) => (ok ? flushNativeBackups(QUIT_BACKUP_WAIT_MS).then(() => androidExit(win)) : undefined))
      .catch((e) => console.error('[app] exit failed', e))
      .finally(() => { open = false })
    return true
  }
  const stopBackground = flushOnBackground(win)
  return () => {
    delete win.__ovAndroidBack
    stopBackground()
  }
}

/**
 * The app going to the background writes the match's last backup file now:
 * Android may end a backgrounded app without a word (a swipe from the recent
 * apps, low memory), and none of the page runs then. Fire-and-forget: the
 * WebView keeps running in the background (Capacitor's KeepRunning).
 * Capacitor fires `pause` on the document (the activity's onPause); also on
 * the page going hidden, and on the Capacitor App plugin's appStateChange
 * where the app has it (this one does not: no @capacitor/app).
 * @returns {() => void} stop
 */
function flushOnBackground(win) {
  let writing = null
  const away = () => {
    if (writing) return
    writing = Promise.resolve(flushNativeBackups(QUIT_BACKUP_WAIT_MS))
      .catch(() => {})
      .finally(() => { writing = null })
  }
  const doc = win.document
  const onVisibility = () => { if (doc.visibilityState === 'hidden') away() }
  doc?.addEventListener?.('pause', away)
  doc?.addEventListener?.('visibilitychange', onVisibility)
  let appHandle = null
  let stopped = false
  const capApp = win.Capacitor?.Plugins?.App
  if (typeof capApp?.addListener === 'function') {
    try {
      Promise.resolve(capApp.addListener('appStateChange', (s) => { if (s && s.isActive === false) away() }))
        .then((h) => { if (stopped) h?.remove?.(); else appHandle = h })
        .catch(() => {})
    } catch { /* no plugin after all */ }
  }
  return () => {
    stopped = true
    doc?.removeEventListener?.('pause', away)
    doc?.removeEventListener?.('visibilitychange', onVisibility)
    try { appHandle?.remove?.() } catch { /* gone */ }
  }
}

// ---------------------------------------------------------------------------
// Browser

function installWeb(win) {
  const onBeforeUnload = (event) => {
    if (live === 'none' || isLeavingAllowed()) return undefined
    event.preventDefault()
    // older browsers need returnValue; the text is the browser's own
    event.returnValue = ''
    return ''
  }
  win.addEventListener('beforeunload', onBeforeUnload)
  return () => win.removeEventListener('beforeunload', onBeforeUnload)
}

// ---------------------------------------------------------------------------

/**
 * Install the close / quit handling for this window (App.jsx, once).
 * @returns {() => void} uninstall
 */
export function installAppLifecycle({ win = window, ask = askConfirm, choose = askChoice } = {}) {
  if (!win || isInAppView(win)) return () => {}
  const platform = detectAppPlatform(win)
  if (platform === 'tauri') return isDesktopScoretable(win) ? installDesktop(win, ask, choose) : () => {}
  if (platform === 'capacitor') return installAndroid(win, ask)
  // Electron (the alternative desktop build) closes its window without a
  // prompt on a beforeunload that cancels: no guard there
  if (win.electronAPI) return () => {}
  return installWeb(win)
}

/** Tests: back to the initial state. */
export function resetAppLifecycleForTests() {
  live = 'none'
  liveListeners.clear()
  desktopWin = null
  tray = true
  quitAsking = false
  noticeAbort = null
  exitPlugin = null
  resetLeaveGuardForTests()
}
