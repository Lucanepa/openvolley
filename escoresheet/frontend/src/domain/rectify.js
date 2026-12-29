/**
 * Going back in the game — pure planner, no React, no Dexie (owner
 * 2026-11-09: "make sure that in place there's something that makes you 'go
 * back' to a certain point in the game"; then, on the first version: "Isn't
 * it a little too much? Like when confirmed the error: make sure I can edit
 * stuff" and "i can still manually adjust score etc").
 *
 * ONE action, three answers and then everything editable:
 *   1. when: the score of the set being played where it went wrong;
 *   2. whose points since then are cancelled (team A, team B, or both) and
 *      who gets point and service (nobody, A, B);
 *   3. the result, all of it editable before play resumes: the score (by
 *      hand), who serves, both line-ups (a substitution taken back, a player
 *      put back), the remark on the scoresheet.
 *
 * What the rules say (FIVB Rules 2025-2028 = R, Casebook 2025 = CB), the
 * usual answers the panel offers as hints:
 *   - one team at fault, opponent gains point and service, "all points
 *     scored by the team at fault from the moment of the fault up to its
 *     discovery are cancelled; the opponent's points remain valid":
 *     illegal substitution found after play resumed (R15.9.2, 7.5.1, CB
 *     4.13), illegal libero replacement after the service (R19.3.2.9, CB
 *     5.7), positions not as on the line-up sheet (R7.3.5.3), a player not on
 *     the roster (R7.3.5.4, CB 4.22), wrong server found later (R7.7.1, 7.7.2;
 *     found right after the rally it started: one single point, 7.7.1.1, CB
 *     2.5; moment not known: only the point);
 *   - both teams, no point: the officials gave wrong information, or a rally
 *     was played with five or seven players (CB 2.3, 2.4): "the score is
 *     taken back to the point where the wrong information was given ... the
 *     already issued warnings/sanctions remain valid. This event must be
 *     recorded on the score sheet."
 *
 * HOW IT IS WRITTEN. A point of one team cancelled stays in the log as a
 * rally (type 'cancelled_point', domain/recompute isRally): the serve went
 * over and the team rotated, the opponent's players stayed where they are,
 * so both teams' rotations are kept and only the score changes. "Both" takes
 * the rallies since that score out (with their rotations: the teams go back
 * to their line-up of that moment); time-outs, substitutions, sanctions and
 * the points of penalties stay. The penalty point is an ordinary point with
 * its rotation. A score set by hand is reached by cancelling more of the
 * team's points (newest first), by not cancelling some, or by points
 * awarded by hand (payload.scoreAdjusted: no rally, no rotation, no serve):
 * the set score, the running score on the sheet and the scoreboard all
 * count the same point events. The head event 'rectification', the newest
 * entry of the set, carries who serves next (rules servingTeamFromLog), the
 * undo record and the remark (payload.autoRemark), so Undo (Scoreboard
 * undoEventTx) and Remove in the corrections take the whole of it back
 * (planRectificationReversal). Line-ups edited by hand are line-up rows of
 * the head (N.1, N.2), as a pre-rally rectification writes them.
 *
 * Out of scope: a fault found after the end of the set or the match (CB
 * 4.22: the set or the match is lost; Corrections and the referee), a
 * protest, the forfeits (the scorer's own flows: Stop the match, and the
 * set forfeit of the injury / expulsion dialogs).
 */
import { compareBySeq, formatScore, plainScore, teamLetter, displaySetNumber, tr, otherTeam, describeEvent } from './describe'
import { scoreFromPointEvents, getSetResult, servingTeamFromLog } from './rules'
import { finalizePlan, applyPlanToEvents, POSITIONS } from './recompute'
import { emptyPlan, scoreTimeline, entryGroupIds, pointGroupIds } from './manualCorrections'
import { penaltyOfPoint } from './sanctions'
import { isSheetRemark } from './remarks'
import { forfeitSetPoints, countSetsWon, getMatchWinner, isMatchOverStatus, clearedPostMatchSignatures } from './matchEnd'
import { setTargetsOf } from './rules'
import { isMatchFinished } from '../utils/matchFormat'

const baseOf = (e) => Math.floor(e?.seq || 0)
const setOf = (e) => e?.setIndex ?? 1
const isTeam = (t) => t === 'home' || t === 'away'
const has = (n) => n !== undefined && n !== null && n !== '' && n !== '?'
const same = (a, b) => has(a) && has(b) && String(a) === String(b)
const LIBERO_REPLACEMENTS = ['libero_entry', 'libero_exit', 'libero_exchange']

/** Whose points are cancelled: one team, or both (officials' mistake). */
export const CANCEL_CHOICES = Object.freeze(['home', 'away', 'both'])

const ERROR_DEFAULTS = {
  chooseMoment: 'Choose the score where it went wrong.',
  chooseCancel: 'Choose whose points are cancelled.',
  notLive: 'Only the set being played can be taken back here. For an earlier set, use Corrections and tell the referee.',
  setFinished: 'Set {{set}} is over. Use Corrections and tell the referee.',
  nothingToChange: 'Nothing changes: no point is cancelled or given.',
  lineupIncomplete: 'Choose a player for each of the six positions.',
  lineupDuplicate: '#{{n}} is chosen twice.',
  badScore: 'A score is a whole number from 0.',
  notFound: 'This entry no longer exists.',
  notLast: 'Rallies were played after this going back: take them back first.',
  laterRectification: 'A later going back in this set comes first: take it back first.',
  setNotOver: 'Set {{set}} is not over: use “Go back” instead.',
  setNotWon: 'Team {{team}} did not win set {{set}}: there is nothing to lose.',
  matchWouldEnd: 'This would decide the match while it is still being played. Make the change at the match end.',
  nothingCancelled: 'At this score team {{team}} had already won the set: choose the score where the fault happened.',
  laterSetPlayed: 'Set {{set}} was played after this correction. Remove set {{set}} first (Reopen set) or keep the correction.'
}

const NOTE_DEFAULTS = {
  setWon: 'This score ends set {{set}}: confirm the set end next.',
  timeline: 'Time-outs, substitutions and sanctions after it stay; on the scoresheet they now show the corrected score.'
}

