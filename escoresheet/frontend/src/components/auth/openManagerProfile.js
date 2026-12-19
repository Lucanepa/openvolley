import { apiAuth } from '../../lib/apiClient'
import { openAppWindow, openPendingTab } from '../../utils/openAppWindow'
import { managerProfileUrl } from '../../utils/managerSite'
import { toast } from '../../ui/uiStore'

/**
 * "Profile" in the scorer apps: the profile lives on manager.openvolley.app,
 * opened signed in as this account. A one-time token (db/071) goes in the
 * fragment. Web: a tab is opened inside the click (popup blockers), then sent
 * on; the desktop and Android apps open the system browser.
 * @param {(key: string, fallback?: string) => string} t
 */
export async function openManagerProfile(t) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    toast.info(t('auth.profileNeedsInternet', 'Your profile opens on manager.openvolley.app. It needs an internet connection.'))
    return
  }
  const pending = openPendingTab()
  const { data, error } = await apiAuth.createManagerHandover()
  if (error || !data?.token) {
    pending?.close()
    toast.error(t('auth.profileOpenFailed', 'The profile could not be opened. Please try again.'))
    return
  }
  const url = managerProfileUrl(data.token)
  if (pending) pending.go(url)
  else openAppWindow(url)
}
