// Restore: what a backup holds compared with the server's copy now (R1 re-test
// 18.12.2026: a file backup taken a few seconds before the last points was
// listed on top and restoring it rolled the server back). Pure helpers.
import { LOCAL_ONLY_EVENT_TYPES } from '../domain/eventRevisions'

// rows that are no action of their own: a point's line-up row, the
// scoreboard's local-only marks
const NOT_ACTIONS = new Set([...LOCAL_ONLY_EVENT_TYPES, 'lineup'])

/** Is the event one of the scorer's actions (not voided, no line-up row, no local-only mark)? */
export const isAction = (e) => !!e && !e.voided && e.voided_at == null && !NOT_ACTIONS.has(e.type)

/** The scorer's actions in a list of events. */
export function actionCount(events) {
  return (events || []).filter(isAction).length
}

/** The latest set and its score: { set, home, away } (server or device names), else null. */
export function latestSetScore(sets) {
  const last = [...(sets || [])].filter(Boolean).sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).pop()
  if (!last) return null
  return { set: last.index ?? null, home: last.homePoints ?? last.home_points ?? 0, away: last.awayPoints ?? last.away_points ?? 0 }
}

/**
 * Is the live room (the relay's { set, home, away } of a match scored on another
 * device now) ahead of the backup's sets? Later set, or the same set with more
 * points. False without a room, without a backup score or when they are equal.
 */
export function liveRoomAhead(room, sets) {
  const mine = latestSetScore(sets)
  if (!room || !mine) return false
  const rs = Number(room.set); const ms = Number(mine.set)
  if (Number.isFinite(rs) && Number.isFinite(ms) && rs !== ms) return rs > ms
  return (Number(room.home) || 0) + (Number(room.away) || 0) > mine.home + mine.away
}

const keyOf = (m) => m?.external_id ?? m?.seed_key ?? m?.seedKey ?? null

/**
 * Does the server's copy of the match hold more actions than `backup`?
 * { more, score: latestSetScore of the server, closed } or null (not more,
 * not the same match, or nothing to compare).
 */
export function serverAheadOf(backup, server) {
  if (!backup?.match || !server?.match) return null
  const kb = keyOf(backup.match)
  const ks = keyOf(server.match)
  if (kb && ks && kb !== ks) return null
  const more = actionCount(server.events) - actionCount(backup.events)
  if (more <= 0) return null
  return { more, score: latestSetScore(server.sets), closed: ['approved', 'final'].includes(server.match.status) }
}

// A list row's state: its set, then the points in it (file names carry both)
function stateOf(row) {
  const home = Number(row.homeScore ?? row.leftScore) || 0
  const away = Number(row.awayScore ?? row.rightScore) || 0
  return [Number(row.setIndex) || 0, home + away]
}

/**
 * The order of the Restore list: the server's copy first (the current state),
 * then the backups by the state they hold (later set, more points), and only
 * then by time. Upload time alone put an older state on top.
 * @param {(row: object) => number} timeOf
 */
export function byStateThenTime(timeOf) {
  return (a, b) => {
    const da = a.source === 'database'
    const db = b.source === 'database'
    if (da !== db) return da ? -1 : 1
    const [sa, pa] = stateOf(a)
    const [sb, pb] = stateOf(b)
    return (sb - sa) || (pb - pa) || (timeOf(b) - timeOf(a))
  }
}
