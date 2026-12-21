import { describe, it, expect } from 'vitest'
import { deviceMatchRows, duplicateGameNumbers, isOpenOfficialMatch, jobsOfMatch, matchGameNumber, resumeStage, setScore } from '../deviceMatches'

const confirmed = '2026-10-01T10:00:00.000Z'

describe('deviceMatchRows', () => {
  // The phone of 2026-10-19: a restored match of game 402397 (7.10) and a
  // new one of the same game (10.10), plus a test match and a draft
  const matches = [
    { id: 2, status: 'ended', game_n: 402397, createdAt: '2026-10-07T13:38:55.083Z', matchInfoConfirmedAt: confirmed, homeTeamId: 21, awayTeamId: 22 },
    { id: 1, status: 'scheduled', gameNumber: '402397', createdAt: '2026-10-10T19:31:56.821Z', matchInfoConfirmedAt: confirmed, cloudBlock: { code: 'OV_GAME_TAKEN' } },
    { id: 3, status: 'live', test: true, createdAt: '2026-10-19T21:00:00.000Z', matchInfoConfirmedAt: confirmed },
    { id: 4, status: 'scheduled', createdAt: '2026-10-19T21:31:58.368Z' },
    { id: 5, status: 'final', createdAt: '2026-09-01T10:00:00.000Z', matchInfoConfirmedAt: confirmed }
  ]

  it('lists the open official matches, newest first, with their teams', () => {
    const rows = deviceMatchRows(matches, new Map([[21, 'VBC Muster'], [22, 'TV Beispiel']]))
    expect(rows.map(r => r.id)).toEqual([1, 2])
    expect(rows[1]).toMatchObject({ home: 'VBC Muster', away: 'TV Beispiel', gameN: '402397', status: 'ended', cloudBlock: null })
    expect(rows[0]).toMatchObject({ home: null, away: null, gameN: '402397', cloudBlock: { code: 'OV_GAME_TAKEN' } })
  })

  it('flags a game number that is on the device twice', () => {
    expect([...duplicateGameNumbers(deviceMatchRows(matches))]).toEqual(['402397'])
    expect(duplicateGameNumbers([{ gameN: '1' }, { gameN: '2' }, { gameN: null }, { gameN: null }]).size).toBe(0)
  })

  // The self-check on open flagged two copies of one official match that
  // each hold something (utils/deviceSelfCheck): both are listed as copies,
  // also one restored without matchInfoConfirmedAt
  it('lists and marks the copies the self-check flagged', () => {
    const copies = [
      { id: 7, status: 'live', seed_key: 'match_1_a', createdAt: '2026-10-20T10:00:00.000Z', matchInfoConfirmedAt: confirmed },
      { id: 8, status: 'live', seed_key: 'match_1_a', createdAt: '2026-10-21T10:00:00.000Z' },
      { id: 9, status: 'final', seed_key: 'match_1_a', createdAt: '2026-10-21T10:00:00.000Z' }
    ]
    expect(deviceMatchRows(copies).map(r => r.id)).toEqual([7])
    const rows = deviceMatchRows(copies, new Map(), { duplicateIds: [7, 8, 9] })
    expect(rows.map(r => [r.id, r.duplicate])).toEqual([[8, true], [7, true]])
    expect(deviceMatchRows(matches).every(r => r.duplicate === false)).toBe(true)
  })

  // The home screen says what the server said about each match (the owner,
  // 2026-10-27; utils/deviceSelfCheck copyState)
  it('carries each row\'s seed key and the state stateOf gives it', () => {
    const rows = deviceMatchRows([{ id: 1, status: 'live', seed_key: 'match_1_a', matchInfoConfirmedAt: confirmed }], new Map(), { stateOf: (m) => `state of ${m.id}` })
    expect(rows[0]).toMatchObject({ seedKey: 'match_1_a', state: 'state of 1' })
    expect(deviceMatchRows(matches)[0].state).toBeNull()
  })

  it('reads the game number from any of its fields', () => {
    expect(matchGameNumber({ gameN: 7 })).toBe('7')
    expect(matchGameNumber({ game_n: 8 })).toBe('8')
    expect(matchGameNumber({ gameNumber: '9' })).toBe('9')
    expect(matchGameNumber({ gameNumber: '' })).toBeNull()
    expect(matchGameNumber({})).toBeNull()
  })

  it('an unconfirmed draft, a test match and a final match are not open official matches', () => {
    expect(isOpenOfficialMatch(matches[2])).toBe(false)
    expect(isOpenOfficialMatch(matches[3])).toBe(false)
    expect(isOpenOfficialMatch(matches[4])).toBe(false)
    expect(isOpenOfficialMatch(matches[0])).toBe(true)
  })
})

describe('jobsOfMatch', () => {
  const jobs = [
    { id: 1, resource: 'match', action: 'insert', payload: { external_id: 'match_1_a' } },
    { id: 2, resource: 'event', action: 'insert', payload: { external_id: 'match_1_a:e:5', match_id: 'match_1_a' } },
    { id: 3, resource: 'match', action: 'delete', payload: { id: 'match_2_b' } },
    { id: 4, resource: 'match', action: 'restore', payload: { match: { external_id: 'match_1_a' } } },
    { id: 5, resource: 'set', action: 'insert', payload: { external_id: 'match_2_b:s:1', match_id: 'match_2_b' } }
  ]

  it("takes one match's jobs and leaves the other match's", () => {
    expect(jobsOfMatch(jobs, 'match_1_a').map(j => j.id)).toEqual([1, 2, 4])
    expect(jobsOfMatch(jobs, 'match_2_b').map(j => j.id)).toEqual([3, 5])
  })

  it('a match without a seed key has no jobs', () => {
    expect(jobsOfMatch(jobs, null)).toEqual([])
  })
})

