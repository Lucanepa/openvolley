import useAndroidUpdate from './useAndroidUpdate'
import useDesktopUpdate from './useDesktopUpdate'
import { useStartVersion } from './useServiceWorker'
import { updatesByReload } from '../utils/appUpdate'

const THIS_VERSION = __APP_VERSION__

/**
 * The start-up check's Version row: { status, version } (useServiceWorker
 * checkVersionAtStart). The web app: what its check at start found and did.
 * The apps carry their build (no service worker in Android / iOS, the
 * desktop applies its own at start): their version, and a newer release
 * where the app knows of one ('app': the version alone, nothing claimed).
 */
export default function useStartupVersion() {
  const web = useStartVersion()
  const android = useAndroidUpdate()
  const desktop = useDesktopUpdate()
  if (updatesByReload()) return web.status === 'idle' ? { status: 'app', version: THIS_VERSION } : web
  const desktopUpToDate = desktop.status?.phase === 'upToDate'
  // APT already put the new files in place (this page may be the new build
  // already): only the restart is left, so say that, not the bare number
  if (desktop.status?.phase === 'restartPending' && desktop.status?.available?.version) {
    return { status: 'restart', version: desktop.status.available.version }
  }
  const newer = android.newer ? android.latest?.versionName : !desktopUpToDate && desktop.status?.available?.version
  if (newer && newer !== THIS_VERSION) return { status: 'available', version: newer }
  if (desktopUpToDate) return { status: 'current', version: THIS_VERSION }
  return { status: 'app', version: THIS_VERSION }
}
