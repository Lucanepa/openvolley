/**
 * What Home's "Prepare for offline" (owner 28.11.2026) found the last time,
 * per account and per day, in localStorage: when it ran, the games it
 * covered and, per item, a state and counts. No personal data: game numbers,
 * the clubs' team names, counts and times. The copies themselves are where the
 * app keeps them anyway (today's games: lib/todayGamesCache.js; the rosters
 * sent ahead: db/gameRosters.js; an upload made with the upload PIN: the
 * match on this device; saved teams: db/savedTeams.js; the clubs' licence
 * lists: db/clubPlayers.js; the photo reading's files and the app: the
 * service worker's caches), so the offline screens can say "from the copy
 * prepared at 14:05".
 *
 * Read for the day it was made only: a record of an earlier day is removed
 * when read. Removed with the account's other local data when a session ends
 * on the device (AuthContext clearLocalAccountData).
 */
export const OFFLINE_PREP_KEY = 'ov:offlinePrep'
// Same-tab notice of a new record (the 'storage' event only reaches other tabs)
export const OFFLINE_PREP_CHANGED_EVENT = 'ov-offline-prep-changed'

const ZURICH_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit' })

/** Today in Zürich, YYYY-MM-DD (the day of today's games, GET /api/games/today). */
export function zurichToday(now = new Date()) {
  return ZURICH_DAY.format(now)
}

function notify() {
  try { window.dispatchEvent(new Event(OFFLINE_PREP_CHANGED_EVENT)) } catch { /* no window */ }
}

/**
 * The record of `userId` for `day`, or null (none, another account's, another
 * day's; a record of an earlier day is removed).
 */
export function readOfflinePrep(userId, day = zurichToday()) {
  if (!userId) return null
  try {
    const raw = localStorage.getItem(OFFLINE_PREP_KEY)
    if (!raw) return null
    let v = null
    try { v = JSON.parse(raw) } catch { /* unreadable: it goes */ }
    if (!v || typeof v !== 'object' || typeof v.day !== 'string' || v.day < day) {
      localStorage.removeItem(OFFLINE_PREP_KEY)
      return null
    }
    return v.day === day && v.userId === userId ? v : null
  } catch {
    return null
  }
}

export function writeOfflinePrep(record) {
  try { localStorage.setItem(OFFLINE_PREP_KEY, JSON.stringify(record)) } catch { /* storage full or blocked: the checklist still shows */ }
  notify()
}

export function clearOfflinePrep() {
  try { localStorage.removeItem(OFFLINE_PREP_KEY) } catch { /* storage blocked */ }
  notify()
}

/** Did `record` cover game `gameNumber` (its rosters asked for and kept)? */
export function preparedGame(record, gameNumber) {
  const n = String(gameNumber ?? '').trim()
  return !!n && Array.isArray(record?.games) && record.games.includes(n)
}
