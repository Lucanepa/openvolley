/**
 * The handover of the scorer apps to manager.openvolley.app (db/071): the
 * profile opens on the Manager already signed in as the same account.
 *
 *   https://manager.openvolley.app/#handoff=<token>
 *
 * The token (43 characters, 60 seconds, single use) sits in the URL fragment,
 * so it never reaches a server log or a Referer. It is read once, before the
 * page renders (managerRoot.jsx; or on a hash change of an open tab), and
 * removed from the address bar and history at once. It is never logged; it is
 * sent only to /api/auth/manager-handover/peek and /exchange.
 */

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/

/**
 * The token of a handover hash, or null. Pure.
 * @param {string} hash  e.g. '#handoff=AbC...'
 */
export function parseHandoffHash(hash) {
  const m = /^#?handoff=(.*)$/.exec(String(hash || ''))
  if (!m) return null
  const token = m[1]
  return TOKEN_RE.test(token) ? token : null
}

/**
 * Reads the handover token from window.location and removes the fragment
 * (keeps path and query, adds no history entry). Null when there is none.
 * @param {Window} [win]
 */
export function takeHandoffFromLocation(win = typeof window !== 'undefined' ? window : null) {
  if (!win?.location) return null
  const token = parseHandoffHash(win.location.hash)
  if (!token && !/^#?handoff=/.test(win.location.hash)) return null
  try {
    const { pathname, search } = win.location
    win.history.replaceState(null, '', `${pathname}${search}`)
  } catch {
    try { win.location.hash = '' } catch { /* nothing else to do */ }
  }
  return token
}
