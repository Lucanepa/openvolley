import { useEffect, useState } from 'react'
import { db } from '../db/db'
import { hasStoredSessionToken } from './useSyncQueue'
import { UNSENT_JOB, unsentActionsOf } from '../utils/matchHandover'

/**
 * What the scorer must hear at once when this device cannot send its actions
 * (A2-F3): signed out (the backend answers every write with 401, and another
 * device may score the match meanwhile), with actions waiting here.
 * @returns {{ count: number } | null} null when there is nothing to say
 */
export function scorerSignedOutNotice({ signedIn, count }) {
  return !signedIn && count > 0 ? { count } : null
}

/**
 * The notice for the match's scorer, re-checked every second or so (a sign-out
 * happens outside the sync queue). seedKey null: nothing to say (no match, a
 * test match, a guest or Global match, which keeps no account on purpose).
 */
export function useScorerSyncNotice(seedKey, { intervalMs = 1500 } = {}) {
  const [notice, setNotice] = useState(null)
  useEffect(() => {
    if (!seedKey) {
      setNotice(null)
      return undefined
    }
    let alive = true
    const check = async () => {
      try {
        const jobs = await db.sync_queue.where('status').anyOf(UNSENT_JOB).toArray()
        const next = scorerSignedOutNotice({ signedIn: hasStoredSessionToken(), count: unsentActionsOf(jobs, seedKey).count })
        if (alive) setNotice((prev) => (prev?.count === next?.count ? prev : next))
      } catch {
        if (alive) setNotice(null)
      }
    }
    check()
    const timer = setInterval(check, intervalMs)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [seedKey, intervalMs])
  return notice
}
