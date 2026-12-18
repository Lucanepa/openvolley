import { describe, it, expect } from 'vitest'
import { setsWonToShow } from '../referee/setsWon.js'

// A2-F1: the referee showed 1:0 at the end of a 2:0 match (its live state
// missed the last set's end) and kept it after a reload.
describe('referee sets won: the finished set rows win over a live state that is behind', () => {
  it('a stale live state (1:0) gives way to the rows (2:0)', () => {
    expect(setsWonToShow({ home: 2, away: 0 }, { home: 1, away: 0 })).toEqual({ home: 2, away: 0 })
  })

  it('a live state ahead of the rows (the set end not in the rows yet) still wins', () => {
    expect(setsWonToShow({ home: 1, away: 1 }, { home: 2, away: 1 })).toEqual({ home: 2, away: 1 })
  })

  it('the same count: the live state (as before)', () => {
    expect(setsWonToShow({ home: 1, away: 0 }, { home: 0, away: 1 })).toEqual({ home: 0, away: 1 })
  })

  it('no live state, or no counts in it: the rows', () => {
    expect(setsWonToShow({ home: 2, away: 1 }, null)).toEqual({ home: 2, away: 1 })
    expect(setsWonToShow({ home: 2, away: 1 }, { home: null, away: null })).toEqual({ home: 2, away: 1 })
  })
})
