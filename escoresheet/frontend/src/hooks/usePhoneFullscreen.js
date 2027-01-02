import { useCallback, useEffect, useState } from 'react'
import { isNativeApp } from '../utils/backendConfig'
import { isPhoneDevice } from '../components/scoreboard/phoneLayout'

// A phone's browser that can hide its bars. No iPhone: Safari and the other
// browsers there have no full screen for pages (iOS 18 and 26, checked
// 02.01.2027). The apps have no bars to hide.
const canFullscreen = () => !isNativeApp() && !!document.fullscreenEnabled && isPhoneDevice(undefined, navigator.userAgentData?.mobile)

// Full screen, then sideways: a browser only lets a page turn the phone in full screen
async function enterFullscreen() {
  await document.documentElement.requestFullscreen({ navigationUI: 'hide' })
  try { await window.screen.orientation?.lock?.('landscape') } catch { /* as the phone is held */ }
}

/**
 * The scoreboard in a phone's browser opens full screen and sideways, like the
 * app (owner 02.01.2027). A browser wants a tap for it: the one that led here
 * (the coin toss) still counts, else the next one on the page does. Left by
 * the user, it is not forced again: `offer` then shows the button.
 * @returns {{ offer: boolean, enter: () => void }}
 */
export function usePhoneFullscreen() {
  const [offer, setOffer] = useState(() => canFullscreen() && !document.fullscreenElement)
  const enter = useCallback(() => { enterFullscreen().catch(() => {}) }, [])
  useEffect(() => {
    if (!canFullscreen()) return
    const onChange = () => setOffer(!document.fullscreenElement)
    document.addEventListener('fullscreenchange', onChange)
    let left = false
    if (!document.fullscreenElement) {
      enterFullscreen().catch(() => { if (!left) document.addEventListener('click', enter, { capture: true, once: true }) })
    }
    return () => {
      left = true
      document.removeEventListener('fullscreenchange', onChange)
      document.removeEventListener('click', enter, { capture: true })
    }
  }, [enter])
  return { offer, enter }
}
