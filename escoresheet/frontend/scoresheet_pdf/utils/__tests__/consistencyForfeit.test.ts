// A1-F8 / A5-F13: a forfeited set's score is awarded, not the rallies recorded
// before it, so no "points recorded do not match" warning; texts are translatable.
import { describe, it, expect } from 'vitest'
import { consistencyWarnings } from '../scoresheetModel'

const rallies = (setIndex: number, team: string, n: number) =>
  Array.from({ length: n }, (_, i) => ({ type: 'point', setIndex, seq: setIndex * 100 + i, payload: { team } }))

describe('consistencyWarnings and forfeits', () => {
  it('a default (match forfeit) rewrites the played set to 25:0: no warning for its rallies', () => {
    const sets = [{ index: 1, homePoints: 25, awayPoints: 0, finished: true }]
    const events = [
      ...rallies(1, 'home', 1),
      { type: 'set_end', setIndex: 1, seq: 900, payload: { reason: 'forfait' } },
      { type: 'forfait', setIndex: 1, seq: 901, payload: { setsBefore: [{ index: 1, homePoints: 1, awayPoints: 0 }] } }
    ]
    expect(consistencyWarnings({ sets, events, teamAKey: 'home' })).toEqual([])
  })
  it('a set-scope forfeit (awarded set) is not checked either', () => {
    const sets = [{ index: 2, homePoints: 25, awayPoints: 12, finished: true }]
    const events = [...rallies(2, 'away', 12), { type: 'set_end', setIndex: 2, seq: 900, payload: { reason: 'forfait' } }]
    expect(consistencyWarnings({ sets, events, teamAKey: 'home' })).toEqual([])
  })
  it('a played set without a forfeit still warns', () => {
    const sets = [{ index: 1, homePoints: 25, awayPoints: 20, finished: true }]
    expect(consistencyWarnings({ sets, events: rallies(1, 'home', 3), teamAKey: 'home' })).toHaveLength(1)
  })
  it('the warning texts come from the translator with their values', () => {
    const sets = [{ index: 1, homePoints: 2, awayPoints: 0, finished: true }]
    const seen: string[] = []
    const out = consistencyWarnings({
      sets, events: rallies(1, 'home', 1), teamAKey: 'home',
      translate: (key, fallback, params) => { seen.push(key); return `${key}|${params.home}:${params.away}|${fallback.length > 0}` }
    })
    expect(out).toEqual(['matchEnd.sheetWarnings.pointsMismatch|1:0|true'])
    expect(seen).toEqual(['matchEnd.sheetWarnings.pointsMismatch'])
  })
})
