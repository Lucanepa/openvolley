import { createContext } from 'react'
import { WifiOff } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Banner } from '../ui/Banner.jsx'
import { useBrowserOffline, isConnectionDown } from '../hooks/useConnectionSummary'

/** useConnectionLost for the sideways phone scoreboard (App provides it). */
export const ConnectionLostContext = createContext(false)

/** No connection, and the scorer did not choose Offline on purpose. */
export function useConnectionLost({ connectionStatuses, offlineMode }) {
  const browserOffline = useBrowserOffline()
  return !offlineMode && isConnectionDown({ connectionStatuses, browserOffline })
}

/**
 * A line under the header while the scoring screen has no connection: the
 * header's grey icons are hidden behind a chevron on a phone. In flow (never
 * over the score or the rally buttons), no dialog, gone when connected again.
 * Not shown when the scorer chose Offline on purpose.
 */
export default function OfflineNotice({ connectionStatuses, offlineMode }) {
  const { t } = useTranslation()
  if (!useConnectionLost({ connectionStatuses, offlineMode })) return null
  return (
    <div className="ov-kit no-print px-2 pt-1" data-testid="offline-notice">
      <Banner tone="warning" icon={WifiOff} role="status" aria-live="polite" className="items-center py-1.5">
        {t('offlineNotice.text')}
      </Banner>
    </div>
  )
}
