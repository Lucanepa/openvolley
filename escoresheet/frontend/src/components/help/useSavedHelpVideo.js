import { useEffect, useState } from 'react'
import { HELP_FILES_CHANGED_EVENT, hasHelpFilesStore, savedVideoSources } from '../../lib/helpFiles'

/**
 * A help section's video from this device (Prepare for offline with the
 * videos switched on, lib/helpFiles.js): { src, poster, tracks } as object
 * URLs, null when it is not saved, undefined while the device is asked.
 * Played from there whenever it is saved, online too. Follows a new save or
 * the videos switched off; the object URLs go when the panel closes.
 */
export function useSavedHelpVideo(video, active = true) {
  // nothing to look for where the page cannot keep files (a hall tablet on the LAN, an old engine)
  const [saved, setSaved] = useState(() => (hasHelpFilesStore() ? undefined : null))
  const src = video?.src || null
  useEffect(() => {
    if (!active || !src || !hasHelpFilesStore()) {
      setSaved(null)
      return undefined
    }
    let live = true
    let current = null
    const read = () => {
      savedVideoSources(video)
        .then((next) => {
          if (!live) {
            next?.revoke()
            return
          }
          current?.revoke()
          current = next
          setSaved(next)
        })
        .catch(() => { if (live) setSaved(null) })
    }
    read()
    window.addEventListener(HELP_FILES_CHANGED_EVENT, read)
    return () => {
      live = false
      window.removeEventListener(HELP_FILES_CHANGED_EVENT, read)
      current?.revoke()
    }
    // the video is a new object on every render (sectionVideo): its address says which one
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, src])
  return saved
}