// The remark (owner 2026-11-09: "SUPER IMPORTANT TO WRITE AN AUTO REMARK ON
// THIS (Set XX Points XX:YY illegal YY for TEAM A/B etc. New score for Set XX
// XX:YY etc"): always written, scores with the concerned team first
// The remark lines are written in English, like every automatic remark of
// the match (domain/remarks: found again whatever the app language); the
// panel and the notes around them follow the app language
const REMARK_T = null
const REMARK_DEFAULTS = {
  line: 'Set {{set}}, points {{before}}: {{what}} ({{details}}). New score for set {{set}}: {{after}}.',
  since: 'since {{from}}, {{n}} points of team {{team}} cancelled',
  sinceOne: 'since {{from}}, 1 point of team {{team}} cancelled',
  sinceNone: 'since {{from}}, no point cancelled',
  both: 'both teams\' points since {{from}} cancelled',
  subTakenBack: 'substitution #{{in}} for #{{out}} of team {{team}} taken back',
  penalty: 'point and service to team {{team}}',
  noPoint: 'no point',
  serve: 'team {{team}} to serve',
  awarded: '{{n}} points to team {{team}} to win the set'
}

/** What the fault was: it only words the remark. */
export const RECTIFY_KINDS = Object.freeze(['illegal_substitution', 'wrong_positions', 'wrong_server', 'officials_mistake', 'other'])

const REMARK_WHAT_DEFAULTS = {
  illegal_substitution: 'illegal substitution by team {{team}}',
  illegal_substitutionNoTeam: 'illegal substitution',
  wrong_positions: 'positions not as on the line-up sheet, team {{team}}',
  wrong_positionsNoTeam: 'positions not as on the line-up sheet',
  wrong_server: 'wrong server of team {{team}}',
  wrong_serverNoTeam: 'wrong server',
  officials_mistake: 'officials\' mistake',
  set_lost: 'set lost by team {{team}}, fault found after the set',
  other: 'game taken back'
}

/** The usual "what was it": officials' mistake when both teams' points go, else other. */
export function defaultKind(cancel) {
  return cancel === 'both' ? 'officials_mistake' : 'other'
}

function fail(key, params = {}) {
  return { error: `rectify.error.${key}`, params, text: tr(null, '', ERROR_DEFAULTS[key] || key, params) }
}

/** The translated text of a planner error. */
export function rectifyErrorText(result, t) {
  if (!result?.error) return ''
  const key = result.error.replace(/^rectify\.error\./, '')
  return tr(t, result.error, ERROR_DEFAULTS[key] || result.text || key, result.params)
}

function note(key, params, t) {
  return { key: `rectify.note.${key}`, params, text: tr(t, `rectify.note.${key}`, NOTE_DEFAULTS[key] || key, params) }
}

function setEvents(events, setIndex) {
  return (events || []).filter(e => setOf(e) === setIndex).sort(compareBySeq)
}

function setIsFinished(events, setIndex) {
  return (events || []).some(e => e.type === 'set_end' && setOf(e) === setIndex)
}

function scoreNowOf(events, setIndex) {
  const s = scoreFromPointEvents(events, setIndex)
  return { home: s.homePoints, away: s.awayPoints }
}

/** Points of the set before `seq`, as {home, away}. */
function scoreBeforeSeq(events, setIndex, seq) {
  const s = { home: 0, away: 0 }
  for (const e of events || []) {
    if (e.type !== 'point' || setOf(e) !== setIndex || (e.seq || 0) >= seq) continue
    if (isTeam(e.payload?.team)) s[e.payload.team]++
  }
  return s
}

/** The team's line-up now: { lineup, liberoSubstitution } (null without one). */
export function lineupNow(events, setIndex, team) {
  const row = setEvents(events, setIndex).filter(e => e.type === 'lineup' && e.payload?.team === team).pop()
  if (!row?.payload?.lineup) return null
  return { lineup: { ...row.payload.lineup }, liberoSubstitution: row.payload.liberoSubstitution || null }
}

/** The newest going back of the set, or null. */
function latestRectification(events, setIndex) {
  return setEvents(events, setIndex).filter(e => e.type === 'rectification').pop() || null
}

/**
 * The scores of the set being played the scorer can go back to, newest
 * first: { key, boundarySeq, score, label }. Points with a seq above
 * boundarySeq are the ones "since then". Only scores after the newest going
 * back of the set (one at a time, taken back in the reverse order).
 */
export function rectifyMoments(events, { setIndex } = {}, ctx = {}) {
  const floor = latestRectification(events, setIndex)?.seq ?? -Infinity
  const out = []
  scoreTimeline(events, setIndex).forEach((entry, i) => {
    const boundarySeq = entry.anchorSeq != null ? entry.anchorSeq : (entry.closerSeq != null ? entry.closerSeq - 0.5 : -Infinity)
    if (boundarySeq < floor) return
    const score = { home: entry.home, away: entry.away }
    out.push({
      key: `score:${i}`,
      boundarySeq,
      score,
      label: i === 0
        ? tr(ctx.t, 'rectify.moment.setStart', 'Start of the set ({{score}})', { score: formatScore(score, null, ctx) })
        : formatScore(score, null, ctx)
    })
  })
  return out.reverse()
}

/** The usual answer to "point and service to": the opponent of the team at fault; nobody for both. */
export function defaultPenaltyTo(cancel) {
  return isTeam(cancel) ? otherTeam(cancel) : null
}

let tempCounter = 0
/**
 * The key a going back writes on its head and on every row it adds (the
 * penalty point, the points set by hand, its line-up rows), so its reversal
 * finds them whatever seq a later correction gave them.
 */
function newRectificationKey(ts) {
  tempCounter += 1
  return `rx:${ts}:${tempCounter}:${Math.random().toString(36).slice(2, 10)}`
}

function newRow(ctx, fields) {
  tempCounter += 1
  return { matchId: ctx?.matchId, stateSnapshot: null, manual: true, tempKey: `rx:${tempCounter}`, ...fields }
}

function sameLineupValues(a, b) {
  return POSITIONS.every(pos => String(a?.[pos] ?? '') === String(b?.[pos] ?? ''))
}

/** A copy of an event row to put back later (without its stored snapshot). */
function keepRow(e) {
  // eslint-disable-next-line no-unused-vars
  const { stateSnapshot, ...rest } = e
  return { ...rest, payload: e.payload ? { ...e.payload } : e.payload }
}

const validScore = (n) => Number.isInteger(n) && n >= 0

