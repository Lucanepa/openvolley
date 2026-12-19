/**
 * Sign-out with "Remove this device's matches" (owner 19.12.2026): the device
 * holds no match, set, event, roster, signature, PIN, backup or queued upload of
 * any match afterwards. Files the user exported elsewhere (stick, Documents,
 * downloads) are not the app's and stay.
 *
 * The risk is data loss: changes not sent to the server go with it. unsentOnDevice
 * lists them per game (the same count the delete dialog and the self-check use:
 * deviceSelfCheck.unsentOfMatch, plus the final uploads global_pending still holds),
 * and the sign-out dialog asks a second time before anything is removed.
 */
import { db as appDb } from '../db/db'
import { unsentOfMatch } from './deviceSelfCheck'
import { matchGameNumber } from './deviceMatches'
import { jobMatchKey } from './syncIds'
import { SET_ASIDE_BY, UNSENT_JOB } from './matchHandover'
import { isLocalOnly } from '../domain/matchKind'
import { removeAllNativeBackups } from './nativeBackup'

// Everything a match leaves in IndexedDB (db/db.js); the account's own lists
// (saved teams, game rosters, club players) go with the account at sign-out already
const MATCH_TABLES = ['matches', 'sets', 'events', 'event_history', 'players', 'teams', 'match_setup', 'sync_queue', 'scoreboard_codes', 'global_pending', 'activity_log', 'interaction_logs']

/**
 * What the device holds that the server does not have, per game.
 * @returns {Promise<{ game: string|null, changes: number, local?: boolean }[]>} game null: writes of a match no
 *   longer on the device; local: a guest or Global match, which only this device holds
 */
export async function unsentOnDevice(database = appDb) {
  const [matches, jobs, pending] = await Promise.all([database.matches.toArray(), database.sync_queue.toArray(), database.global_pending.toArray()])
  const rows = []
  const counted = new Set()
  for (const m of matches) {
    const key = m.seed_key || null
    if (key) counted.add(key)
    // two copies of one official match share their jobs: counted once
    const jobsLost = !key || isLocalOnly(m) || counted.has(`done:${key}`) ? 0 : unsentOfMatch(jobs, key).changes
    if (key) counted.add(`done:${key}`)
    const uploads = m.globalKey ? pending.filter(p => String(p.id).startsWith(`${m.globalKey}|`)).length : 0
    // a match scored without an account is on no server at all: named, whatever is waiting
    if (isLocalOnly(m) && m.test !== true) rows.push({ game: matchGameNumber(m), changes: uploads, local: true })
    else if (jobsLost + uploads) rows.push({ game: matchGameNumber(m), changes: jobsLost + uploads })
  }
  const orphans = jobs.filter(j => (UNSENT_JOB.includes(j.status) || SET_ASIDE_BY.includes(j.superseded_by)) && !counted.has(jobMatchKey(j)))
  if (orphans.length) rows.push({ game: null, changes: orphans.length })
  return rows
}

/** Removes every match of this device and its backups. Throws when the database cannot be cleared. */
export async function removeDeviceMatches(database = appDb) {
  await database.transaction('rw', MATCH_TABLES.map(name => database[name]), async () => {
    for (const name of MATCH_TABLES) await database[name].clear()
  })
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const k = sessionStorage.key(i)
      if (k && k.startsWith('ov-match-token:')) sessionStorage.removeItem(k)
    }
  } catch { /* storage blocked */ }
  await removeAllNativeBackups()
}
