// utils/globalLookup: a match without an account found by match number + game PIN (owner 18.12.2026, A5-F1)
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../backendConfig', () => ({ getCloudApiUrl: (path) => `https://api.test${path}` }))

import { wrapKey, unwrapKey, registerLookup, findByNumber, numberInUse, deleteFromCloud, lookupNumber, waitLabel } from '../globalLookup'
import { uploadGuestRosterByNumber, guestNumberOf } from '../guestRoster'

const KEY = 'AbCdEfGhIjKlMnOpQrStUv'
const json = (status, body, headers = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body, headers: { get: (h) => headers[h] ?? null } })

describe('global lookup client', () => {
  let fetchImpl
  beforeEach(() => { fetchImpl = vi.fn() })

  it('wraps the backup key with the game PIN: only that PIN unwraps it', async () => {
    const w = await wrapKey(KEY, '482913')
    expect(Object.keys(w).sort()).toEqual(['ct', 'iv', 'kdf', 'v'])
    expect(JSON.stringify(w)).not.toContain(KEY)
    expect(await unwrapKey(w, '482913')).toBe(KEY)
    expect(await unwrapKey(w, '482914')).toBeNull()
  }, 30000)

  it('registers number, key, PIN and wrap once, then only when something changed', async () => {
    fetchImpl.mockResolvedValue(json(200, { data: { saved: true }, error: null }))
    const match = { gameN: 990777, gamePin: '482913', globalKey: KEY }
    expect((await registerLookup(match, { fetchImpl })).ok).toBe(true)
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body)
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.test/api/global/lookup-save')
    expect(body).toMatchObject({ number: '990777', key: KEY, pin: '482913' })
    expect(body.wrap.v).toBe(1)
    expect((await registerLookup(match, { fetchImpl })).cached).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect((await registerLookup({ ...match, gamePin: '' }, { fetchImpl })).reason).toBe('incomplete')
  }, 30000)

  it('finds by number + PIN: unwraps each answer here; a lock says the wait', async () => {
    const wrap = await wrapKey(KEY, '246802')
    fetchImpl.mockResolvedValueOnce(json(200, { data: { matches: [{ wrap, at: 'x' }] }, error: null }))
    expect(await findByNumber(' 990555 ', '246802', { fetchImpl })).toEqual({ ok: true, keys: [KEY] })
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ number: '990555', pin: '246802' })
    fetchImpl.mockResolvedValueOnce(json(429, { data: null, error: { code: 'OV_TOO_MANY_ATTEMPTS', retryAfter: 598 } }, { 'Retry-After': '598' }))
    const locked = await findByNumber('990555', '111111', { fetchImpl })
    expect(locked).toMatchObject({ ok: false, status: 429, retryAfter: 598 })
    expect(waitLabel(598)).toBe('09:58')
    expect(await findByNumber('', '111111', { fetchImpl })).toEqual({ ok: true, keys: [] })
  }, 30000)

  it('duplicate check, delete, and the coach upload by number', async () => {
    fetchImpl.mockResolvedValueOnce(json(200, { data: { exists: true }, error: null }))
    expect(await numberInUse('990777', { fetchImpl })).toBe(true)
    fetchImpl.mockResolvedValueOnce(json(200, { data: { deleted: true }, error: null }))
    expect((await deleteFromCloud({ globalKey: KEY, game_n: 990777 }, { fetchImpl })).ok).toBe(true)
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({ key: KEY, number: '990777' })
    fetchImpl.mockResolvedValueOnce(json(200, { success: true }))
    await uploadGuestRosterByNumber('990777', 'home', ' 123456 ', { players: [] }, { fetchImpl })
    expect(JSON.parse(fetchImpl.mock.calls[2][1].body)).toEqual({ gameNumber: '990777', team: 'home', pin: '123456', roster: { players: [] } })
    expect(guestNumberOf('test match')).toBeNull()
    expect(lookupNumber('990 777')).toBeNull()
  })
})