/**
 * Plan a going back.
 * @param {Array} events the match log
 * @param {object} opts
 *   setIndex, moment (one of rectifyMoments), cancel ('home'|'away'|'both'),
 *   penaltyTo ('home'|'away'|null),
 *   edits: { score?: {home, away}, serve?: 'home'|'away', lineups?: {home?, away?},
 *            takeBack?: substitution ids, remark?: string }
 * @param {{ t?, match?, homeTeam?, awayTeam?, matchId?, liveSetIndex?, players?, now?: Date }} ctx
 * @returns the plan (manualCorrections shape, finalized) with
 *   plan.rectification = { setIndex, cancel, penaltyTo } and plan.preview, or { error }
 */
export function planRectification(events, opts = {}, ctx = {}) {
  const first = buildRectification(events, opts, ctx, null)
  if (first.error) return first
  // Line-ups changed by hand: one line-up row per team, then planned again
  const wanted = { ...(opts.edits?.lineups || {}) }
  // A libero never serves (no libero-serve rule): the team that serves next
  // with its libero at I gets the player he replaced back there
  const serving = first.preview.serve
  const atI = first.preview.lineupState[serving]
  if (isTeam(serving) && !wanted[serving] && atI?.liberoSubstitution?.position === 'I' && has(atI.liberoSubstitution.playerNumber)) {
    wanted[serving] = { ...atI.lineup, I: atI.liberoSubstitution.playerNumber }
  }
  const rows = {}
  for (const team of ['home', 'away']) {
    const lineup = wanted[team]
    const current = first.preview.lineupState[team]
    if (!lineup || !current || sameLineupValues(lineup, current.lineup)) continue
    const seen = new Set()
    for (const pos of POSITIONS) {
      const n = lineup[pos]
      if (!has(n)) return fail('lineupIncomplete')
      if (seen.has(String(n))) return fail('lineupDuplicate', { n })
      seen.add(String(n))
    }
    const next = {}
    for (const pos of POSITIONS) {
      const sample = current.lineup[pos]
      next[pos] = typeof sample === 'number' ? Number(lineup[pos]) : String(lineup[pos])
    }
    // the libero stays on court if he is still where he was
    const ls = current.liberoSubstitution && same(next[current.liberoSubstitution.position], current.liberoSubstitution.liberoNumber)
      ? current.liberoSubstitution
      : null
    rows[team] = { team, lineup: next, isInitial: false, mode: 'manual', fromRectification: true, liberoSubstitution: ls }
  }
  if (!Object.keys(rows).length) return first
  return buildRectification(events, opts, ctx, rows)
}

/**
 * An illegal substitution found after play went on (R15.9.2), from the
 * substitution itself: it is taken back (with the return substitution of the
 * same two players), the team's points since then are cancelled, point and
 * service to the opponent. Error where no point was played since then.
 */
export function planIllegalSubstitution(events, id, ctx = {}) {
  const sub = (events || []).find(e => e.id === id && e.type === 'substitution')
  if (!sub) return fail('chooseMoment')
  const { team, playerOut, playerIn } = sub.payload || {}
  const later = setEvents(events, setOf(sub)).filter(e => compareBySeq(e, sub) > 0)
  if (!later.some(e => e.type === 'point')) return fail('nothingToChange')
  const back = later.find(e => e.type === 'substitution' && e.payload?.team === team && same(e.payload.playerOut, playerIn) && same(e.payload.playerIn, playerOut))
  return planRectification(events, {
    setIndex: setOf(sub),
    moment: { boundarySeq: sub.seq || 0, score: scoreBeforeSeq(events, setOf(sub), sub.seq || 0) },
    cancel: team,
    penaltyTo: otherTeam(team),
    kind: 'illegal_substitution',
    edits: { takeBack: back ? [id, back.id] : [id] }
  }, ctx)
}

