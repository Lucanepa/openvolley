/**
 * The match-end scoresheet's offline copy, installed at Match setup (owner
 * 28.11.2026): the match end's Save PDF then works with no connection on
 * every device, also where nobody tapped "Prepare for offline".
 *
 * On app.openvolley.app the scoresheet (/scoresheet/) is a build of its own
 * with its own service worker (scripts/build-subdomains.js), installed only
 * when that page was opened with internet. This runs Prepare for offline's
 * scoresheet step (lib/prepareOffline.js scoresheetState: registers that
 * worker or brings it to the release online, waits for its install, then
 * checks the page and its scripts and styles in the cache) in the background:
 *
 * - only on the web, with the app's service worker in charge, online. The
 *   Android, iOS and desktop apps carry the scoresheet and a venue's local
 *   server serves it: nothing to do there. A build with one service worker
 *   for every page has the scoresheet in the app's precache already:
 *   scoresheetState finds it there and installs nothing;
 * - once per release (this build's version and commit, kept in localStorage
 *   once the page and its files were found in the cache; not while its worker
 *   could not be brought to the release: the copy installed before still
 *   works offline, and the next Match setup tries the update again);
 * - a few seconds after Match setup is on screen, when the page is idle (the
 *   install itself runs in the browser's worker, not on the page). Started
 *   once, it goes on when Match setup closes: the match end needs it;
 * - a failure is only logged, never shown: the next Match setup or Prepare
 *   for offline tries again.
 */

import { isServedFromLocalServer } from '../utils/backendConfig'
import { appVersion, buildCommit } from '../utils/identity'
import { isBundledApp, scoresheetState } from './prepareOffline'

/** localStorage: the release whose scoresheet copy is on this device (no personal data). */
export const SCORESHEET_WARM_KEY = 'ov-scoresheet-offline'
// after Match setup is on screen: its own work first (the photo files follow at 4 s)
const WARM_DELAY_MS = 3000
const IDLE_TIMEOUT_MS = 10000
// nobody waits for it: a slow line may take its time (the browser goes on installing after it anyway)
const INSTALL_WAIT_MS = 120 * 1000

/** This build's release: its version and the commit it was built from ("26.11.10+8c50c37"). */
export const currentRelease = () => [appVersion(), buildCommit()].filter(Boolean).join('+')

const localStore = () => { try { return window.localStorage } catch { return null } }

/**
 * Whether to install now: the reason not to (null: go).
 * @returns {null | 'native' | 'local' | 'no-service-worker' | 'offline' | 'done'}
 */
export function scoresheetWarmUpBlocker ({
  win = typeof window !== 'undefined' ? window : undefined,
  nav = typeof navigator !== 'undefined' ? navigator : undefined,
  storage = localStore(),
  localServer = isServedFromLocalServer,
  release = currentRelease()
} = {}) {
  if (!win || !nav || isBundledApp(win)) return 'native'
  if (localServer()) return 'local'
  // (without the app's worker in charge the app itself would not open offline)
  if (!nav.serviceWorker?.controller) return 'no-service-worker'
  if (nav.onLine === false) return 'offline'
  try { if (storage?.getItem(SCORESHEET_WARM_KEY) === release) return 'done' } catch { /* no storage: installed again, cheaply */ }
  return null
}

let running = null

/**
 * Install the scoresheet's copy and note the release. Resolves 'ready' or
 * 'failed'; never throws, never shows anything. One run at a time.
 */
export function warmUpScoresheet ({
  win,
  nav,
  cachesApi,
  storage = localStore(),
  release = currentRelease(),
  state = scoresheetState,
  timeoutMs = INSTALL_WAIT_MS,
  log = (...a) => console.debug('[Scoresheet] offline copy', ...a)
} = {}) {
  if (running) return running
  running = (async () => {
    try {
      const r = await state({ win, nav, cachesApi, timeoutMs })
      if (r?.state === 'ok' && r.stale) {
        log('the copy of an earlier release stays, the next Match setup brings it to this one')
        return 'failed'
      }
      if (r?.state === 'ok') {
        try { storage?.setItem(SCORESHEET_WARM_KEY, release) } catch { /* private mode: checked again next time */ }
        log('ready for offline use')
        return 'ready'
      }
      log('not installed, the next Match setup tries again:', r?.reason || r?.state)
      return 'failed'
    } catch (err) {
      log('not installed, the next Match setup tries again:', err?.message || err)
      return 'failed'
    } finally {
      running = null
    }
  })()
  return running
}

let scheduled = false

/**
 * At Match setup's mount: the install when the page is idle, if it is
 * needed. Not cancelled when Match setup closes (the match end needs the
 * copy); a second mount meanwhile adds nothing. Returns whether it was
 * scheduled.
 */
export function scheduleScoresheetWarmUp ({ delayMs = WARM_DELAY_MS, blocker = scoresheetWarmUpBlocker, start = warmUpScoresheet } = {}) {
  if (scheduled || blocker()) return false
  scheduled = true
  setTimeout(() => {
    const go = () => {
      scheduled = false
      if (!blocker()) start()
    }
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') window.requestIdleCallback(go, { timeout: IDLE_TIMEOUT_MS })
    else go()
  }, delayMs)
  return true
}
