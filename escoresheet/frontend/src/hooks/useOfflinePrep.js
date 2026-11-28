import { useEffect, useState } from 'react'
import { OFFLINE_PREP_CHANGED_EVENT, OFFLINE_PREP_KEY, readOfflinePrep } from '../lib/offlinePrep'

/**
 * This account's "Prepare for offline" record of today (lib/offlinePrep.js),
 * or null; follows a new run (this tab and others) and the end of the day.
 */
export function useOfflinePrep(userId) {
  const [record, setRecord] = useState(() => readOfflinePrep(userId))
  useEffect(() => {
    const read = () => setRecord(readOfflinePrep(userId))
    read()
    const onStorage = (e) => { if (!e || e.key === OFFLINE_PREP_KEY || e.key === null) read() }
    window.addEventListener(OFFLINE_PREP_CHANGED_EVENT, read)
    window.addEventListener('storage', onStorage)
    // the day can end while the app stays open
    const timer = setInterval(read, 60 * 1000)
    return () => {
      window.removeEventListener(OFFLINE_PREP_CHANGED_EVENT, read)
      window.removeEventListener('storage', onStorage)
      clearInterval(timer)
    }
  }, [userId])
  return record
}
