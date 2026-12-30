import { useEffect, useLayoutEffect, useState } from 'react'

/** The dialog before stays at most this long while the next one loads. */
export const QUIET_OPEN_MS = 700

/**
 * A dialog that follows another one (Home's New match › Scheduled match):
 * not drawn until its first content is there (or QUIET_OPEN_MS passed), so
 * the first dialog is replaced once, without a small "Loading" box between
 * them (owner 30.12.2026). onShown tells the first one to go, before the
 * paint. Without onShown it is drawn at once.
 * @returns {boolean} draw it
 */
export function useQuietOpen(ready, onShown) {
  const [shown, setShown] = useState(!onShown)
  if (!shown && ready) setShown(true)
  useEffect(() => {
    if (shown) return undefined
    const timer = setTimeout(() => setShown(true), QUIET_OPEN_MS)
    return () => clearTimeout(timer)
  }, [shown])
  useLayoutEffect(() => {
    if (shown) onShown?.()
  }, [shown]) // eslint-disable-line react-hooks/exhaustive-deps
  return shown
}
