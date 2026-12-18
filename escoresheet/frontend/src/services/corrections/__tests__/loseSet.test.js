// "Lose set N" (owner 18.12.2026; Swiss exam Q116, Casebook 4.22): a fault
// found after the end of a set (a player not on the roster, an illegal
// substitution). The team at fault keeps its points at the score of the
// fault, the opponent gets the points it needs to win the set, later sets
// stay; the set winner, the match result, the scoresheet and the live
// payload follow. Planned in domain/rectify (planLoseSet), written by the
// corrections executor over the app's real Dexie database (fake IndexedDB).
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { db } from '../../../db/db'
import { applyCorrectionPlan } from '../applyCorrectionPlan'
import { eventHistorySettled } from '../../../db/eventHistory'
import { planLoseSet, rectifyMoments, setLostHeadOfRemark } from '../../../domain/rectify'
import { describeEvent } from '../../../domain/describe'
import { planRemoveEntry, applyPlanToEvents, describeRemoval } from '../../../domain/manualCorrections'
import { matchIssues } from '../../../domain/recompute'
import { scoreFromPointEvents } from '../../../domain/rules'
import { resultIssues, countSetsWon, getMatchWinner } from '../../../domain/matchEnd'
import { liveSetResultsOf } from '../../../domain/livePublicFields'
import { buildSheetModel } from '../../../../scoresheet_pdf/utils/sheetModel'
import { normalizeMatchData } from '../../../../scoresheet_pdf/utils/matchData'
import { buildMatch, MATCH, HOME_TEAM, AWAY_TEAM, pointsFor } from '../../../domain/__tests__/fixtures/correctionsMatch'

const settle = async () => {
  await new Promise(r => setTimeout(r, 20))
  await eventHistorySettled()
}

async function seed({ match, sets }) {
  await db.open()
  await Promise.all(db.tables.map(t => t.clear()))
  const built = buildMatch({ match, sets })
  const matchId = await db.matches.add({ ...match, id: undefined, test: true, scorerSignature: match.status === 'ended' ? 'data:sig' : null })
  for (const s of built.sets) await db.sets.add({ ...s, id: undefined, matchId })
  for (const e of built.events) await db.events.add({ ...e, id: undefined, matchId })
  return read(matchId)
}

async function read(matchId) {
  return {
    matchId,
    match: await db.matches.get(matchId),
    events: await db.events.where('matchId').equals(matchId).toArray(),
    sets: (await db.sets.where('matchId').equals(matchId).toArray()).sort((a, b) => a.index - b.index)
  }
}

const ctxOf = (match, extra = {}) => ({ match, homeTeam: HOME_TEAM, awayTeam: AWAY_TEAM, mode: 'review', ...extra })
// the newest score of the set at which `team` had `points`
const faultAt = (events, setIndex, team, points, ctx) =>
  rectifyMoments(events, { setIndex }, ctx).find(m => m.score[team] === points)
const score = (events, setIndex) => { const s = scoreFromPointEvents(events, setIndex); return `${s.homePoints}:${s.awayPoints}` }