function buildRectification(events, { setIndex, moment = null, cancel = null, penaltyTo = null, kind = null, edits = {} } = {}, ctx, lineupRows, { finishedSet = false } = {}) {
  const t = ctx.t
  const set = displaySetNumber(setIndex, ctx.match)
  if (!finishedSet && ctx.liveSetIndex != null && ctx.liveSetIndex !== setIndex) return fail('notLive')
  if (!finishedSet && setIsFinished(events, setIndex)) return fail('setFinished', { set })
  if (!moment || moment.boundarySeq === undefined) return fail('chooseMoment')
  if (!CANCEL_CHOICES.includes(cancel)) return fail('chooseCancel')
  const floor = latestRectification(events, setIndex)?.seq ?? -Infinity
  if (moment.boundarySeq < floor) return fail('laterRectification')
  if (edits.score && !(validScore(edits.score.home) && validScore(edits.score.away))) return fail('badScore')
  // set_lost: planLoseSet's own (not offered in the going back panel)
  const what = RECTIFY_KINDS.includes(kind) || (finishedSet && kind === 'set_lost') ? kind : defaultKind(cancel)

  const all = [...(events || [])].sort(compareBySeq)
  const inSet = setEvents(all, setIndex)
  const boundary = moment.boundarySeq
  const scoreBefore = scoreNowOf(all, setIndex)
  const plan = emptyPlan()
  const ts = (ctx.now instanceof Date ? ctx.now : new Date()).toISOString()
  const maxBase = Math.floor(Math.max(0, ...all.map(e => e.seq || 0)))

  // Substitutions taken back: out of the record, the line-ups rebuilt without them
  const takeBack = new Set(edits.takeBack || [])
  const removedIds = new Set()
  const takenBack = inSet.filter(e => e.type === 'substitution' && takeBack.has(e.id))
  for (const sub of takenBack) {
    for (const id of entryGroupIds(all, sub)) removedIds.add(id)
    if (sub.payload?.autoRemark && isSheetRemark(sub.payload)) plan.remarkRemove.push(sub.payload.autoRemark)
  }

  // Whose points since then. The points of penalties (and their sanctions)
  // stay in both modes: the sanctions remain valid (CB 2.3)
  const valid = (e) => e.type === 'point' && !removedIds.has(e.id) && e.payload?.forfeitAwarded !== true && !penaltyOfPoint(all, e)
  let cancelled = []
  if (cancel === 'both') {
    // the rallies since that score go
    const goes = inSet.filter(e => valid(e) && (e.seq || 0) > boundary)
    for (const p of goes) for (const id of pointGroupIds(all, p)) removedIds.add(id)
    // the libero replacements made in those rallies go with them: the teams
    // stand as at that score (a libero who came in for the server after a lost
    // rally would serve otherwise). Not a record of the sheet, unlike the
    // time-outs, substitutions and sanctions that stay
    const replacements = inSet.filter(e => (e.seq || 0) > boundary && (e.seq || 0) === baseOf(e) && LIBERO_REPLACEMENTS.includes(e.type))
    for (const r of replacements) for (const id of entryGroupIds(all, r)) removedIds.add(id)
    if (inSet.some(e => (e.seq || 0) > boundary && ['timeout', 'substitution', 'sanction'].includes(e.type) && !removedIds.has(e.id))) {
      plan.notes.push(note('timeline', {}, t))
    }
  } else {
    cancelled = inSet.filter(e => valid(e) && e.payload?.team === cancel && (e.seq || 0) > boundary)
  }
  const removedPoints = (team) => all.filter(e => removedIds.has(e.id) && e.type === 'point' && e.payload?.team === team).length
  const counted = (team, list) => list.filter(e => e.payload?.team === team).length

  // The score: as the answers give it, or as the scorer set it by hand
  let penalty = isTeam(penaltyTo) ? penaltyTo : null
  const computed = (team) => scoreBefore[team] - removedPoints(team) - counted(team, cancelled) + (penalty === team ? 1 : 0)
  const awarded = { home: 0, away: 0 }
  if (edits.score) {
    for (const team of ['home', 'away']) {
      let diff = edits.score[team] - computed(team)
      // fewer: no penalty point first, then the team's newest valid points cancelled
      if (diff < 0 && penalty === team) { penalty = null; diff += 1 }
      if (diff < 0) {
        const more = inSet.filter(e => valid(e) && e.payload?.team === team && !cancelled.includes(e) && !removedIds.has(e.id)).reverse()
        for (const p of more) {
          if (diff >= 0) break
          cancelled.push(p)
          diff += 1
        }
      }
      // more: its newest cancelled points count again, then points by hand
      while (diff > 0) {
        const idx = cancelled.map(e => e.payload?.team).lastIndexOf(team)
        if (idx < 0) break
        cancelled.splice(idx, 1)
        diff -= 1
      }
      if (diff > 0) awarded[team] = diff
    }
    cancelled.sort(compareBySeq)
  }

  const scoreAfter = { home: computed('home') + awarded.home, away: computed('away') + awarded.away }
  const nothing = !cancelled.length && !removedIds.size && !penalty && !awarded.home && !awarded.away && !lineupRows &&
    !(isTeam(edits.serve) && edits.serve !== servingTeamFromLog(all, setIndex, ctx.match))
  if (nothing) return fail('nothingToChange')

  plan.update = cancelled.map(e => ({ id: e.id, changes: { type: 'cancelled_point', payload: { ...e.payload, cancelledBy: 'rectification' } } }))
  plan.remove = [...removedIds]
  const removedRows = all.filter(e => removedIds.has(e.id)).map(keepRow)
  // where each row taken out goes back: after the entry that stays before it
  // (its seq alone no longer says it once a correction renumbered the log)
  const removedAfter = {}
  {
    let lastStaying = null
    for (const e of all) {
      if (removedIds.has(e.id)) removedAfter[e.id] = lastStaying ? lastStaying.id : null
      else lastStaying = e
    }
  }
  const key = newRectificationKey(ts)

  // New rows: the penalty point, the points by hand, the head and its line-ups
  let seq = maxBase
  // a set already over: its new rows go before its set end (the score at the
  // set end is the final score), the entries from there on move up
  const setEnd = finishedSet ? inSet.find(e => e.type === 'set_end') : null
  if (setEnd) seq = baseOf(setEnd) - 1
  const rows = []
  const addedPointSeqs = []
  const running = { home: scoreAfter.home - awarded.home - (penalty === 'home' ? 1 : 0), away: scoreAfter.away - awarded.away - (penalty === 'away' ? 1 : 0) }
  if (penalty) {
    seq += 1
    running[penalty] += 1
    rows.push(newRow(ctx, { type: 'point', setIndex, seq, ts, payload: { team: penalty, score: { ...running }, rectification: true, rectificationKey: key, penaltyPoint: true } }))
    addedPointSeqs.push(seq)
  }
  for (const team of ['home', 'away']) {
    for (let i = 0; i < awarded[team]; i++) {
      seq += 1
      running[team] += 1
      rows.push(newRow(ctx, { type: 'point', setIndex, seq, ts, payload: { team, score: { ...running }, rectification: true, rectificationKey: key, scoreAdjusted: true } }))
      addedPointSeqs.push(seq)
    }
  }
  seq += 1
  const head = newRow(ctx, {
    type: 'rectification',
    setIndex,
    seq,
    ts,
    payload: {
      kind: what,
      cancel,
      team: isTeam(cancel) ? cancel : null,
      penaltyTo: penalty,
      moment: { key: moment.key ?? null, boundarySeq: Number.isFinite(boundary) ? boundary : null, score: moment.score || null },
      scoreBefore,
      scoreAfter,
      serve: null,
      cancelledPointIds: cancelled.map(e => e.id),
      addedPointSeqs,
      rectificationKey: key,
      removedRows,
      removedAfter,
      autoRemark: ''
    }
  })
  rows.push(head)
  let sub = 0
  for (const team of ['home', 'away']) {
    if (!lineupRows?.[team]) continue
    sub += 1
    rows.push(newRow(ctx, { type: 'lineup', setIndex, seq: Math.round((seq + sub / 10) * 1000) / 1000, ts, payload: { ...lineupRows[team], rectificationKey: key } }))
  }
  plan.add = rows
  if (setEnd) {
    const k = rows.length
    for (const e of all) {
      if (baseOf(e) >= baseOf(setEnd) && !removedIds.has(e.id)) plan.update.push({ id: e.id, changes: { seq: Math.round(((e.seq || 0) + k) * 1000) / 1000 } })
    }
  }
  plan.affectedSets = [setIndex]
  plan.rectification = { setIndex, cancel, penaltyTo: penalty, kind: what }

  const finalized = finalizePlan(events, plan, ctx)
  // Who serves next: the team the rallies give it to (the penalty point's
  // team), unless the scorer chose another
  const derivedAfter = applyPlanToEvents(events, finalized)
  const derivedServe = servingTeamFromLog(derivedAfter, setIndex, ctx.match)
  // a set already over: nobody serves on (the sheet draws no service round for it)
  const serve = finishedSet ? null : (isTeam(edits.serve) ? edits.serve : derivedServe)
  head.payload.serve = serve

  // The remark the rules ask for (CB 2.3), the concerned team first: the
  // team at fault, else Team A. Always written: the scorer's text as typed
  // ("ofc auto remarks can be changed"), the app's when the field is left
  // empty. Afterwards it is a remark line like any other (Remarks,
  // Corrections); nothing writes over it, and Undo of this going back
  // removes only the line it wrote, if it is still unchanged
  const concerned = isTeam(cancel) ? cancel : (ctx.match?.coinTossTeamA === 'away' ? 'away' : 'home')
  const L = (k) => teamLetter(k, ctx.match)
  const from = plainScore(moment.score || { home: 0, away: 0 }, concerned)
  const faultTeam = isTeam(cancel) ? cancel : (penalty ? otherTeam(penalty) : null)
  const whatKey = faultTeam || !REMARK_WHAT_DEFAULTS[`${what}NoTeam`] ? what : `${what}NoTeam`
  const n = cancelled.length
  const details = [
    cancel === 'both'
      ? tr(REMARK_T, 'rectify.remark.both', REMARK_DEFAULTS.both, { from })
      : n > 1
        ? tr(REMARK_T, 'rectify.remark.since', REMARK_DEFAULTS.since, { from, n, team: L(cancel) })
        : tr(REMARK_T, n === 1 ? 'rectify.remark.sinceOne' : 'rectify.remark.sinceNone', n === 1 ? REMARK_DEFAULTS.sinceOne : REMARK_DEFAULTS.sinceNone, { from, team: L(cancel) }),
    ...takenBack.map(x => tr(REMARK_T, 'rectify.remark.subTakenBack', REMARK_DEFAULTS.subTakenBack, { in: x.payload?.playerIn ?? '?', out: x.payload?.playerOut ?? '?', team: L(x.payload?.team) })),
    penalty
      ? tr(REMARK_T, 'rectify.remark.penalty', REMARK_DEFAULTS.penalty, { team: L(penalty) })
      : (cancel === 'both' ? tr(REMARK_T, 'rectify.remark.noPoint', REMARK_DEFAULTS.noPoint) : ''),
    !finishedSet && serve !== derivedServe ? tr(REMARK_T, 'rectify.remark.serve', REMARK_DEFAULTS.serve, { team: L(serve) }) : '',
    ...['home', 'away'].filter(k => finishedSet && awarded[k]).map(k => tr(REMARK_T, 'rectify.remark.awarded', REMARK_DEFAULTS.awarded, { n: awarded[k], team: L(k) }))
  ].filter(Boolean)
  const remarkDefault = tr(REMARK_T, 'rectify.remark.line', REMARK_DEFAULTS.line, {
    set,
    before: plainScore(scoreBefore, concerned),
    what: tr(REMARK_T, `rectify.remarkWhat.${whatKey}`, REMARK_WHAT_DEFAULTS[whatKey], { team: faultTeam ? L(faultTeam) : '' }),
    details: details.join(', '),
    after: plainScore(scoreAfter, concerned)
  })
  const remark = typeof edits.remark === 'string' && edits.remark.trim() ? edits.remark.trim() : remarkDefault
  head.payload.autoRemark = remark
  finalized.remarkAdd = [remark]

  const before = formatScore(scoreBefore, null, ctx)
  const afterText = formatScore(scoreAfter, null, ctx)
  finalized.log = {
    action: 'rectify',
    setIndex,
    team: isTeam(cancel) ? cancel : null,
    before,
    after: afterText,
    text: tr(t, 'rectify.log.applied', 'Game taken back: set {{set}}, {{before}} → {{after}}', { set, before, after: afterText })
  }

  const after = applyPlanToEvents(events, finalized)
  const lineupState = { home: lineupNow(after, setIndex, 'home'), away: lineupNow(after, setIndex, 'away') }
  const serverLineup = lineupState[serve]?.lineup
  const scoreAt = (p) => {
    const s = scoreBeforeSeq(events, setIndex, p.seq || 0)
    s[p.payload?.team] += 1
    return s
  }
  finalized.preview = {
    cancel,
    cancelled: cancelled.map(p => ({ id: p.id, team: p.payload?.team, score: scoreAt(p) })),
    removed: removedRows.filter(e => e.type === 'point').map(p => ({ id: p.id, team: p.payload?.team, score: scoreAt(p) })),
    takenBack: takenBack.map(s => s.id),
    penaltyTo: penalty,
    awarded,
    scoreBefore,
    scoreAfter,
    serve,
    serverNumber: serverLineup?.I ?? null,
    lineupState,
    remark,
    remarkDefault,
    substitutions: inSet.filter(e => e.type === 'substitution').map(e => ({ id: e.id, team: e.payload?.team, text: describeEvent(e, events, ctx)?.text || '' })),
    setWon: !!getSetResult(scoreAfter.home, scoreAfter.away, setIndex).winner
  }
  if (finalized.preview.setWon && !finishedSet) finalized.notes.push(note('setWon', { set }, t))
  return finalized
}

