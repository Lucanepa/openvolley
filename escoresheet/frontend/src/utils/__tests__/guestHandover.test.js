import { describe, it, expect, beforeEach, vi } from 'vitest'

// The matches table: a stand-in with the Dexie calls utils/guestHandover makes
const h = vi.hoisted(() => ({ table: null, events: [] }))
vi.mock('../../db/db', () => ({ db: {
  get matches() { return h.table },
  events: { where: () => ({ equals: (id) => ({ toArray: async () => h.events.filter((e) => e.matchId === id) }) }) }
} }))

import { handoverProof, handoverOf, lockForClaim, takeBackGuestScoring, GUEST_MOVED } from '../guestHandover'

function fakeTable(rows = []) {
  const map = new Map(rows.map(r => [r.id, { ...r }]))
  return {
    map,
    toArray: async () => [...map.values()],
    get: async (id) => map.get(id),
    update: async (id, changes) => {
      if (!map.has(id)) return 0
      map.set(id, { ...map.get(id), ...changes })
      return 1
    }
  }
}

const KEY = 'test'.repeat(6) // a 22+ character backup key (fake)
const ROOM = 'ROOMSEEDKEY123'
const DEV_A = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a'
const DEV_B = '2b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b'
const guest = (over = {}) => ({ id: 1, guest: true, globalKey: KEY, seed_key: ROOM, status: 'live', ...over })

describe('guest handover proof', () => {
  it('is a 64 character hex HMAC that depends on the key, the room and the device', async () => {
    const p = await handoverProof(KEY, ROOM, DEV_A)
    expect(p).toMatch(/^[0-9a-f]{64}$/)
    expect(await handoverProof(KEY, ROOM, DEV_A)).toBe(p)
    expect(await handoverProof('another-key-of-22-chars-x', ROOM, DEV_A)).not.toBe(p)
    expect(await handoverProof(KEY, 'OTHERROOM1234', DEV_A)).not.toBe(p)
    expect(await handoverProof(KEY, ROOM, DEV_B)).not.toBe(p)
  })

  it('is attached to a sync only for a key-store match with a device', async () => {
    expect(await handoverOf(guest(), ROOM, { id: DEV_A })).toEqual({ proof: await handoverProof(KEY, ROOM, DEV_A) })
    expect(await handoverOf(guest({ guest: false, global: false, test: true }), ROOM, { id: DEV_A })).toBeNull()
    expect(await handoverOf(guest(), ROOM, null)).toBeNull()
  })
})

describe('lockForClaim', () => {
  beforeEach(() => {
    h.table = fakeTable([guest({ id: 1 }), guest({ id: 2, seed_key: 'OTHERROOM1234' }), guest({ id: 3, status: 'final' })])
  })

  it('locks the copy of the room when the proof is the key holder\'s', async () => {
    const proof = await handoverProof(KEY, ROOM, DEV_B)
    const locked = await lockForClaim({ type: 'scorer-claim', matchId: ROOM, deviceId: DEV_B, proof, at: 1734451200000 }, DEV_A)
    expect(locked).toEqual([1])
    const row = h.table.map.get(1)
    expect(row.cloudBlock.code).toBe(GUEST_MOVED)
    expect(row.cloudBlock.guest).toBe(true)
    expect(row.cloudBlock.scorer.at).toBe(new Date(1734451200000).toISOString())
  })

  it('keeps how many actions the other device never got, in the dialog\'s shape (R1 18.12: a bare number showed nothing)', async () => {
    h.events = [1, 2, 3, 4, 5].map((seq) => ({ matchId: 1, seq, type: 'point', setIndex: 1, stateSnapshot: { pointsA: seq, pointsB: 1 } }))
    const proof = await handoverProof(KEY, ROOM, DEV_B)
    await lockForClaim({ type: 'scorer-claim', matchId: ROOM, deviceId: DEV_B, proof, at: 1734451200000, unsent: 2 }, DEV_A)
    expect(h.table.map.get(1).cloudBlock.unsent).toEqual({ count: 2, last: [
      { type: 'point', set: 1, scoreA: 5, scoreB: 1 },
      { type: 'point', set: 1, scoreA: 4, scoreB: 1 }
    ] })
    h.events = []
  })

  it('ignores a wrong proof', async () => {
    const locked = await lockForClaim({ matchId: ROOM, deviceId: DEV_B, proof: 'f'.repeat(64) }, DEV_A)
    expect(locked).toEqual([])
    expect(h.table.map.get(1).cloudBlock).toBeUndefined()
  })

  it('a claim that names this device locks nothing: it answers its handover, which is done', async () => {
    h.table.map.set(1, { ...h.table.map.get(1), handoverPending: true })
    const proof = await handoverProof(KEY, ROOM, DEV_A)
    expect(await lockForClaim({ matchId: ROOM, deviceId: DEV_A, proof }, DEV_A)).toEqual([])
    expect(h.table.map.get(1).cloudBlock).toBeUndefined()
    expect(h.table.map.get(1).handoverPending).toBe(false)
  })

  it('a copy locked by another device\'s claim stops claiming too', async () => {
    h.table.map.set(1, { ...h.table.map.get(1), handoverPending: true })
    const proof = await handoverProof(KEY, ROOM, DEV_B)
    expect(await lockForClaim({ matchId: ROOM, deviceId: DEV_B, proof }, DEV_A)).toEqual([1])
    expect(h.table.map.get(1).handoverPending).toBe(false)
  })

  it('does not lock a copy of another room, a finished match or a match without the key', async () => {
    const proof = await handoverProof(KEY, ROOM, DEV_B)
    const locked = await lockForClaim({ matchId: ROOM, deviceId: DEV_B, proof }, DEV_A)
    expect(locked).toEqual([1])
    expect(h.table.map.get(2).cloudBlock).toBeUndefined()
    expect(h.table.map.get(3).cloudBlock).toBeUndefined()
  })

  it('ignores a malformed message', async () => {
    expect(await lockForClaim(null, DEV_A)).toEqual([])
    expect(await lockForClaim({ matchId: ROOM, proof: 'x' }, DEV_A)).toEqual([])
  })
})

describe('take back', () => {
  it('clears the lock and marks the match for the next sync to hand over', async () => {
    h.table = fakeTable([guest({ id: 1, cloudBlock: { code: GUEST_MOVED, guest: true } })])
    await takeBackGuestScoring(1)
    expect(h.table.map.get(1)).toMatchObject({ cloudBlock: null, handoverPending: true })
  })
})
