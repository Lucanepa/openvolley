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
