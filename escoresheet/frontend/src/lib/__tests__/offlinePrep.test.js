// What "Prepare for offline" found (lib/offlinePrep.js): per account and per
// day, gone once the day is over. Made-up data.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { OFFLINE_PREP_CHANGED_EVENT, OFFLINE_PREP_KEY, clearOfflinePrep, preparedGame, readOfflinePrep, writeOfflinePrep, zurichToday } from '../offlinePrep'

const record = (over = {}) => ({ userId: 'u1', day: '2026-11-28', at: '2026-11-28T13:05:00.000Z', games: ['940001'], items: {}, ready: true, ...over })

describe('the record of "Prepare for offline"', () => {
  beforeEach(() => localStorage.clear())

  it('is read for its account and its day only', () => {
    writeOfflinePrep(record())
    expect(readOfflinePrep('u1', '2026-11-28')).toMatchObject({ games: ['940001'] })
    expect(readOfflinePrep('u2', '2026-11-28')).toBeNull()
    expect(readOfflinePrep(null, '2026-11-28')).toBeNull()
    // another account's record of today stays where it is (sign-out removes it)
    expect(localStorage.getItem(OFFLINE_PREP_KEY)).not.toBeNull()
  })

  it('goes once the day is over (read the next day)', () => {
    writeOfflinePrep(record())
    expect(readOfflinePrep('u1', '2026-11-29')).toBeNull()
    expect(localStorage.getItem(OFFLINE_PREP_KEY)).toBeNull()
  })

  it('an unreadable entry goes', () => {
    localStorage.setItem(OFFLINE_PREP_KEY, '{nope')
    expect(readOfflinePrep('u1', '2026-11-28')).toBeNull()
    expect(localStorage.getItem(OFFLINE_PREP_KEY)).toBeNull()
  })

  it('tells this tab when it changes', () => {
    const seen = vi.fn()
    window.addEventListener(OFFLINE_PREP_CHANGED_EVENT, seen)
    writeOfflinePrep(record())
    clearOfflinePrep()
    window.removeEventListener(OFFLINE_PREP_CHANGED_EVENT, seen)
    expect(seen).toHaveBeenCalledTimes(2)
    expect(localStorage.getItem(OFFLINE_PREP_KEY)).toBeNull()
  })

  it('knows the games whose rosters it asked for', () => {
    expect(preparedGame(record(), 940001)).toBe(true)
    expect(preparedGame(record(), ' 940001 ')).toBe(true)
    expect(preparedGame(record(), '940002')).toBe(false)
    expect(preparedGame(null, '940001')).toBe(false)
    expect(preparedGame(record({ games: [] }), '')).toBe(false)
  })

  it('counts the day in Zürich', () => {
    // 23:30 UTC on 28 November is already 29 November in Zürich
    expect(zurichToday(new Date('2026-11-28T23:30:00Z'))).toBe('2026-11-29')
    expect(zurichToday(new Date('2026-11-28T12:00:00Z'))).toBe('2026-11-28')
  })
})
