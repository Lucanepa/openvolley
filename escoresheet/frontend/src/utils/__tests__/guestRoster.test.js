import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../backendConfig', () => ({ getCloudApiUrl: (path) => `https://api.test${path}` }))

import {
  registerGuestRosterPins, uploadGuestRoster, takeGuestRoster, clearGuestRoster, dropGuestRoster, isGuestRosterCode, ensureGuestRosterPins
} from '../guestRoster'

const SEED = 'test-match-default-abc123def456'
const KEY = 'AAAAAAAAAAAAAAAAAAAAAA-key_1'
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

describe('guest roster client', () => {
  let fetchImpl
  beforeEach(() => {
    fetchImpl = vi.fn()
  })

  it('posts the pins with the scorer key to the registration route', async () => {
    fetchImpl.mockResolvedValue(json(200, { success: true }))
    const r = await registerGuestRosterPins(SEED, KEY, { upload_home: '123456', upload_away: '654321', gamePin: '777888', referee: 'x' }, { fetchImpl })
    expect(r.ok).toBe(true)
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://api.test/api/guest/roster-pins')
    const body = JSON.parse(init.body)
    expect(body).toEqual({ seedKey: SEED, scorerKey: KEY, gamePin: '777888', pins: { upload_home: '123456', upload_away: '654321' } })
  })

  it('a refused registration carries the server\'s reason code', async () => {
    fetchImpl.mockResolvedValue(json(409, { success: false, code: 'no-relay-room', error: 'The match is not on the server right now.' }))
    const r = await registerGuestRosterPins(SEED, KEY, { upload_home: '123456', upload_away: '654321', gamePin: '777888' }, { fetchImpl })
    expect(r.ok).toBe(false)
    expect(r.error.reason).toBe('no-relay-room')
  })

  it('the coach upload trims the PIN and reports a refusal with its message', async () => {
    fetchImpl.mockResolvedValue(json(403, { success: false, error: 'Invalid upload PIN' }))
    const r = await uploadGuestRoster(SEED, 'home', ' 123456 ', { players: [] }, { fetchImpl })
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).pin).toBe('123456')
    expect(r).toEqual({ ok: false, status: 403, error: { code: 'refused', reason: null, message: 'Invalid upload PIN' } })
  })

  it('takeGuestRoster returns the roster in the shape the check expects', async () => {
    const roster = { players: [{ number: 4 }], bench: [] }
    fetchImpl.mockResolvedValue(json(200, { success: true, pending: { roster, at: '2026-12-17T18:00:00Z' } }))
    expect(await takeGuestRoster(SEED, KEY, 'away', { fetchImpl })).toEqual({ roster, error: null })
  })

  it('takeGuestRoster with nothing pending is null, not an error', async () => {
    fetchImpl.mockResolvedValue(json(200, { success: true, pending: null }))
    expect(await takeGuestRoster(SEED, KEY, 'away', { fetchImpl })).toEqual({ roster: null, error: null })
  })

  it('takeGuestRoster keeps a network failure as an error the screen can show', async () => {
    fetchImpl.mockRejectedValue(new Error('Failed to fetch'))
    const r = await takeGuestRoster(SEED, KEY, 'home', { fetchImpl })
    expect(r.roster).toBeNull()
    expect(r.error.code).toBe('network')
  })

  it('clear and drop go to their routes with the scorer key', async () => {
    fetchImpl.mockResolvedValue(json(200, { success: true }))
    await clearGuestRoster(SEED, KEY, 'home', { fetchImpl })
    await dropGuestRoster(SEED, KEY, { fetchImpl })
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.test/api/guest/roster/clear')
    expect(fetchImpl.mock.calls[1][0]).toBe('https://api.test/api/guest/roster/drop')
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({ seedKey: SEED, scorerKey: KEY })
  })

  it('recognises a guest match code only', () => {
    expect(isGuestRosterCode(SEED)).toBe(true)
    expect(isGuestRosterCode('test-match-default')).toBe(false)
    expect(isGuestRosterCode('406970')).toBe(false)
    expect(isGuestRosterCode(null)).toBe(false)
  })

  it('ensureGuestRosterPins keeps trying while the match is not on the relay, also after its screen stopped listening', async () => {
    const register = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 409, error: { code: 'refused', reason: 'no-relay-room' } })
      .mockResolvedValueOnce({ ok: false, status: 409, error: { code: 'refused', reason: 'no-relay-room' } })
      .mockResolvedValueOnce({ ok: true, status: 200 })
    const states = []
    const stop = ensureGuestRosterPins(SEED, KEY, { upload_home: '1', upload_away: '2' }, (st) => states.push(st), { everyMs: 5, register })
    await new Promise((r) => setTimeout(r, 2))
    stop() // the screen closed
    await new Promise((r) => setTimeout(r, 40))
    expect(register).toHaveBeenCalledTimes(3)
    expect(states).toEqual([{ kind: 'not-on-server' }])
  })
})