/**
 * A finished set lost by the team at fault (owner 18.12.2026; Swiss exam
 * Q116, Casebook 4.22): a fault found after the end of the set (a player not
 * on the roster, an illegal substitution). The set is scored again: the team
 * at fault keeps the points it had at the score of the fault (its points
 * since then are cancelled; penalty points stay, as in a going back), the
 * opponent keeps its points and is given the points it needs to win the set
 * (25, 15 in the deciding set, with a 2-point lead: matchEnd forfeitSetPoints).
 * Later sets stay. Written as a going back of that set (kind 'set_lost': its
 * cancelled points, the points given by hand, its head with the remark), so
 * Remove in the corrections takes it back as a whole.
 *
 * The match: a match being played that it would decide is refused (make it at
 * the match end). A match over that it leaves undecided goes on: the plan sets
 * it live again and clears its approval and post-match signatures; the
 * scoring screen then starts the next set (Scoreboard ensureActiveSet).
 * @param {Array} events
 * @param {Array} sets set rows
 * @param {{ setIndex: number, team: 'home'|'away', moment: object }} opts
 *   team: the team at fault; moment: one of rectifyMoments for that set
 * @returns the plan with plan.preview.set { before, after } and
 *   plan.preview.match { before, after, goesOn, winnerBefore, winnerAfter }, or { error }
 */
