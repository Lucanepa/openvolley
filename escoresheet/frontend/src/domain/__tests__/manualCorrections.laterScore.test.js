// Corrections that move an entry to a later score, and the deciding set's
// change of courts by a point given to the other team.
import { describe, it, expect } from 'vitest'
import { baseDraft, applyStep } from '../correctionDraft'
import { planEditEvent, planLastPointOtherTeam, planAddPoint, planRemovePoint, applyPlanToEvents, scoreTimeline } from '../manualCorrections'
import { pointOfPenalty } from '../sanctions'
import { scoreBeforeEvent } from '../describe'
import { matchIssues } from '../recompute'
import { buildMatch, MATCH, HOME_TEAM, AWAY_TEAM, pointsFor } from './fixtures/correctionsMatch'

const LIVE = { ...MATCH, status: 'live' }
const ctxOf = (liveSetIndex, match = LIVE) => ({ match, homeTeam: HOME_TEAM, awayTeam: AWAY_TEAM, matchId: 1, mode: 'live', liveSetIndex })

describe('a substitution edited to a later score', () => {
  it('is accepted when the players are on court and on the bench there', () => {
    const { events } = buildMatch({ match: LIVE, sets: [{ points: 'HAHAHAHAH', extras: [{ at: 3, type: 'substitution', payload: { team: 'home', playerOut: 3, playerIn: 7 } }] }] })
    const sub = events.find(e => e.type === 'substitution')
    const at = scoreTimeline(events, 1).findIndex(x => x.home === 5 && x.away === 4)
    const plan = planEditEvent(events, sub.id, { setIndex: 1, team: 'home', at, playerOut: 3, playerIn: 7 }, ctxOf(1))
    expect(plan.error).toBeUndefined()
    const moved = applyPlanToEvents(events, plan).find(e => e.id === sub.id)
    expect(scoreBeforeEvent(applyPlanToEvents(events, plan), moved)).toEqual({ home: 5, away: 4 })
  })
})

describe('a penalty edited to a score after the point it gave', () => {
  it('circles the next point of the other team, the one the preview names', () => {
    const payload = { team: 'away', type: 'penalty', playerType: 'player', playerNumber: 12 }
    const m = buildMatch({ match: LIVE, sets: [
      { points: 'HHHHHAAAAA' + 'H'.repeat(20), finished: true },
      { points: 'HAHAHHHAH', finished: false, extras: [{ at: 5, type: 'sanction', payload }] }
    ] })
    const sanction = m.events.find(e => e.type === 'sanction')
    const pp = m.events.filter(e => e.type === 'point' && e.setIndex === 2 && e.seq > sanction.seq)[0]
    pp.payload = { ...pp.payload, penaltySeq: sanction.seq }
    const own = m.events.filter(e => e.type === 'rally_start' && e.setIndex === 2 && e.seq < pp.seq && e.seq > sanction.seq)
    const events = m.events.filter(e => !own.includes(e))
    const ctx = ctxOf(2)

    const at = scoreTimeline(events, 2).findIndex(x => x.home === 5 && x.away === 2)
    const plan = planEditEvent(events, sanction.id, { setIndex: 2, team: 'away', type: 'penalty', target: { playerType: 'player', playerNumber: 12 }, at, pointAlreadyGiven: true }, ctx)
    expect(plan.error).toBeUndefined()
    const after = applyPlanToEvents(events, plan)
    const moved = after.find(e => e.id === sanction.id)
    expect(scoreBeforeEvent(after, pointOfPenalty(after, moved))).toEqual({ home: 5, away: 3 })
    expect(matchIssues(after, ctx).map(i => i.key).filter(k => /penalty/i.test(k))).toEqual([])
  })
})

describe('deciding set at 7:7, "Last point went to the wrong team"', () => {
  it('changes the courts with it, and back when no team is on 8 any more', () => {
    const match = { ...LIVE, set5CourtSwitched: false }
    const { events, sets } = buildMatch({ match, sets: [
      { index: 1, points: pointsFor(25, 20), finished: true }, { index: 2, points: pointsFor(25, 20), finished: true },
      { index: 3, points: pointsFor(20, 25), finished: true }, { index: 4, points: pointsFor(20, 25), finished: true },
      { index: 5, points: 'HAHAHAHAHAHAHA', finished: false }] })
    const draft = baseDraft({ events, match, sets })
    const swapped = applyStep(draft, planLastPointOtherTeam(events, { setIndex: 5 }, ctxOf(5, match)))
    expect(swapped.match.set5CourtSwitched).toBe(true)
    // "+" and "−" on the board, the same
    const added = applyStep(draft, planAddPoint(events, sets, { setIndex: 5, team: 'home' }, ctxOf(5, match)))
    expect(added.match.set5CourtSwitched).toBe(true)
    const back = applyStep(added, planRemovePoint(added.events, added.sets, { setIndex: 5, team: 'home' }, ctxOf(5, added.match)))
    expect(back.match.set5CourtSwitched).toBe(false)
  })
  it('is accepted once the courts were changed', () => {
    const match = { ...LIVE, set5CourtSwitched: true }
    const { events } = buildMatch({ match, sets: [
      { index: 1, points: pointsFor(25, 20), finished: true }, { index: 2, points: pointsFor(25, 20), finished: true },
      { index: 3, points: pointsFor(20, 25), finished: true }, { index: 4, points: pointsFor(20, 25), finished: true },
      { index: 5, points: 'HAHAHAHAHAHAHA', finished: false }] })
    expect(planLastPointOtherTeam(events, { setIndex: 5 }, ctxOf(5, match)).error).toBeUndefined()
  })
})
