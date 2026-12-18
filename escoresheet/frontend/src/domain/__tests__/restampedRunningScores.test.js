// A1-F5 / A5-F12: a decision change that swaps a point to the other team must
// restamp the running score the swapped point and the later points carry, so
// recomputeMatch on the result has nothing to rewrite (stale stored scores were
// proposed as corrections after a swap).
import { describe, it, expect } from 'vitest'
import { restampedRunningScores } from '../corrections'
import { recomputeMatch } from '../recompute'

const apply = (events, fixes) => events.map(e => {
  const fix = fixes.find(f => f.id === e.id)
  return fix ? { ...e, payload: fix.payload } : e
})

describe('restampedRunningScores', () => {
  it('restamps the swapped point and the later points of the set, and only those', () => {
    const events = [
      { id: 1, setIndex: 1, seq: 1, type: 'point', payload: { team: 'home', score: { home: 1, away: 0 } } },
      { id: 2, setIndex: 1, seq: 2, type: 'point', payload: { team: 'away', score: { home: 2, away: 0 } } }, // swapped to away
      { id: 3, setIndex: 1, seq: 3, type: 'point', payload: { team: 'away', score: { home: 2, away: 1 } } },
      { id: 4, setIndex: 2, seq: 4, type: 'point', payload: { team: 'home', score: { home: 1, away: 0 } } }
    ]
    const fixes = restampedRunningScores(events, 1)
    expect(fixes.map(f => [f.id, f.payload.score])).toEqual([
      [2, { home: 1, away: 1 }],
      [3, { home: 1, away: 2 }]
    ])
    expect(restampedRunningScores(apply(events, fixes), 1)).toEqual([])
  })
  it('after the restamp, recomputeMatch proposes no score rewrite', () => {
    const events = [
      { id: 1, setIndex: 1, seq: 1, type: 'point', payload: { team: 'home', score: { home: 1, away: 0 } } },
      { id: 2, setIndex: 1, seq: 2, type: 'point', payload: { team: 'away', score: { home: 2, away: 0 } } },
      { id: 3, setIndex: 1, seq: 3, type: 'point', payload: { team: 'away', score: { home: 2, away: 1 } } }
    ]
    const fixed = apply(events, restampedRunningScores(events, 1))
    const out = recomputeMatch(fixed, {})
    const scoreRewrites = (out.update || []).filter(u => u.changes?.payload?.score)
    expect(scoreRewrites).toEqual([])
  })
})

// The monkey's minimised replay (chaos 18.12.2026, a5/monkey
// s21-guest-kid-match-replay): set 1, the first point (home, 1:0) changed to
// away by a decision change; the point kept {home:1, away:0} and the rebuild
// proposed {home:0, away:1}
describe('restampedRunningScores: the monkey replay s21', () => {
  it('the swapped first point carries 0:1 and the rebuild proposes no score rewrite', async () => {
    const { buildMatch, MATCH } = await import('./fixtures/correctionsMatch')
    const { events } = buildMatch({ match: { ...MATCH, status: 'live' }, sets: [{ points: 'H', finished: false }] })
    const point = events.find(e => e.type === 'point')
    expect(point.payload.score).toEqual({ home: 1, away: 0 })
    const swapped = events.map(e => (e.id === point.id ? { ...e, payload: { ...e.payload, team: 'away', swappedFrom: 'home' } } : e))
    const fixes = restampedRunningScores(swapped, 1)
    expect(fixes).toEqual([{ id: point.id, payload: { team: 'away', score: { home: 0, away: 1 }, swappedFrom: 'home' } }])
    const out = recomputeMatch(apply(swapped, fixes), { match: { ...MATCH, status: 'live' } })
    expect((out.update || []).filter(u => u.changes?.payload?.score)).toEqual([])
  })
})