export function planLoseSet(events, sets, { setIndex, team, moment = null } = {}, ctx = {}) {
  const set = displaySetNumber(setIndex, ctx.match)
  if (!isTeam(team)) return fail('chooseCancel')
  const row = (sets || []).find(s => s.index === setIndex)
  if (!row?.finished && !setIsFinished(events, setIndex)) return fail('setNotOver', { set })
  if (!moment || moment.boundarySeq === undefined) return fail('chooseMoment')
  const opp = otherTeam(team)
  const all = [...(events || [])].sort(compareBySeq)
  const now = scoreNowOf(all, setIndex)
  if (now[team] <= now[opp]) return fail('setNotWon', { set, team: teamLetter(team, ctx.match) })
  // the team's points since the fault (penalty and forfeit points stay)
  const since = setEvents(all, setIndex).filter(e => e.type === 'point' && e.payload?.team === team && (e.seq || 0) > moment.boundarySeq &&
    e.payload?.forfeitAwarded !== true && !penaltyOfPoint(all, e)).length
  if (since === 0) return fail('nothingCancelled', { team: teamLetter(team, ctx.match) })
  const kept = now[team] - since
  const target = forfeitSetPoints(kept, now[opp], setIndex, setTargetsOf(ctx.match))

  const bestOf = Number(ctx.match?.bestOf) === 3 ? 3 : 5
  const finishedRows = (sets || []).filter(s => s.finished || s.index === setIndex)
  const rowsAfter = finishedRows.map(s => (s.index === setIndex
    ? { ...s, finished: true, homePoints: team === 'home' ? kept : target, awayPoints: team === 'away' ? kept : target }
    : s))
  const rowsBefore = finishedRows.map(s => (s.index === setIndex ? { ...s, finished: true, homePoints: now.home, awayPoints: now.away } : s))
  const wonBefore = countSetsWon(rowsBefore)
  // the sets in order until a team has the sets it needs; the sets after that
  // no longer count (owner 18.12.2026: dropped, shown "not counted"). All the
  // played sets, also those an earlier "set lost" set aside: this one may
  // undo that decision, and they count again (below)
  const need = bestOf === 3 ? 2 : 3
  const wonAfter = { home: 0, away: 0 }
  let decidedAt = null
  for (const r of [...rowsAfter].sort((a, b) => a.index - b.index)) {
    if (decidedAt != null) break
    if (r.homePoints > r.awayPoints) wonAfter.home++
    else if (r.awayPoints > r.homePoints) wonAfter.away++
    if (wonAfter.home >= need || wonAfter.away >= need) decidedAt = r.index
  }
  const dropped = decidedAt == null ? [] : rowsAfter.filter(x => !x.notCounted && x.index > decidedAt).map(x => x.index).sort((a, b) => a - b)
  // set aside by an earlier "set lost", counted again before the decision
  const countedAgain = rowsAfter.filter(x => x.notCounted && (decidedAt == null || x.index <= decidedAt)).map(x => x.index).sort((a, b) => a - b)
  const decided = decidedAt != null && isMatchFinished(wonAfter.home, wonAfter.away, bestOf)
  const over = isMatchOverStatus(ctx.match?.status)
  if (!over && decided) return fail('matchWouldEnd')

  const p = buildRectification(all, {
    setIndex, moment, cancel: team, penaltyTo: null, kind: 'set_lost',
    edits: { score: { [team]: kept, [opp]: target } }
  }, ctx, null, { finishedSet: true })
  if (p.error) return p
  const aKey = ctx.match?.coinTossTeamA === 'away' ? 'away' : 'home'
  const sc = (w) => `${w[aKey]}:${w[otherTeam(aKey)]}`
  const goesOn = over && !decided
  if (goesOn) {
    p.matchPatch = { ...(p.matchPatch || {}), status: 'live', approved: false, approvedAt: null, ...clearedPostMatchSignatures() }
    p.cloudMatch = { ...(p.cloudMatch || {}), status: 'live' }
  }
  p.preview.set = { before: { ...now }, after: { [team]: kept, [opp]: target } }
  const head = p.add.find(r => r.type === 'rectification')
  if (dropped.length) {
    // each set after the decision: not counted (its row and its set end), one remark
    for (const i of dropped) {
      p.setUpdates.push({ setIndex: i, changes: { notCounted: true } })
      const end = all.find(e => e.type === 'set_end' && setOf(e) === i)
      if (!end) continue
      const u = p.update.find(x => x.id === end.id)
      const payload = { ...end.payload, ...(u?.changes?.payload || {}), notCounted: true }
      if (u) u.changes = { ...u.changes, payload }
      else p.update.push({ id: end.id, changes: { payload } })
    }
    const sets = dropped.map(i => displaySetNumber(i, ctx.match)).join(', ')
    const remark = tr(REMARK_T, dropped.length > 1 ? 'rectify.remark.notCountedMany' : 'rectify.remark.notCounted',
      dropped.length > 1 ? 'Sets {{sets}} not counted: the match was decided {{result}} after the correction of set {{set}}.' : 'Set {{sets}} not counted: the match was decided {{result}} after the correction of set {{set}}.',
      { sets, result: sc(wonAfter), set })
    p.remarkAdd.push(remark)
    head.payload.notCountedSets = dropped
    head.payload.notCountedRemark = remark
  }
  if (countedAgain.length) {
    for (const i of countedAgain) {
      p.setUpdates.push({ setIndex: i, changes: { notCounted: false } })
      const end = all.find(e => e.type === 'set_end' && setOf(e) === i)
      if (!end) continue
      const u = p.update.find(x => x.id === end.id)
      const payload = { ...end.payload, ...(u?.changes?.payload || {}), notCounted: false }
      if (u) u.changes = { ...u.changes, payload }
      else p.update.push({ id: end.id, changes: { payload } })
    }
    head.payload.countedAgainSets = countedAgain
    // an earlier set lost whose dropped sets all count again: its remark goes
    const stale = all.filter(e => e.type === 'rectification' && e.payload?.kind === 'set_lost' && e.payload?.notCountedRemark &&
      (e.payload.notCountedSets || []).length && e.payload.notCountedSets.every(i => countedAgain.includes(i)))
    if (stale.length) {
      p.remarkRemove = [...(p.remarkRemove || []), ...stale.map(e => e.payload.notCountedRemark)]
      head.payload.removedNotCountedRemarks = stale.map(e => ({ id: e.id, remark: e.payload.notCountedRemark }))
    }
  }
  p.preview.match = {
    before: sc(wonBefore),
    after: sc(wonAfter),
    dropped,
    goesOn,
    winnerBefore: getMatchWinner(finishedRows.map(s => (s.index === setIndex ? { ...s, finished: true, homePoints: now.home, awayPoints: now.away } : s)), bestOf),
    winnerAfter: decided ? (wonAfter.home > wonAfter.away ? 'home' : 'away') : null
  }
  p.log = {
    ...p.log,
    action: 'loseSet',
    text: tr(ctx.t, 'rectify.log.setLost', 'Set {{set}} lost by team {{team}}: {{before}} → {{after}}, match {{matchBefore}} → {{matchAfter}}', {
      set, team: teamLetter(team, ctx.match), before: p.log.before, after: p.log.after, matchBefore: p.preview.match.before, matchAfter: p.preview.match.after
    })
  }
  // what its removal needs: its log line (a technical remark), the match it reopened
  head.payload.logText = p.log.text
  if (goesOn) { head.payload.reopened = true; head.payload.statusBefore = ctx.match?.status || 'ended' }
  return p
}