describe('planLoseSet: the set scored again', () => {
  beforeEach(async () => { await db.open() })

  it('owner\'s case: set 1 won 25:12, fault at 17: lost 17:25; set 2 being played stays; match 1:0 -> 0:1', async () => {
    const match = { ...MATCH, status: 'live' }
    const { matchId, events, sets } = await seed({ match, sets: [{ points: pointsFor(25, 12), finished: true }, { points: 'HHA', finished: false }] })
    const ctx = ctxOf(match, { matchId, mode: 'live', liveSetIndex: 2 })
    const plan = planLoseSet(events, sets, { setIndex: 1, team: 'home', moment: faultAt(events, 1, 'home', 17, ctx) }, ctx)
    expect(plan.error).toBeUndefined()
    expect(plan.preview.set).toEqual({ before: { home: 25, away: 12 }, after: { home: 17, away: 25 } })
    expect(plan.preview.match).toMatchObject({ before: '1:0', after: '0:1', goesOn: false })
    expect(plan.log.text).toBe('Set 1 lost by team A: A 25:12 B → A 17:25 B, match 1:0 → 0:1')
    expect(plan.remarkAdd[0]).toMatch(/^Set 1, points 25:12: set lost by team A, fault found after the set \(since 17:\d+, 8 points of team A cancelled, 13 points to team B to win the set\)\. New score for set 1: 17:25\.$/)
    // no new "check these entries"
    const known = new Set(matchIssues(events, ctx).map(i => i.sig))
    expect(matchIssues(applyPlanToEvents(events, plan), ctx).filter(i => !known.has(i.sig)).map(i => i.text)).toEqual([])

    await applyCorrectionPlan(plan, { matchId, db, mode: 'live' })
    await settle()
    const after = await read(matchId)
    expect(score(after.events, 1)).toBe('17:25')
    expect(score(after.events, 2)).toBe('2:1')
    const set1 = after.sets.find(s => s.index === 1)
    expect([set1.homePoints, set1.awayPoints, set1.finished]).toEqual([17, 25, true])
    expect(after.sets.find(s => s.index === 2).finished).toBe(false)
    const end = after.events.find(e => e.type === 'set_end' && e.setIndex === 1)
    expect(end.payload).toMatchObject({ team: 'away', homePoints: 17, awayPoints: 25 })
    expect(countSetsWon(after.sets)).toEqual({ home: 0, away: 1 })
    expect(after.match.remarks).toContain('set lost by team A')
    expect(after.match.status).toBe('live')
    // the live payload's set results
    expect(liveSetResultsOf(after.sets)).toEqual([{ set: 1, home: 17, away: 25, a: 17, b: 25 }])
    // the scoresheet: set 1 box 17:25, won by B
    const sheet = buildSheetModel(normalizeMatchData({ match: after.match, homeTeam: HOME_TEAM, awayTeam: AWAY_TEAM, homePlayers: [], awayPlayers: [], sets: after.sets, events: after.events }), { lfpShown: false })
    expect([sheet.setResults[0].teamAPoints, sheet.setResults[0].teamBPoints]).toEqual([17, 25])
    expect(sheet.result).toBe('') // the match is not over: no RESULT yet

    // Remove in the corrections takes all of it back
    const head = after.events.find(e => e.type === 'rectification')
    const back = planRemoveEntry(after.events, head.id, ctx)
    expect(back.error).toBeUndefined()
    await applyCorrectionPlan(back, { matchId, db, mode: 'live' })
    await settle()
    const restored = await read(matchId)
    expect(score(restored.events, 1)).toBe('25:12')
    expect(restored.sets.find(s => s.index === 1)).toMatchObject({ homePoints: 25, awayPoints: 12 })
    expect(restored.events.find(e => e.type === 'set_end' && e.setIndex === 1).payload).toMatchObject({ team: 'home', homePoints: 25, awayPoints: 12 })
    expect(restored.match.remarks || '').not.toContain('set lost')
  })

  it('Q116: set 1 won 25:21 by A, the player not on the list came in at 19:11: B wins it 25:19', () => {
    const { events, sets } = buildMatch({ match: { ...MATCH, status: 'live' }, sets: [{ points: pointsFor(25, 21), finished: true }, { points: 'H', finished: false }] })
    const ctx = ctxOf({ ...MATCH, status: 'live' }, { liveSetIndex: 2 })
    const plan = planLoseSet(events, sets, { setIndex: 1, team: 'home', moment: faultAt(events, 1, 'home', 19, ctx) }, ctx)
    expect(plan.preview.set.after).toEqual({ home: 19, away: 25 })
    expect(score(applyPlanToEvents(events, plan), 1)).toBe('19:25')
  })

  it('at deuce the opponent needs a 2-point lead (26:24 at fault at 24: 24:26); the deciding set goes to 15', () => {
    const live = { ...MATCH, status: 'live' }
    const deuce = buildMatch({ match: live, sets: [{ points: 'HA'.repeat(24) + 'HH', finished: true }, { points: 'A', finished: false }] })
    const ctx = ctxOf(live, { liveSetIndex: 2 })
    expect(planLoseSet(deuce.events, deuce.sets, { setIndex: 1, team: 'home', moment: faultAt(deuce.events, 1, 'home', 24, ctx) }, ctx).preview.set.after).toEqual({ home: 24, away: 26 })
    const bo3 = { ...MATCH, bestOf: 3, status: 'ended' }
    const m = buildMatch({ match: bo3, sets: [{ points: pointsFor(25, 20), finished: true }, { points: pointsFor(20, 25), finished: true }, { index: 5, points: pointsFor(15, 10), finished: true }] })
    const p = planLoseSet(m.events, m.sets, { setIndex: 5, team: 'home', moment: faultAt(m.events, 5, 'home', 9, ctxOf(bo3)) }, ctxOf(bo3))
    expect(p.preview.set.after).toEqual({ home: 9, away: 15 })
    // the match over stays over, with the other winner: 1:2
    expect(p.preview.match).toMatchObject({ before: '2:1', after: '1:2', goesOn: false, winnerBefore: 'home', winnerAfter: 'away' })
    expect(p.matchPatch?.status).toBeUndefined()
    // the scoresheet: set 5 box 9:15, RESULT 2-1 (the winner's sets first), winner B
    const events = applyPlanToEvents(m.events, p)
    const sets = m.sets.map(s => ({ ...s, ...scoreFromPointEvents(events, s.index) }))
    const sheet = buildSheetModel(normalizeMatchData({ match: bo3, homeTeam: HOME_TEAM, awayTeam: AWAY_TEAM, homePlayers: [], awayPlayers: [], sets, events }), { lfpShown: false })
    expect(sheet.result).toBe('2-1')
    expect(sheet.winner).toBe(AWAY_TEAM.name)
    expect([sheet.set5FinalScoreLeft, sheet.set5FinalScoreRight].sort()).toEqual([15, 9].sort())
    // set 5 is drawn by court side: the team on the left (B here) has its 15 marks split at the change of courts
    expect(sheet.markedPointsA_Left.length + sheet.markedPointsA_Right.length).toBe(15)
    expect(sheet.markedPointsB).toHaveLength(9)
  })

  it('a match over it leaves undecided goes on: 3:1 -> 2:2, status live, approval and post-match signatures cleared', async () => {
    const ended = { ...MATCH, status: 'ended' }
    const { matchId, events, sets } = await seed({
      match: ended,
      sets: [{ points: pointsFor(25, 12), finished: true }, { points: pointsFor(25, 20), finished: true }, { points: pointsFor(20, 25), finished: true }, { points: pointsFor(25, 23), finished: true }]
    })
    const ctx = ctxOf(ended, { matchId })
    const plan = planLoseSet(events, sets, { setIndex: 1, team: 'home', moment: faultAt(events, 1, 'home', 17, ctx) }, ctx)
    expect(plan.preview.match).toMatchObject({ before: '3:1', after: '2:2', goesOn: true, winnerAfter: null })
    await applyCorrectionPlan(plan, { matchId, db, mode: 'review' })
    await settle()
    const after = await read(matchId)
    expect(after.match.status).toBe('live')
    expect(after.match.scorerSignature).toBeNull()
    expect(countSetsWon(after.sets)).toEqual({ home: 2, away: 2 })
    // nothing to fix at the match end: the match is no longer over
    expect(resultIssues({ sets: after.sets, events: after.events, match: after.match })).toEqual([])
  })

  it('refused: a set not over, a set the team did not win, and a match being played it would decide', () => {
    const live = { ...MATCH, status: 'live' }
    const ctx = ctxOf(live, { liveSetIndex: 4 })
    const m = buildMatch({ match: live, sets: [{ points: pointsFor(25, 20), finished: true }, { points: pointsFor(20, 25), finished: true }, { points: pointsFor(20, 25), finished: true }, { points: 'HA', finished: false }] })
    const at = (setIndex, team, n) => faultAt(m.events, setIndex, team, n, ctx)
    expect(planLoseSet(m.events, m.sets, { setIndex: 4, team: 'home', moment: at(4, 'home', 0) }, ctx).error).toBe('rectify.error.setNotOver')
    expect(planLoseSet(m.events, m.sets, { setIndex: 2, team: 'home', moment: at(2, 'home', 10) }, ctx).error).toBe('rectify.error.setNotWon')
    expect(planLoseSet(m.events, m.sets, { setIndex: 1, team: 'home', moment: at(1, 'home', 10) }, ctx).error).toBe('rectify.error.matchWouldEnd')
  })
})

