/**
 * Hands a file to the user in a way that works on every device.
 *
 * A hidden `<a download>` of a blob does nothing visible in an iPad or iPhone
 * app (WKWebView), and in Safari it ends up in a Downloads folder that school
 * iPads often hide. There the share sheet is what people can use: Mail,
 * AirDrop, "Save to Files". So on iOS (browser or app) the match-end files are
 * shared, not downloaded:
 *
 * - the native app: the file is written with @capacitor/filesystem and given
 *   to the app's own OpenVolleyFiles plugin (share sheet / Android intent);
 * - a browser with Web Share for files (iOS and iPadOS Safari, Chrome on
 *   Android): navigator.share({ files }), which needs a tap, so it is called
 *   from a button, never from an await chain that began earlier;
 * - anything else: the plain download.
 */
import { detectOs } from './deviceKind.js'
import { filesPlugin, writePdfNative } from './openAppWindow.js'

/**
 * What the native apps' share accepts (android ScoresheetFilesPlugin.java
 * shareType, ios ScoresheetFilesPlugin.swift types; their test reads both):
 * extension -> type. The guest downloads' .txt (match info, PIN + match info)
 * and .json (match data) were refused there (security audit 18.12.2026).
 */
export const NATIVE_SHARE_TYPES = {
  pdf: 'application/pdf',
  zip: 'application/zip',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain',
  json: 'application/json'
}

/** The type the native share sends `filename` with, or null when it would refuse it. */
export function nativeShareType(filename) {
  const m = /\.([a-z0-9]+)$/i.exec(String(filename || ''))
  return (m && NATIVE_SHARE_TYPES[m[1].toLowerCase()]) || null
}

const isNative = (win) => {
  try { return !!win?.Capacitor?.isNativePlatform?.() } catch { return false }
}

/** iOS / iPadOS (browser or app), where a hidden download is not usable. */
export function prefersShare(win = typeof window !== 'undefined' ? window : undefined) {
  if (!win) return false
  return isNative(win) || detectOs(win) === 'ios'
}


/** A hidden download of `blob`, its object URL revoked a minute later. */
export function downloadBlob(blob, filename, win = window) {
  const doc = win.document
  const a = doc.createElement('a')
  a.download = filename
  a.href = win.URL.createObjectURL(blob)
  a.click()
  setTimeout(() => { try { win.URL.revokeObjectURL(a.href) } catch { /* gone */ } }, 60000)
}

/**
 * @returns {Promise<'shared'|'downloaded'|'cancelled'>} 'cancelled': the user
 *   closed the share sheet. Throws when nothing worked.
 */
export async function shareFile(blob, filename, { mime = blob?.type || 'application/octet-stream', title = filename, win = window } = {}) {
  if (isNative(win)) {
    // a file the native share refuses would be written and then fail silently
    if (!nativeShareType(filename)) throw new Error(`the app cannot share this file type: ${filename}`)
    const fs = await import('@capacitor/filesystem')
    const { uri } = await writePdfNative(fs, await blob.arrayBuffer(), filename)
    // { plugin }: a bare Capacitor plugin is a thenable that never settles (filesPlugin)
    const { plugin } = (await filesPlugin(win)) || {}
    if (!plugin) throw new Error('OpenVolleyFiles plugin unavailable')
    await plugin.share({ uri })
    return 'shared'
  }
  const nav = win.navigator
  if (typeof nav?.share === 'function' && typeof nav?.canShare === 'function' && typeof win.File === 'function') {
    const file = new win.File([blob], filename, { type: mime })
    if (nav.canShare({ files: [file] })) {
      try {
        await nav.share({ files: [file], title })
        return 'shared'
      } catch (e) {
        if (e?.name === 'AbortError') return 'cancelled'
        // NotAllowedError (no tap) or the like: fall through to the download
      }
    }
  }
  downloadBlob(blob, filename, win)
  return 'downloaded'
}
