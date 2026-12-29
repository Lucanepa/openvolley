// A sanction removed or changed: its point and the substitution it forced go
// too when the scorer says so (owner 29.12.2026), however much was played since
import { describe, it, expect } from 'vitest'
import { applyPlanToEvents, planEditEvent, planRemoveSanctionWith, sanctionFollowers, lostFollowers, scoreTimeline } from '../manualCorrections'
import { matchIssues } from '../recompute'
import { scoreFromPointEvents } from '../rules'
import { buildSetData, eventsBySet } from '../../../scoresheet_pdf/utils/setModel'
import { buildMatch, MATCH, HOME_TEAM, AWAY_TEAM, HOME_LINEUP } from './fixtures/correctionsMatch'

const LIVE = { ...MATCH, status: 'live' }
const ctx = { match: LIVE, homeTeam: HOME_TEAM, awayTeam: AWAY_TEAM, matchId: 1, mode: 'live', liveSetIndex: 1 }
const score = (events) => scoreFromPointEvents(events, 1)
const circled = (events) => buildSetData({ match: LIVE, sets: [{ index: 1, ...score(events) }], teamAKey: 'home', teamBKey: 'away', set5SwitchAt: 8, eventsOfSet: eventsBySet(events) }, 1, false).leftCircledPoints
const lastLineup = (events, team) => events.filter(e => e.type === 'lineup' && e.payload.team === team).sort((a, b) => a.seq - b.seq).pop().payload.lineup

// a penalty of an away player after 4 points; the next point (home's) is its point, 5 more follow
function withPenalty() {
  const m = buildMatch({ match: LIVE, sets: [{ points: 'HAAHHAHAAH', extras: [{ at: 4, type: 'sanction', payload: { team: 'away', type: 'penalty', playerType: 'player', playerNumber: 12 } }] }] })
  const ev = m.events.find(e => e.type === 'sanction')
  const pp = m.events.find(e => e.type === 'point' && e.seq > ev.seq)
  pp.payload = { ...pp.payload, penaltySeq: ev.seq }
  return { ...m, ev, pp, events: m.events.filter(e => !(e.type === 'rally_start' && e.seq > ev.seq && e.seq < pp.seq)) }
}

describe('a penalty and its point', () => {
  it('kept: only the sanction goes, the point is no longer circled', () => {
    const { events, ev, pp } = withPenalty()
    expect(circled(events)).toEqual([3])
    expect(sanctionFollowers(events, ev)).toEqual({ point: pp, substitution: null })
    const after = applyPlanToEvents(events, planRemoveSanctionWith(events, ev.id, {}, ctx))
    expect(score(after)).toEqual(score(events))
    expect(circled(after)).toEqual([])
  })

  it('removed with it, five points later: score, circle and line-ups follow, nothing is left broken', () => {
    const { events, ev } = withPenalty()
    const plan = planRemoveSanctionWith(events, ev.id, { point: true }, ctx)
    expect(plan.error).toBeUndefined()
    expect(plan.notes.map(n => n.key)).not.toContain('corrections.note.pointStays')
    const after = applyPlanToEvents(events, plan)
    expect(score(after)).toEqual({ homePoints: 4, awayPoints: 5 })
    expect(circled(after)).toEqual([])
    // the line-ups are those of the same set played without that point
    const same = buildMatch({ match: LIVE, sets: [{ points: 'HAAHAHAAH' }] }).events
    for (const team of ['home', 'away']) expect(lastLineup(after, team)).toEqual(lastLineup(same, team))
    expect(matchIssues(after, ctx).length).toBe(matchIssues(events, ctx).length)
  })

  it('changed to a warning: the point stays, or goes when chosen', () => {
    const { events, ev, pp } = withPenalty()
    const at = scoreTimeline(events, 1).findIndex(x => x.kinds.includes('sanction'))
    const target = { playerType: 'player', playerNumber: 12 }
    expect(lostFollowers(events, ev, { team: 'away', type: 'warning', ...target }).point).toBe(pp)
    expect(lostFollowers(events, ev, { team: 'away', type: 'penalty', ...target }).point).toBeNull()
    const stays = planEditEvent(events, ev.id, { type: 'warning', target, at, also: { point: false } }, ctx)
    expect(score(applyPlanToEvents(events, stays))).toEqual(score(events))
    expect(stays.notes.map(n => n.key)).toContain('corrections.note.pointStays')
    const goes = planEditEvent(events, ev.id, { type: 'warning', target, at, also: { point: true } }, ctx)
    const after = applyPlanToEvents(events, goes)
    expect(after.find(e => e.id === ev.id).payload.type).toBe('warning')
    expect(score(after)).toEqual({ homePoints: 4, awayPoints: 5 })
    expect(circled(after)).toEqual([])
  })
})

describe('an expulsion and its substitution', () => {
  const out = HOME_LINEUP.II
  const m = () => {
    const r = buildMatch({ match: LIVE, sets: [{ points: 'HAAHHAH', extras: [
      { at: 3, type: 'sanction', payload: { team: 'home', type: 'expulsion', playerType: 'player', playerNumber: Number(out) } },
      { at: 3, type: 'substitution', payload: { team: 'home', playerOut: String(out), playerIn: '99', isExpelled: true } }
    ] }] })
    return { ...r, ev: r.events.find(e => e.type === 'sanction'), sub: r.events.find(e => e.type === 'substitution') }
  }

  it('kept: the substitute stays on court', () => {
    const { events, ev, sub } = m()
    expect(sanctionFollowers(events, ev).substitution).toBe(sub)
    const after = applyPlanToEvents(events, planRemoveSanctionWith(events, ev.id, {}, ctx))
    expect(Object.values(lastLineup(after, 'home')).map(String)).toContain('99')
  })

  it('undone with it: the player is back in every later line-up', () => {
    const { events, ev, sub } = m()
    const plan = planRemoveSanctionWith(events, ev.id, { substitution: true }, ctx)
    const after = applyPlanToEvents(events, plan)
    expect(after.some(e => e.id === sub.id || e.id === ev.id)).toBe(false)
    const now = Object.values(lastLineup(after, 'home')).map(String)
    expect(now).toContain(String(out))
    expect(now).not.toContain('99')
    expect(score(after)).toEqual(score(events))
  })

  it('a regular substitution of the same player is none of it', () => {
    const { events, ev, sub } = m()
    sub.payload = { ...sub.payload, isExpelled: false }
    expect(sanctionFollowers(events, ev).substitution).toBeNull()
  })
})