/**
 * Where the rows a going back took out go back: each right after the entry
 * that stayed before it (`after`: removed row id -> that entry's id; a head
 * written before it was stored: the entry now before the row's stored seq),
 * in their old order. A row gets the next free base seq; the entries after
 * it move up where it needs their seq (a correction may have renumbered the
 * log, or used the seq the row had, since).
 * @returns {{ seqOf: Map<object, number>, renumber: Array<{id, changes:{seq}}> }}
 */
function placeRestoredRows(events, removed, rows, after) {
  const staying = [...(events || [])].filter(e => !removed.has(e.id)).sort(compareBySeq)
  const byId = new Map(staying.map(e => [e.id, e]))
  const anchorOf = (row) => {
    if (after && Object.prototype.hasOwnProperty.call(after, row.id)) {
      const id = after[row.id]
      if (id === null) return null
      if (byId.has(id)) return byId.get(id)
    }
    return staying.filter(e => compareBySeq(e, row) < 0).pop() || null
  }
  // the merged order: staying rows by base seq group, the restored rows after their anchor's group
  const restoredAfter = new Map()
  for (const row of [...rows].sort(compareBySeq)) {
    const a = anchorOf(row)
    const k = a ? baseOf(a) : null
    if (!restoredAfter.has(k)) restoredAfter.set(k, [])
    restoredAfter.get(k).push(row)
  }
  const groups = []
  for (const e of staying) {
    const g = groups[groups.length - 1]
    if (g && g.base === baseOf(e)) g.rows.push(e)
    else groups.push({ base: baseOf(e), rows: [e] })
  }
  const order = [...(restoredAfter.get(null) || []).map(r => ({ restored: r }))]
  for (const g of groups) {
    order.push({ group: g })
    for (const r of restoredAfter.get(g.base) || []) order.push({ restored: r })
  }
  const seqOf = new Map()
  const renumber = []
  let last = groups.length ? groups[0].base - 1 : 0
  order.forEach((item, i) => {
    if (item.restored) {
      // its old seq while it is still free, else the next one
      const nextGroup = order.slice(i + 1).find(x => x.group)?.group
      const old = baseOf(item.restored)
      last = old > last && (!nextGroup || old < nextGroup.base) ? old : last + 1
      seqOf.set(item.restored, last)
      return
    }
    const { base, rows: list } = item.group
    const next = Math.max(base, last + 1)
    if (next !== base) {
      for (const e of list) renumber.push({ id: e.id, changes: { seq: Math.round(((e.seq || 0) + next - base) * 1000) / 1000 } })
    }
    last = next
  })
  return { seqOf, renumber }
}

/**
 * Take a going back back: the cancelled points count again, the points it
 * added, its line-up rows and its remark go, the rallies and substitutions
 * it took out come back. The newest going back of a set only; one that took
 * entries out only while it is still the set's newest entry.
 */
export function planRectificationReversal(events, id, ctx = {}) {
  const head = (events || []).find(e => e.id === id)
  if (!head || head.type !== 'rectification') return fail('notFound')
  const p = head.payload || {}
  const setIndex = setOf(head)
  const inSet = setEvents(events, setIndex)
  if (latestRectification(events, setIndex)?.id !== head.id) return fail('laterRectification')
  if ((p.removedRows || []).length && inSet.some(e => baseOf(e) > baseOf(head))) return fail('notLast')

  const plan = emptyPlan()
  if (p.kind === 'set_lost') {
    const check = setLostReversalCheck(events, head, ctx)
    if (check.error) return check
    if (check.decided && p.reopened && !isMatchOverStatus(ctx.match?.status)) {
      // the match it reopened, no set played since: over again
      plan.matchPatch = { status: p.statusBefore || 'ended' }
      plan.cloudMatch = { status: p.statusBefore || 'ended' }
    }
    if (p.logText) plan.logRemove = [p.logText]
    // the sets it set aside count again
    for (const i of p.notCountedSets || []) {
      plan.setUpdates.push({ setIndex: i, changes: { notCounted: false } })
      const end = (events || []).find(e => e.type === 'set_end' && setOf(e) === i)
      if (end) plan.update.push({ id: end.id, changes: { payload: { ...end.payload, notCounted: false } } })
    }
    // the sets it counted again: set aside again while the earlier set lost
    // that dropped them is still there (with its remark)
    const others = (events || []).filter(e => e.type === 'rectification' && e.payload?.kind === 'set_lost' && e.id !== head.id)
    for (const i of p.countedAgainSets || []) {
      if (!others.some(e => (e.payload?.notCountedSets || []).includes(i))) continue
      plan.setUpdates.push({ setIndex: i, changes: { notCounted: true } })
      const end = (events || []).find(e => e.type === 'set_end' && setOf(e) === i)
      if (end) plan.update.push({ id: end.id, changes: { payload: { ...end.payload, notCounted: true } } })
    }
    for (const r of p.removedNotCountedRemarks || []) {
      if (others.some(e => e.id === r.id)) plan.remarkAdd.push(r.remark)
    }
  }
  const byId = new Map((events || []).map(e => [e.id, e]))
  for (const pid of p.cancelledPointIds || []) {
    const e = byId.get(pid)
    if (!e || e.type !== 'cancelled_point') continue
    // eslint-disable-next-line no-unused-vars
    const { cancelledBy, ...payload } = e.payload || {}
    plan.update.push({ id: pid, changes: { type: 'point', payload } })
  }
  const remove = new Set(entryGroupIds(events, head))
  // the rows it added: by its key (heads before the key: by the seqs it stored)
  const added = new Set(p.addedPointSeqs || [])
  const addedByIt = (e) => (p.rectificationKey
    ? e.payload?.rectificationKey === p.rectificationKey
    : e.payload?.rectification && added.has(e.seq) && compareBySeq(e, head) < 0)
  for (const e of inSet) {
    if (e.type === 'point' && addedByIt(e)) {
      for (const x of entryGroupIds(events, e)) remove.add(x)
    }
  }
  plan.remove = [...remove]
  // rotation and substitution line-up rows are rebuilt (finalizePlan)
  // (a libero replacement of its own, not a rotation's automatic exit N.x)
  const back = (p.removedRows || []).filter(row => ['point', 'rally_start', 'substitution'].includes(row.type) ||
    (LIBERO_REPLACEMENTS.includes(row.type) && (row.seq || 0) === baseOf(row)))
  const placed = placeRestoredRows(events, remove, back, p.removedAfter || null)
  for (const row of back) {
    // eslint-disable-next-line no-unused-vars
    const { id: _old, ...rest } = row
    plan.add.push(newRow(ctx, { ...rest, seq: placed.seqOf.get(row), stateSnapshot: null }))
    if (row.type === 'substitution' && row.payload?.autoRemark && isSheetRemark(row.payload)) plan.remarkAdd.push(row.payload.autoRemark)
  }
  plan.update.push(...placed.renumber)
  plan.affectedSets = [setIndex]
  if (typeof p.autoRemark === 'string' && p.autoRemark) plan.remarkRemove = [p.autoRemark]
  if (typeof p.notCountedRemark === 'string' && p.notCountedRemark) plan.remarkRemove.push(p.notCountedRemark)
  plan.log = p.kind === 'set_lost' ? {
    action: 'loseSetUndo',
    setIndex,
    team: p.team ?? null,
    before: null,
    after: null,
    text: tr(ctx.t, 'rectify.log.setLostReversed', 'Removed: set {{set}} lost (fault found later), set {{set}} back to {{score}}', { set: displaySetNumber(setIndex, ctx.match), score: formatScore(p.scoreBefore || {}, null, ctx) })
  } : {
    action: 'rectifyUndo',
    setIndex,
    team: p.team ?? null,
    before: null,
    after: null,
    text: tr(ctx.t, 'rectify.log.reversed', 'Taken back: game taken back in set {{set}}', { set: displaySetNumber(setIndex, ctx.match) })
  }
  return finalizePlan(events, plan, ctx)
}


