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

// An action's identity in a log: its set, its type and the team it went to
// (point, time-out, substitution...). Local rows say setIndex, the server's set_index.
const setOf = (e) => String(e.setIndex ?? e.set_index ?? '')
// the team only where both name one (a payload left out is no other rally)
const sameAction = (a, b) => setOf(a) === setOf(b) && a.type === b.type &&
  (a.payload?.team == null || b.payload?.team == null || a.payload.team === b.payload.team)

/**
 * The actions two logs of one match hold under the same seq but differently
 * (another team scored rally 58, an action one side undid): 0 when one log
 * only continues the other. Same length and same last seq let a restore
 * replace a different rally without a word (audit 20.12).
 */
export function differingActions(localEvents, incomingEvents) {
  const bySeq = (rows) => new Map((rows || []).filter(isAction).map(e => [Number(e.seq), e]))
  const mine = bySeq(localEvents)
  const theirs = bySeq(incomingEvents)
  const upTo = Math.min(Math.max(0, ...mine.keys()), Math.max(0, ...theirs.keys()))
  let n = 0
  for (const seq of new Set([...mine.keys(), ...theirs.keys()])) {
    if (seq > upTo) continue
    const a = mine.get(seq)
    const b = theirs.get(seq)
    if (!a || !b || !sameAction(a, b)) n++
  }
  return n
}

/**
 * The live score a restore sends: points and sets by the coin toss's team A
 * (as the scoreboard's pushes, utils/matchEndLiveState), without the sets
 * marked not counted. Both restores gave A the home score whatever the toss.
 */
export function restoreLiveScore(match, sets) {
  const teamA = (match?.coinTossTeamA ?? match?.coin_toss_team_a ?? match?.coinToss?.team_a ?? match?.coin_toss?.team_a) === 'away' ? 'away' : 'home'
  const pts = (s, team) => (team === 'home' ? (s?.homePoints ?? s?.home_points) : (s?.awayPoints ?? s?.away_points)) ?? 0
  const counted = (sets || []).filter(s => s && !s.notCounted && !s.not_counted)
  const latest = [...counted].sort((a, b) => (b.index || 0) - (a.index || 0))[0] || null
  const teamB = teamA === 'home' ? 'away' : 'home'
  const won = (team) => counted.filter(s => s.finished && pts(s, team) > pts(s, team === 'home' ? 'away' : 'home')).length
  return {
    current_set: latest?.index || 1,
    points_a: pts(latest, teamA),
    points_b: pts(latest, teamB),
    sets_won_a: won(teamA),
    sets_won_b: won(teamB)
  }
}
