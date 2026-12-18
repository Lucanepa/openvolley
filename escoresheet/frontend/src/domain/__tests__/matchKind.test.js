import { describe, it, expect } from 'vitest'
import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { isLocalOnly, isGuestMatch, usesKeyStore, deletesOnServer } from '../matchKind'
import { upgradeGlobalMatches } from '../../utils/globalCloud'

describe('isLocalOnly (never in the cloud database)', () => {
  it('a test, easy or Global match stays local; an official match does not', () => {
    expect(isLocalOnly({ test: true })).toBe(true)
    expect(isLocalOnly({ test: true, easy: true })).toBe(true)
    expect(isLocalOnly({ test: false, global: true })).toBe(true)
    expect(isLocalOnly({ global: true })).toBe(true)
    expect(isLocalOnly({ test: false, seed_key: 'game-1' })).toBe(false)
    expect(isLocalOnly({})).toBe(false)
    expect(isLocalOnly(null)).toBe(false)
    expect(isLocalOnly(undefined)).toBe(false)
  })

  it('a guest match (the Swiss "New match" signed out) stays local too', () => {
    expect(isLocalOnly({ test: false, guest: true })).toBe(true)
  })
})

describe('guest match and the keyed store', () => {
  it('isGuestMatch: guest and not Global', () => {
    expect(isGuestMatch({ test: false, guest: true })).toBe(true)
    expect(isGuestMatch({ test: false, global: true })).toBe(false)
    expect(isGuestMatch({ guest: true, global: true })).toBe(false)
    expect(isGuestMatch({ test: true })).toBe(false)
    expect(isGuestMatch(null)).toBe(false)
  })

  it('usesKeyStore: a Global or guest match, nothing else', () => {
    expect(usesKeyStore({ global: true })).toBe(true)
    expect(usesKeyStore({ guest: true })).toBe(true)
    expect(usesKeyStore({ test: true })).toBe(false)
    expect(usesKeyStore({ test: false, seed_key: 'game-1' })).toBe(false)
    expect(usesKeyStore(undefined)).toBe(false)
  })
})

describe('upgradeGlobalMatches', () => {
  it('drops the test flag of a Global match made before 2026-11-17, and only of those', async () => {
    const database = new Dexie(`matchKind-${Math.random()}`)
    database.version(1).stores({ matches: '++id' })
    await database.matches.bulkAdd([
      { global: true, test: true },
      { test: true },
      { global: true, test: false },
      { test: false }
    ])
    expect(await upgradeGlobalMatches(database)).toBe(1)
    const rows = await database.matches.toArray()
    expect(rows.map(r => r.test)).toEqual([false, true, false, false])
    expect(rows.every(r => r.global !== true || isLocalOnly(r))).toBe(true)
    database.close()
  })
})

describe('deletesOnServer', () => {
  const official = { seed_key: 'k1', status: 'live' }
  it('a guest, Global or test match never queues a server delete (final human test 18.12.2026)', () => {
    for (const kind of [{ guest: true }, { global: true }, { test: true }]) {
      expect(deletesOnServer({ ...official, ...kind })).toBe(false)
    }
  })
  it('an official match not finished does; a finished one, one without key or kept elsewhere does not', () => {
    expect(deletesOnServer(official)).toBe(true)
    expect(deletesOnServer({ ...official, status: 'final' })).toBe(false)
    expect(deletesOnServer({ status: 'live' })).toBe(false)
    expect(deletesOnServer(official, { keptElsewhere: true })).toBe(false)
    expect(deletesOnServer(null)).toBe(false)
  })
})