describe('planLoseSet: one change, taken back as one (browser check 18.12.2026)', () => {
  beforeEach(async () => { await db.open() })
  const ended = { ...MATCH, status: 'ended' }
  const threeOne = [{ points: pointsFor(25, 12), finished: true }, { points: pointsFor(25, 20), finished: true }, { points: pointsFor(20, 25), finished: true }, { points: pointsFor(25, 23), finished: true }]

  async function lose(matchId, events, sets, match) {
    const ctx = ctxOf(match, { matchId })
    const plan = planLoseSet(events, sets, { setIndex: 1, team: 'home', moment: faultAt(events, 1, 'home', 17, ctx) }, ctx)
    expect(plan.error).toBeUndefined()
    await applyCorrectionPlan(plan, { matchId, db, mode: 'review' })
    await settle()
    return read(matchId)
  }

  // set 5 played after the match was reopened: away wins it 10:15
  async function playSet5(matchId) {
    const events = await db.events.where('matchId').equals(matchId).toArray()
    let seq = Math.floor(Math.max(...events.map(e => e.seq))) + 1
    const ts = '2026-10-03T21:00:00.000Z'
    const add = (type, payload) => db.events.add({ matchId, setIndex: 5, type, payload, seq: seq++, ts })
    await add('set_start', { setIndex: 5 })
    await add('lineup', { team: 'home', lineup: { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 }, isInitial: true })
    await add('lineup', { team: 'away', lineup: { I: 11, II: 12, III: 13, IV: 14, V: 15, VI: 16 }, isInitial: true })
    let h = 0, a = 0
    for (const team of [...Array(10).fill('home'), ...Array(15).fill('away')]) {
      if (team === 'home') h++; else a++
      await add('point', { team, score: { home: h, away: a } })
    }
    await add('set_end', { team: 'away', setIndex: 5, homePoints: 10, awayPoints: 15 })
    await db.sets.add({ matchId, index: 5, homePoints: 10, awayPoints: 15, finished: true, startTime: ts, endTime: ts })
    await db.matches.update(matchId, { status: 'ended' })
    await settle()
    return read(matchId)
  }

  it('one name, one line: the log row is "Set lost (fault found later)", its removal one summary', async () => {
    const { matchId, events, sets } = await seed({ match: ended, sets: threeOne })
    const after = await lose(matchId, events, sets, ended)
    const head = after.events.find(e => e.type === 'rectification')
    const ctx = ctxOf(after.match, { matchId })
    expect(describeEvent(head, after.events, ctx).title).toBe('Set lost (fault found later)')
    const back = planRemoveEntry(after.events, head.id, ctx)
    expect(describeRemoval(after.events, back, ctx)).toEqual(['Set 1 lost by team A: set 1 goes back to A 25:12 B, match 2:2 → 3:1'])
    // the set times are not touched
    expect(after.sets.map(s => [s.startTime, s.endTime])).toEqual(sets.sort((x, y) => x.index - y.index).map(s => [s.startTime, s.endTime]))
  })

  it('removed with no set played since: the score, its remark, its log line go, and the match is over again', async () => {
    const { matchId, events, sets } = await seed({ match: ended, sets: threeOne })
    const after = await lose(matchId, events, sets, ended)
    expect(after.match.status).toBe('live')
    expect(after.match.manualChanges.some(c => c.action === 'loseSet')).toBe(true)
    // the remark belongs to it: its Remove takes the whole correction back
    const remark = after.match.remarks.split('\n').find(l => /set lost by team A/.test(l))
    const head = setLostHeadOfRemark(after.events, remark)
    expect(head?.type).toBe('rectification')
    const ctx = ctxOf(after.match, { matchId })
    await applyCorrectionPlan(planRemoveEntry(after.events, head.id, ctx), { matchId, db, mode: 'review' })
    await settle()
    const back = await read(matchId)
    expect(score(back.events, 1)).toBe('25:12')
    expect(back.match.status).toBe('ended')
    expect(back.match.remarks || '').not.toMatch(/set lost/)
    expect(back.match.manualChanges.some(c => c.action === 'loseSet')).toBe(false)
  })

  it('3:1 -> set lost -> 2:2 -> set 5 played (2:3): the sheet says 3-2 for B; removal refused while set 5 is there', async () => {
    const { matchId, events, sets } = await seed({ match: ended, sets: threeOne })
    await lose(matchId, events, sets, ended)
    const after = await playSet5(matchId)
    const sheet = buildSheetModel(normalizeMatchData({ match: after.match, homeTeam: HOME_TEAM, awayTeam: AWAY_TEAM, homePlayers: [], awayPlayers: [], sets: after.sets, events: after.events }), { lfpShown: false })
    expect(sheet.result).toBe('3-2')
    expect(sheet.winner).toBe(AWAY_TEAM.name)
    expect(sheet.setResults.map(r => [r.teamAPoints, r.teamBPoints])).toEqual([[17, 25], [25, 20], [20, 25], [25, 23], [10, 15]])
    const head = after.events.find(e => e.type === 'rectification')
    const refused = planRemoveEntry(after.events, head.id, ctxOf(after.match, { matchId }))
    expect(refused.error).toBe('rectify.error.laterSetPlayed')
    expect(refused.text).toBe('Set 5 was played after this correction. Remove set 5 first (Reopen set) or keep the correction.')
  })

  it('the score of the fault: never the final score (nothing cancelled)', () => {
    const live = { ...MATCH, status: 'live' }
    const { events, sets } = buildMatch({ match: live, sets: [{ points: pointsFor(25, 12), finished: true }, { points: 'H', finished: false }] })
    const ctx = ctxOf(live, { liveSetIndex: 2 })
    const end = rectifyMoments(events, { setIndex: 1 }, ctx)[0]
    expect(end.score).toEqual({ home: 25, away: 12 })
    expect(planLoseSet(events, sets, { setIndex: 1, team: 'home', moment: end }, ctx).error).toBe('rectify.error.nothingCancelled')
  })
})