describe('setScore: where a match stands (the home screen\'s Continue card, Take back\'s comparison)', () => {
  it('the latest set and its points, and the sets each team won, from local rows or the server\'s', () => {
    const local = [
      { index: 2, homePoints: 20, awayPoints: 25, finished: true },
      { index: 1, homePoints: 25, awayPoints: 20, finished: true },
      { index: 3, homePoints: 12, awayPoints: 10, finished: false }
    ]
    expect(setScore(local)).toEqual({ set: 3, home: 12, away: 10, setsHome: 1, setsAway: 1 })
    const server = [
      { index: 1, home_points: 25, away_points: 23, finished: true },
      { index: 2, home_points: 14, away_points: 12, finished: false }
    ]
    expect(setScore(server)).toEqual({ set: 2, home: 14, away: 12, setsHome: 1, setsAway: 0 })
  })

  // audit 20.12: after a correction, BO3 0:2 and a 15:13 decider not counted
  it('a set not counted is left out: the local row\'s flag, or the server copy\'s set end', () => {
    const rows = [
      { index: 1, homePoints: 17, awayPoints: 25, finished: true },
      { index: 2, homePoints: 20, awayPoints: 25, finished: true },
      { index: 5, homePoints: 15, awayPoints: 13, finished: true, notCounted: true }
    ]
    expect(setScore(rows, 3)).toEqual({ set: 2, home: 20, away: 25, setsHome: 0, setsAway: 2 })
    const server = rows.map(({ notCounted, homePoints, awayPoints, ...r }) => ({ ...r, home_points: homePoints, away_points: awayPoints }))
    const events = [{ type: 'set_end', set_index: 5, payload: { notCounted: true } }]
    expect(setScore(server, 3, events)).toMatchObject({ setsHome: 0, setsAway: 2 })
  })

  it('no set yet: not started', () => {
    expect(setScore([])).toEqual({ set: null, home: 0, away: 0, setsHome: 0, setsAway: 0 })
    expect(setScore(null).set).toBeNull()
  })

  // 28.11.2026: the Continue card said "Set 5" for a best-of-3 decider (the
  // tie-break slot, index 5) while the scoring screen said SET 3
  it('a best-of-3 decider is set 3; best of 5 keeps set 5', () => {
    const decider = [
      { index: 1, homePoints: 25, awayPoints: 20, finished: true },
      { index: 2, homePoints: 20, awayPoints: 25, finished: true },
      { index: 5, homePoints: 8, awayPoints: 6, finished: false }
    ]
    expect(setScore(decider, 3)).toEqual({ set: 3, home: 8, away: 6, setsHome: 1, setsAway: 1 })
    expect(setScore(decider, '3').set).toBe(3)
    const fifth = [1, 2, 3, 4].map(index => ({ index, homePoints: index % 2 ? 25 : 20, awayPoints: index % 2 ? 20 : 25, finished: true }))
      .concat({ index: 5, homePoints: 8, awayPoints: 6, finished: false })
    expect(setScore(fifth, 5).set).toBe(5)
    expect(setScore(fifth).set).toBe(5)
    // the sets before the decider keep their numbers
    expect(setScore(decider.slice(0, 2), 3).set).toBe(2)
  })
})

describe('resumeStage (where Continue opens a match with no set yet)', () => {
  const signatures = { homeCoachSignature: 'a', homeCaptainSignature: 'b', awayCoachSignature: 'c', awayCaptainSignature: 'd' }
  const toss = { coinTossTeamA: 'home', coinTossTeamB: 'away', coinTossServeA: true, coinTossServeB: false }

  it('an official match opens Match Setup until it is live', () => {
    expect(resumeStage({ status: 'scheduled' })).toBe('setup')
    expect(resumeStage({ status: 'scheduled', ...signatures })).toBe('setup')
    expect(resumeStage({ status: 'live' })).toBe(null)
  })

  it('a test match: Match Setup until signed, then the coin toss', () => {
    expect(resumeStage({ status: 'scheduled', test: true })).toBe('setup')
    expect(resumeStage({ status: 'scheduled', test: true, ...signatures })).toBe('coinToss')
    expect(resumeStage({ status: 'scheduled', test: true, ...signatures, ...toss })).toBe(null)
  })

  it('an easy match has no Match Setup: the coin toss until it is confirmed', () => {
    expect(resumeStage({ status: 'scheduled', test: true, easy: true })).toBe('coinToss')
    expect(resumeStage({ status: 'scheduled', test: true, easy: true, ...toss })).toBe(null)
  })

  it('past both, or no match', () => {
    for (const status of ['live', 'ended', 'approved', 'final']) expect(resumeStage({ status, test: true })).toBe(null)
    expect(resumeStage(null)).toBe(null)
  })
})
