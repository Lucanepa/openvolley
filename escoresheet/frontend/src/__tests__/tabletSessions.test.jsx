import { describe, it, expect, vi, beforeEach } from 'vitest'

const SEED = 'match_1791215210058_yxkc82'

const sync = vi.hoisted(() => ({
  validatePin: vi.fn(),
  validatePinSupabase: vi.fn()
}))

vi.mock('../utils/serverDataSync', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, validatePin: sync.validatePin, validatePinSupabase: sync.validatePinSupabase }
})

import { readBenchSession, validateBenchPin, benchGameLabel, keepRefusedBenchSession, BENCH_RESTORE_GRACE_MS } from '../BenchApp'
import { revalidateRefereeSession } from '../RefereeApp'

beforeEach(() => {
  sync.validatePin.mockReset()
  sync.validatePinSupabase.mockReset()
  localStorage.clear()
  sessionStorage.clear()
})

describe('bench session (survives a reload)', () => {
  it('reads only a complete stored session', () => {
    expect(readBenchSession()).toBeNull()
    sessionStorage.setItem('bench_session', JSON.stringify({ matchId: SEED, team: 'home', pin: '372449' }))
    expect(readBenchSession()).toMatchObject({ matchId: SEED, team: 'home' })
    sessionStorage.setItem('bench_session', JSON.stringify({ matchId: SEED, team: 'left', pin: '372449' }))
    expect(readBenchSession()).toBeNull()
    sessionStorage.setItem('bench_session', '{broken')
    expect(readBenchSession()).toBeNull()
  })

  it('keeps the PIN for this tab only: an older localStorage session moves over once (S3 L1)', () => {
    localStorage.setItem('bench_session', JSON.stringify({ matchId: SEED, team: 'home', pin: '372449' }))
    expect(readBenchSession()).toMatchObject({ matchId: SEED, team: 'home', pin: '372449' })
    expect(localStorage.getItem('bench_session')).toBeNull()
    expect(JSON.parse(sessionStorage.getItem('bench_session'))).toMatchObject({ pin: '372449' })
  })

  it('checks the PIN in the cloud first, then on the LAN relay', async () => {
    sync.validatePinSupabase.mockResolvedValue({ success: false, error: 'Invalid PIN code' })
    sync.validatePin.mockResolvedValue({ success: true, match: { id: SEED, homeTeamConnectionEnabled: true } })
    const r = await validateBenchPin('372449', 'home')
    expect(sync.validatePinSupabase).toHaveBeenCalledWith('372449', 'bench_home')
    expect(sync.validatePin).toHaveBeenCalledWith('372449', 'homeTeam', {})
    expect(r.match.id).toBe(SEED)
  })

  // 2026-11 audit: the relay compared the PIN with every match it holds
  it('asks the relay for the picked match, refuses its answer for another, and says ambiguous for a shared PIN', async () => {
    sync.validatePinSupabase.mockResolvedValue({ success: false, error: 'Invalid PIN code', status: 404 })
    sync.validatePin.mockResolvedValue({ success: true, match: { id: 'match_1791215210099_other1', homeTeamConnectionEnabled: true } })
    const r = await validateBenchPin('372449', 'home', { matchExternalId: SEED })
    expect(sync.validatePin).toHaveBeenCalledWith('372449', 'homeTeam', { matchId: SEED })
    expect(r.success).toBe(false)
    expect(r.noAnswer).toBeUndefined()
    sync.validatePin.mockRejectedValue(Object.assign(new Error('More than one match has this PIN.'), { status: 409 }))
    expect(await validateBenchPin('372449', 'home', { gameNumber: 12 })).toMatchObject({ success: false, ambiguous: true })
    expect(sync.validatePin).toHaveBeenLastCalledWith('372449', 'homeTeam', { gameNumber: '12' })
  })

  // review of the 2026-11 fix: a game picked by its number only (a numeric
  // LAN id) took the cloud's or the relay's answer for any game
  it('with only a game number picked, an answer for another game number is refused', async () => {
    const other = { id: 'match_1791215210099_other1', gameNumber: 13, homeTeamConnectionEnabled: true }
    sync.validatePinSupabase.mockResolvedValue({ success: true, match: other })
    sync.validatePin.mockResolvedValue({ success: true, match: other })
    const r = await validateBenchPin('372449', 'home', { gameNumber: 12 })
    expect(r.success).toBe(false)
    expect(r.noAnswer).toBeUndefined()
    sync.validatePin.mockResolvedValue({ success: true, match: { id: SEED, gameNumber: 12, homeTeamConnectionEnabled: true } })
    expect((await validateBenchPin('372449', 'home', { gameNumber: 12 })).match.id).toBe(SEED)
  })

  // audit 2026-11, SEC-06: the cloud check gets the game number too, so it
  // can name the one cloud match listed under it (serverDataSync listedMatchKey)
  it('with only a game number picked, the cloud check is told the game number', async () => {
    sync.validatePinSupabase.mockResolvedValue({ success: true, match: { id: SEED, gameNumber: 12, homeTeamConnectionEnabled: true } })
    expect((await validateBenchPin('372449', 'home', { gameNumber: 12 })).match.id).toBe(SEED)
    expect(sync.validatePinSupabase).toHaveBeenCalledWith('372449', 'bench_home', { gameNumber: '12' })
  })

  it('fills in the enabled flag an older cloud backend does not echo', async () => {
    sync.validatePinSupabase.mockResolvedValue({ success: true, match: { id: SEED } })
    const r = await validateBenchPin('372449', 'away')
    expect(r.match.awayTeamConnectionEnabled).toBe(true)
    expect(sync.validatePin).not.toHaveBeenCalled()
  })

  it('a restored session checks its PIN against its own match', async () => {
    sync.validatePinSupabase.mockResolvedValue({ success: true, match: { id: SEED, homeTeamConnectionEnabled: true } })
    await validateBenchPin('372449', 'home', { matchExternalId: SEED })
    expect(sync.validatePinSupabase).toHaveBeenCalledWith('372449', 'bench_home', { matchExternalId: SEED })
  })

  it('says rateLimited when a server refused to compare (429), not just a failed check', async () => {
    sync.validatePinSupabase.mockResolvedValue({ success: false, rateLimited: true, error: 'Too many failed attempts.' })
    sync.validatePin.mockRejectedValue(Object.assign(new Error('No match found with this PIN.'), { status: 404 }))
    expect(await validateBenchPin('372449', 'home')).toMatchObject({ success: false, rateLimited: true })
    sync.validatePinSupabase.mockResolvedValue({ success: false, error: 'Invalid PIN code' })
    sync.validatePin.mockRejectedValue(Object.assign(new Error('Too many failed attempts.'), { status: 429 }))
    expect(await validateBenchPin('372449', 'home')).toMatchObject({ success: false, rateLimited: true })
    // a wrong PIN is no rate limit
    sync.validatePin.mockRejectedValue(Object.assign(new Error('No match found with this PIN.'), { status: 404 }))
    expect((await validateBenchPin('372449', 'home')).rateLimited).toBeUndefined()
  })

  // review of #37: a bench reloading while the server was down deleted its
  // session, every failed check looked like a wrong PIN
  it('says noAnswer when no server compared the PIN, never for a wrong one', async () => {
    const offline = () => Object.assign(new TypeError('Failed to fetch'))
    // backend down: the cloud check and the relay (the same backend) unreachable
    sync.validatePinSupabase.mockResolvedValue({ success: false, error: 'Failed to fetch', unreachable: true })
    sync.validatePin.mockRejectedValue(offline())
    expect(await validateBenchPin('372449', 'home', { matchExternalId: SEED })).toMatchObject({ success: false, noAnswer: true })
    // the cloud check timed out
    sync.validatePinSupabase.mockResolvedValue({ success: false, error: 'Server PIN check timed out', unreachable: true })
    expect(await validateBenchPin('372449', 'home', { matchExternalId: SEED })).toMatchObject({ success: false, noAnswer: true })
    // its database down (5xx): the relay not knowing the match says nothing
    sync.validatePinSupabase.mockResolvedValue({ success: false, error: 'Service unavailable', status: 503 })
    sync.validatePin.mockRejectedValue(Object.assign(new Error('No match found with this PIN.'), { status: 404 }))
    expect(await validateBenchPin('372449', 'home', { matchExternalId: SEED })).toMatchObject({ success: false, noAnswer: true })

    // a wrong PIN: the backend's 404, or the relay's 404 at a venue without internet
    sync.validatePinSupabase.mockResolvedValue({ success: false, error: 'Invalid PIN code', status: 404 })
    sync.validatePin.mockRejectedValue(offline())
    expect((await validateBenchPin('372449', 'home', { matchExternalId: SEED })).noAnswer).toBeUndefined()
    sync.validatePinSupabase.mockResolvedValue({ success: false, error: 'Failed to fetch', unreachable: true })
    sync.validatePin.mockRejectedValue(Object.assign(new Error('No match found with this PIN.'), { status: 404 }))
    expect((await validateBenchPin('372449', 'home', { matchExternalId: SEED })).noAnswer).toBeUndefined()
  })

  // 2026-10-27 re-verification: after an outage, a relay that has just
  // restarted refuses a match its scorer has not published again yet
  it('after an outage, a refusal is believed only once the grace for the scorer to come back is over', () => {
    const t0 = 1_000_000
    // no outage seen: a refusal is a wrong PIN at once, as before
    expect(keepRefusedBenchSession({ sawNoAnswer: false, firstRefusalAt: t0, now: t0 })).toBe(false)
    expect(keepRefusedBenchSession({ sawNoAnswer: true, firstRefusalAt: t0, now: t0 })).toBe(true)
    expect(keepRefusedBenchSession({ sawNoAnswer: true, firstRefusalAt: t0, now: t0 + BENCH_RESTORE_GRACE_MS - 1 })).toBe(true)
    expect(keepRefusedBenchSession({ sawNoAnswer: true, firstRefusalAt: t0, now: t0 + BENCH_RESTORE_GRACE_MS })).toBe(false)
    expect(BENCH_RESTORE_GRACE_MS).toBeGreaterThanOrEqual(90_000) // the scorer's longest reconnect step is 60 s
  })

  it('WebSocket mode never waits for the cloud', async () => {
    sync.validatePin.mockResolvedValue({ success: false })
    await validateBenchPin('372449', 'home', { connectionMode: 'websocket' })
    expect(sync.validatePinSupabase).not.toHaveBeenCalled()
  })
})