// owner 18.12.2026: the sets played after the match was decided by the
// corrected scores no longer count; shown "not counted", with a remark
describe('planLoseSet: a set played after the corrected decision is not counted', () => {
  beforeEach(async () => { await db.open() })

  it('BO3 2:1 home, set 1 lost by home: 0:2 for away, set 3 not counted (app, sheet, live, remark); removal counts it again', async () => {
    const bo3 = { ...MATCH, bestOf: 3, status: 'ended' }
    const { matchId, events, sets } = await seed({ match: bo3, sets: [{ points: pointsFor(25, 12), finished: true }, { points: pointsFor(20, 25), finished: true }, { index: 5, points: pointsFor(15, 10), finished: true }] })
    const ctx = ctxOf(bo3, { matchId })
    const plan = planLoseSet(events, sets, { setIndex: 1, team: 'home', moment: faultAt(events, 1, 'home', 17, ctx) }, ctx)
    expect(plan.error).toBeUndefined()
    expect(plan.preview.match).toMatchObject({ before: '2:1', after: '0:2', dropped: [5], goesOn: false, winnerBefore: 'home', winnerAfter: 'away' })
    expect(plan.remarkAdd).toContain('Set 3 not counted: the match was decided 0:2 after the correction of set 1.')
    // no "a set was played after the match was won" to check
    const known = new Set(matchIssues(events, ctx).map(i => i.sig))
    expect(matchIssues(applyPlanToEvents(events, plan), ctx).filter(i => !known.has(i.sig)).map(i => i.text)).toEqual([])

    await applyCorrectionPlan(plan, { matchId, db, mode: 'review' })
    await settle()
    const after = await read(matchId)
    const set3 = after.sets.find(s => s.index === 5)
    expect([set3.finished, set3.notCounted, set3.homePoints, set3.awayPoints]).toEqual([true, true, 15, 10])
    expect(countSetsWon(after.sets)).toEqual({ home: 0, away: 2 })
    expect(getMatchWinner(after.sets, 3)).toBe('away')
    expect(after.match.status).toBe('ended')
    expect(resultIssues({ sets: after.sets, events: after.events, match: after.match })).toEqual([])
    expect(after.match.remarks).toContain('Set 3 not counted')
    // the live payload: the counted sets only
    expect(liveSetResultsOf(after.sets).map(r => r.set)).toEqual([1, 2])
    // the scoresheet: RESULT 2-0 for B, set 3 kept with its points, marked not counted, won by nobody
    const sheetOf = (d) => buildSheetModel(normalizeMatchData({ match: d.match, homeTeam: HOME_TEAM, awayTeam: AWAY_TEAM, homePlayers: [], awayPlayers: [], sets: d.sets, events: d.events }), { lfpShown: false })
    const sheet = sheetOf(after)
    expect(sheet.result).toBe('2-0')
    expect(sheet.winner).toBe(AWAY_TEAM.name)
    expect(sheet.setResults[4]).toMatchObject({ teamAPoints: 15, teamBPoints: 10, teamAWon: 0, teamBWon: 0, notCounted: true })

    // removed: set 3 counts again, its remark goes, the old result is back
    const head = after.events.find(e => e.type === 'rectification')
    const back = planRemoveEntry(after.events, head.id, ctxOf(after.match, { matchId }))
    expect(back.error).toBeUndefined()
    await applyCorrectionPlan(back, { matchId, db, mode: 'review' })
    await settle()
    const restored = await read(matchId)
    expect(restored.sets.find(s => s.index === 5).notCounted).toBe(false)
    expect(countSetsWon(restored.sets)).toEqual({ home: 2, away: 1 })
    expect(restored.match.remarks || '').not.toMatch(/not counted|set lost/)
    expect(sheetOf(restored).result).toBe('2-1')
    expect(sheetOf(restored).winner).toBe(HOME_TEAM.name)
  })

  it('BO5 3:2 home, set 1 lost by home: 1:3 for away after set 4, set 5 not counted', () => {
    const bo5 = { ...MATCH, status: 'ended' }
    const { events, sets } = buildMatch({ match: bo5, sets: [{ points: pointsFor(25, 12), finished: true }, { points: pointsFor(20, 25), finished: true }, { points: pointsFor(25, 20), finished: true }, { points: pointsFor(20, 25), finished: true }, { points: pointsFor(15, 10), finished: true }] })
    const ctx = ctxOf(bo5)
    const plan = planLoseSet(events, sets, { setIndex: 1, team: 'home', moment: faultAt(events, 1, 'home', 17, ctx) }, ctx)
    expect(plan.preview.match).toMatchObject({ before: '3:2', after: '1:3', dropped: [5], winnerAfter: 'away' })
    expect(plan.setUpdates).toContainEqual({ setIndex: 5, changes: { notCounted: true } })
  })
})