// The sets of the match as the set ends give them, set `setIndex` at `score`
function finishedSetScores(events, setIndex, score, countAgain = [], dropAgain = []) {
  const ends = [...new Set((events || []).filter(e => e.type === 'set_end' && (!e.payload?.notCounted || countAgain.includes(setOf(e))) && !dropAgain.includes(setOf(e))).map(setOf))].sort((a, b) => a - b)
  return ends.map(i => {
    if (i === setIndex) return { index: i, home: score.home || 0, away: score.away || 0 }
    const s = scoreFromPointEvents(events, i)
    return { index: i, home: s.homePoints, away: s.awayPoints }
  })
}

/**
 * Whether a "set lost" may be removed (browser check 18.12.2026: a set 5
 * played after it reopened the match survived its removal and counted, 3:2).
 * Removed, the set gets its old score back; refused when that decides the
 * match before a set that was played after it. { error } or { decided }.
 */
export function setLostReversalCheck(events, head, ctx = {}) {
  const p = head?.payload || {}
  const setIndex = setOf(head)
  const bestOf = Number(ctx.match?.bestOf) === 3 ? 3 : 5
  const need = bestOf === 3 ? 2 : 3
  const won = { home: 0, away: 0 }
  const droppedAgain = droppedAgainOnRemoval(events, head)
  for (const s of finishedSetScores(events, setIndex, p.scoreBefore || {}, p.notCountedSets || [], droppedAgain)) {
    if (s.home > s.away) won.home++
    else if (s.away > s.home) won.away++
    if (won.home >= need || won.away >= need) {
      // (the sets the removal sets aside again were played before it: no later set)
      const later = [...new Set((events || []).map(setOf))].filter(i => i > s.index && !droppedAgain.includes(i)).sort((a, b) => a - b)[0]
      if (later != null) return fail('laterSetPlayed', { set: displaySetNumber(later, ctx.match) })
      return { decided: true }
    }
  }
  return { decided: false }
}

// The sets a set lost counted again that its removal sets aside again (an
// earlier set lost still drops them)
function droppedAgainOnRemoval(events, head) {
  const others = (events || []).filter(e => e.type === 'rectification' && e.payload?.kind === 'set_lost' && e.id !== head?.id)
  return (head?.payload?.countedAgainSets || []).filter(i => others.some(e => (e.payload?.notCountedSets || []).includes(i)))
}

/** The set lost that set `setIndex` does not count after, or null. */
export function setLostDroppingSet(events, setIndex) {
  return (events || []).find(e => e.type === 'rectification' && e.payload?.kind === 'set_lost' && (e.payload?.notCountedSets || []).includes(setIndex)) || null
}

/** The set lost a line of the remarks belongs to (its automatic remark), or null. */
export function setLostHeadOfRemark(events, line) {
  const text = String(line ?? '').trim()
  if (!text) return null
  return (events || []).find(e => e.type === 'rectification' && e.payload?.kind === 'set_lost' && String(e.payload?.autoRemark || '').trim() === text) || null
}

/**
 * The one line that says what removing a "set lost" does: "Set 1 lost by
 * team A: set 1 goes back to A 25:12 B, match 0:1 → 1:0".
 */
export function setLostRemovalSummary(events, head, ctx = {}) {
  const p = head?.payload || {}
  const setIndex = setOf(head)
  const aKey = ctx.match?.coinTossTeamA === 'away' ? 'away' : 'home'
  const count = (rows) => {
    const w = { home: 0, away: 0 }
    for (const s of rows) { if (s.home > s.away) w.home++; else if (s.away > s.home) w.away++ }
    return `${w[aKey]}:${w[otherTeam(aKey)]}`
  }
  const now = scoreNowOf(events, setIndex)
  return tr(ctx.t, 'rectify.describe.setLostRemoval', 'Set {{set}} lost by team {{team}}: set {{set}} goes back to {{score}}, match {{before}} → {{after}}', {
    set: displaySetNumber(setIndex, ctx.match),
    team: teamLetter(p.team, ctx.match),
    score: formatScore(p.scoreBefore || {}, null, ctx),
    before: count(finishedSetScores(events, setIndex, now)),
    after: count(finishedSetScores(events, setIndex, p.scoreBefore || {}, p.notCountedSets || [], droppedAgainOnRemoval(events, head)))
  })
}