describe('referee session restore', () => {
  it('keeps seed-key ids as strings and accepts the cloud check', async () => {
    const cloud = vi.fn().mockResolvedValue({ success: true, match: { id: SEED } })
    const lan = vi.fn()
    expect(await revalidateRefereeSession(SEED, '314159', { checkCloud: cloud, checkLan: lan })).toEqual({ id: SEED })
    expect(lan).not.toHaveBeenCalled()
  })

  it('asks the relay for the stored match only', async () => {
    const cloud = vi.fn().mockResolvedValue({ success: false, error: 'Invalid PIN code' })
    const lan = vi.fn().mockResolvedValue({ success: true, match: { id: SEED } })
    expect(await revalidateRefereeSession(SEED, '314159', { checkCloud: cloud, checkLan: lan })).toEqual({ id: SEED })
    expect(lan).toHaveBeenCalledWith('314159', 'referee', { matchId: SEED })
  })

  it('asks the backend about the stored match only', async () => {
    const cloud = vi.fn().mockResolvedValue({ success: true, match: { id: SEED } })
    await revalidateRefereeSession(SEED, '314159', { checkCloud: cloud, checkLan: vi.fn() })
    expect(cloud).toHaveBeenCalledWith('314159', 'referee', { matchExternalId: SEED })
  })

  it('a re-check refused for too many wrong PINs (429) keeps the stored PIN: it throws instead of answering null', async () => {
    const limited = vi.fn().mockResolvedValue({ success: false, rateLimited: true, error: 'Too many failed attempts.' })
    const lanLimited = vi.fn().mockRejectedValue(Object.assign(new Error('Too many failed attempts.'), { status: 429 }))
    await expect(revalidateRefereeSession(SEED, '314159', { checkCloud: limited, checkLan: lanLimited })).rejects.toMatchObject({ rateLimited: true })
    const lanWrong = vi.fn().mockRejectedValue(Object.assign(new Error('No match found with this PIN.'), { status: 404 }))
    await expect(revalidateRefereeSession(SEED, '314159', { checkCloud: limited, checkLan: lanWrong })).rejects.toMatchObject({ rateLimited: true })
  })

  it('no server reachable keeps the stored PIN too; a wrong PIN drops it (null)', async () => {
    const offline = vi.fn().mockResolvedValue({ success: false, error: 'Failed to fetch' })
    const lanOffline = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(revalidateRefereeSession(SEED, '314159', { checkCloud: offline, checkLan: lanOffline })).rejects.toThrow()
    const wrong = vi.fn().mockResolvedValue({ success: false, error: 'Invalid PIN code' })
    const lanWrong = vi.fn().mockRejectedValue(Object.assign(new Error('No match found with this PIN.'), { status: 404 }))
    expect(await revalidateRefereeSession(SEED, '314159', { checkCloud: wrong, checkLan: lanWrong })).toBeNull()
  })

  it('falls back to the LAN relay and refuses another match', async () => {
    const cloud = vi.fn().mockRejectedValue(new Error('offline'))
    const lan = vi.fn().mockResolvedValue({ success: true, match: { id: 7 } })
    expect(await revalidateRefereeSession('7', '314159', { checkCloud: cloud, checkLan: lan })).toEqual({ id: 7 })
    expect(await revalidateRefereeSession(SEED, '314159', { checkCloud: cloud, checkLan: lan })).toBeNull()
  })
})

describe('bench game label', () => {
  const t = (key) => (key === 'benchDashboard.game' ? 'Game' : key)
  it('shows the game number only when it is known', () => {
    expect(benchGameLabel(t, 12)).toBe('Game 12')
    expect(benchGameLabel(t, '999')).toBe('Game 999')
    expect(benchGameLabel(t, 0)).toBe('Game 0')
    expect(benchGameLabel(t, null)).toBeUndefined()
    expect(benchGameLabel(t, undefined)).toBeUndefined()
    expect(benchGameLabel(t, '')).toBeUndefined()
  })
})
