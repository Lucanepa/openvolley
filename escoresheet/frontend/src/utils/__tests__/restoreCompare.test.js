// utils/restoreCompare: the R1 re-test (18.12.2026) restore of a stale backup
import { describe, it, expect } from 'vitest'
import { actionCount, serverAheadOf, byStateThenTime, latestSetScore, liveRoomAhead } from '../restoreCompare'

const point = (seq, extra = {}) => ({ type: 'point', seq, ...extra })
const KEY = 'match_1_restore'

describe('restore compare', () => {
  it('counts actions without voided events, line-up rows and local-only marks', () => {
    expect(actionCount([point(1), point(2, { voided_at: '2026-12-18' }), { type: 'lineup' }, { type: 'rally_start' }, { type: 'timeout' }])).toBe(2)
  })

  it('a backup with less than the server: how many actions more and the server\'s score', () => {
    const backup = { match: { seed_key: KEY }, events: [{ type: 'coin_toss' }, point(1)], sets: [{ index: 1, homePoints: 1, awayPoints: 0 }] }
    const server = { match: { external_id: KEY, status: 'live' }, events: [{ type: 'coin_toss' }, ...[1, 2, 3, 4, 5].map((s) => point(s))], sets: [{ index: 1, home_points: 3, away_points: 2 }] }
    expect(serverAheadOf(backup, server)).toEqual({ more: 4, score: { set: 1, home: 3, away: 2 }, closed: false })
    expect(serverAheadOf(server, backup)).toBeNull()
    expect(serverAheadOf(backup, { ...server, match: { external_id: 'other' } })).toBeNull()
    expect(latestSetScore([])).toBeNull()
  })

  it('the list: the server copy first, then by the state inside, not by upload time', () => {
    const rows = [
      { name: 'stale', setIndex: 1, homeScore: 1, awayScore: 0, at: 30 }, // uploaded last, holds 1:0
      { name: 'db', source: 'database', setIndex: 1, leftScore: 3, rightScore: 2, at: 20 },
      { name: 'toss', setIndex: 1, homeScore: 0, awayScore: 0, at: 10 },
      { name: 'set2', setIndex: 2, homeScore: 0, awayScore: 1, at: 5 },
      { name: 'same-later', setIndex: 1, homeScore: 0, awayScore: 0, at: 12 }
    ]
    expect(rows.sort(byStateThenTime((r) => r.at)).map((r) => r.name)).toEqual(['db', 'set2', 'stale', 'same-later', 'toss'])
  })
})

describe('liveRoomAhead', () => {
  const sets = [{ index: 2, homePoints: 3, awayPoints: 1 }]
  it('ahead: a later set, or the same set with more points', () => {
    expect(liveRoomAhead({ set: 2, home: 5, away: 3 }, sets)).toBe(true)
    expect(liveRoomAhead({ set: 3, home: 0, away: 0 }, sets)).toBe(true)
  })
  it('not ahead: the same score, a lower one, no room, no backup score', () => {
    expect(liveRoomAhead({ set: 2, home: 3, away: 1 }, sets)).toBe(false)
    expect(liveRoomAhead({ set: 2, home: 1, away: 1 }, sets)).toBe(false)
    expect(liveRoomAhead({ set: 1, home: 25, away: 20 }, sets)).toBe(false)
    expect(liveRoomAhead(null, sets)).toBe(false)
    expect(liveRoomAhead({ set: 2, home: 5, away: 3 }, [])).toBe(false)
  })
})