// what the device uploads for the server's copy (its PDF, the scoresheet site):
// the set end of the set not counted, with the flag in its payload, and the
// match's set results and winner without that set
describe('planLoseSet: the upload of a set not counted', () => {
  it('queues the set end with notCounted and set_results / winner / final_score without it', async () => {
    await db.open()
    await Promise.all(db.tables.map(t => t.clear()))
    const bo3 = { ...MATCH, bestOf: 3, status: 'ended' }
    const built = buildMatch({ match: bo3, sets: [{ points: pointsFor(25, 12), finished: true }, { points: pointsFor(20, 25), finished: true }, { index: 5, points: pointsFor(15, 10), finished: true }] })
    const matchId = await db.matches.add({ ...bo3, id: undefined, seed_key: 'match_1759740000000_nc12ab', test: false })
    for (const x of built.sets) await db.sets.add({ ...x, id: undefined, matchId })
    for (const e of built.events) await db.events.add({ ...e, id: undefined, matchId })
    const { events, sets } = await read(matchId)
    const ctx = ctxOf(bo3, { matchId })
    await db.sync_queue.clear()
    await applyCorrectionPlan(planLoseSet(events, sets, { setIndex: 1, team: 'home', moment: faultAt(events, 1, 'home', 17, ctx) }, ctx), { matchId, db, mode: 'review' })
    await settle()
    const jobs = await db.sync_queue.toArray()
    const end5 = jobs.filter(j => j.resource === 'event' && j.action === 'insert').map(j => j.payload).find(p => p.type === 'set_end' && p.set_index === 5)
    expect(end5?.payload?.notCounted).toBe(true)
    const m = jobs.filter(j => j.resource === 'match').map(j => j.payload).find(p => p.set_results)
    expect(m.set_results.map(x => x.set)).toEqual([1, 2])
    expect(m.winner).toBe('away')
    expect(m.final_score).toBe('0-2')
  })
})
