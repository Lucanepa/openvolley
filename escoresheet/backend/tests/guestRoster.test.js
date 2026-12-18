/**
 * lib/guestRoster.js: the pending roster of a guest match (no database row).
 * Wrong PIN, expiry, the scorer's key, the shared roster rules and the caps
 * (total, per address, per network). Made-up names and PINs.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createGuestRosterStore } from '../lib/guestRoster.js'

const SEED = 'test-match-default-a1b2c3d4e5f6'
const KEY = 'AAAAAAAAAAAAAAAAAAAAAA-key_1'
const OTHER_KEY = 'BBBBBBBBBBBBBBBBBBBBBB-key_2'
const PINS = { upload_home: '123456', upload_away: '654321' }
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const player = (number, extra = {}) => ({ number, firstName: 'Anna', lastName: `Muster${number}`, dob: '14/03/2008', libero: '', isCaptain: false, ...extra })
const roster = () => ({
  players: [player(1, { isCaptain: true }), player(2, { libero: 'libero1' }), player(3, { libero: 'libero2' }), player(4, { isLfp: true })],
  bench: [{ role: 'Coach', firstName: 'Hans', lastName: 'Beispiel', dob: '' }],
  coachSignature: PNG,
  captainSignature: null,
  timestamp: '2026-12-17T18:30:00.000Z'
})

function clock(start = Date.parse('2026-12-17T18:00:00Z')) {
  let t = start
  return { now: () => t, advance: (ms) => { t += ms } }
}

describe('guest roster: registration', () => {
  it('only the registered scorer key reads, clears or drops; a later (proven) registration takes the room over', () => {
    const s = createGuestRosterStore()
    assert.deepEqual(s.register(SEED, KEY, PINS), { ok: true })
    assert.equal(s.take(SEED, OTHER_KEY, 'home').reason, 'forbidden')
    // server.js lets only a caller that proved the relay room's game PIN register
    // (chaos test 2026-12-18 F8: the first caller of a key owned it for good)
    assert.deepEqual(s.register(SEED, OTHER_KEY, PINS), { ok: true })
    assert.equal(s.take(SEED, KEY, 'home').reason, 'forbidden')
    assert.equal(s.take(SEED, OTHER_KEY, 'home').ok, true)
    s.register(SEED, KEY, PINS)
    assert.equal(s.take(SEED, OTHER_KEY, 'home').reason, 'forbidden')
    assert.equal(s.clear(SEED, OTHER_KEY, 'home').reason, 'forbidden')
    assert.equal(s.drop(SEED, OTHER_KEY).reason, 'forbidden')
  })

  it('refuses malformed keys and PINs', () => {
    const s = createGuestRosterStore()
    assert.equal(s.register('x', KEY, PINS).reason, 'invalid')
    assert.equal(s.register(SEED, 'short', PINS).reason, 'invalid')
    assert.equal(s.register(SEED, KEY, { upload_home: '12345', upload_away: '654321' }).reason, 'invalid')
    assert.equal(s.register(SEED, KEY, null).reason, 'invalid')
  })

  it('caps the number of rooms', () => {
    const s = createGuestRosterStore({ maxRooms: 1 })
    assert.equal(s.register(SEED, KEY, PINS).ok, true)
    assert.equal(s.register('test-match-default-ffffffffffff', OTHER_KEY, PINS).reason, 'full')
  })

  // chaos test 2026-12-18 F4: ten /64s filled the whole store for 6 hours
  it('caps the rooms one address and one network register', () => {
    const s = createGuestRosterStore({ perAddress: 2, perNet: 3 })
    const seed = (i) => `test-match-default-cap${i}xx`
    assert.equal(s.register(seed(1), KEY, PINS, { address: 'a1', net: 'n' }).ok, true)
    assert.equal(s.register(seed(2), KEY, PINS, { address: 'a1', net: 'n' }).ok, true)
    assert.equal(s.register(seed(3), KEY, PINS, { address: 'a1', net: 'n' }).reason, 'busy', 'the address share')
    assert.equal(s.register(seed(1), KEY, PINS, { address: 'a1', net: 'n' }).ok, true, 'refreshing its own room is no new room')
    assert.equal(s.register(seed(4), KEY, PINS, { address: 'a2', net: 'n' }).ok, true)
    assert.equal(s.register(seed(5), KEY, PINS, { address: 'a3', net: 'n' }).reason, 'busy', 'the network share')
    assert.equal(s.register(seed(6), KEY, PINS, { address: 'b1', net: 'm' }).ok, true, 'another network goes on')
  })
})

describe('guest roster: coach upload', () => {
  it('a wrong PIN is refused and counted; the right one stores the roster', () => {
    const s = createGuestRosterStore()
    s.register(SEED, KEY, PINS)
    assert.equal(s.submit(SEED, 'home', '000000', roster()).reason, 'wrong-pin')
    assert.deepEqual(s.submit(SEED, 'home', '123456', roster()), { ok: true })
    const got = s.take(SEED, KEY, 'home')
    assert.equal(got.ok, true)
    assert.equal(got.pending.roster.players.length, 4)
    assert.equal(got.pending.roster.coachSignature, null, 'an upload never fills the coach signature')
  })

  it('the PIN of one team does not open the other team', () => {
    const s = createGuestRosterStore()
    s.register(SEED, KEY, PINS)
    assert.equal(s.submit(SEED, 'away', '123456', roster()).reason, 'wrong-pin')
    assert.equal(s.submit(SEED, 'home', '654321', roster()).reason, 'wrong-pin')
  })

  it('wrong PINs are not counted by the store: the right PIN still opens (server.js counts the guessing ranges)', () => {
    const s = createGuestRosterStore()
    s.register(SEED, KEY, PINS)
    for (let i = 0; i < 25; i++) assert.equal(s.submit(SEED, 'home', '000000', roster()).reason, 'wrong-pin')
    assert.equal(s.submit(SEED, 'home', '123456', roster()).ok, true)
  })

  it('refuses a roster that fails the shared rules and keeps nothing', () => {
    const s = createGuestRosterStore()
    s.register(SEED, KEY, PINS)
    const bad = { ...roster(), players: [player(1, { firstName: 'A'.repeat(500) })] }
    const r = s.submit(SEED, 'home', '123456', bad)
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'invalid')
    assert.equal(s.take(SEED, KEY, 'home').pending, null)
  })

  it('an unknown room answers no-room', () => {
    const s = createGuestRosterStore()
    assert.equal(s.submit(SEED, 'home', '123456', roster()).reason, 'no-room')
    assert.equal(s.take(SEED, KEY, 'home').reason, 'no-room')
  })
})

describe('guest roster: scorer side, expiry, drop', () => {
  it('clear removes the pending roster of one team only', () => {
    const s = createGuestRosterStore()
    s.register(SEED, KEY, PINS)
    s.submit(SEED, 'home', '123456', roster())
    s.submit(SEED, 'away', '654321', roster())
    assert.equal(s.clear(SEED, KEY, 'home').ok, true)
    assert.equal(s.take(SEED, KEY, 'home').pending, null)
    assert.notEqual(s.take(SEED, KEY, 'away').pending, null)
  })

  it('a roster expires after its TTL and the room with it', () => {
    const c = clock()
    const s = createGuestRosterStore({ now: c.now, ttlMs: 1000 })
    s.register(SEED, KEY, PINS)
    s.submit(SEED, 'home', '123456', roster())
    c.advance(1001)
    assert.equal(s.take(SEED, KEY, 'home').reason, 'no-room')
    assert.equal(s.size, 0)
  })

  it('a room nobody uploaded to expires early; an upload keeps it the whole TTL', () => {
    const c = clock()
    const s = createGuestRosterStore({ now: c.now, ttlMs: 5000, emptyTtlMs: 1000 })
    s.register(SEED, KEY, PINS)
    s.register('test-match-default-emptyroom', KEY, PINS)
    c.advance(500)
    s.submit(SEED, 'home', '123456', roster())
    c.advance(1000)
    assert.equal(s.take('test-match-default-emptyroom', KEY, 'home').reason, 'no-room')
    assert.equal(s.take(SEED, KEY, 'home').ok, true)
    c.advance(4000)
    assert.equal(s.take(SEED, KEY, 'home').reason, 'no-room')
  })

  it('re-registering refreshes the expiry', () => {
    const c = clock()
    const s = createGuestRosterStore({ now: c.now, ttlMs: 1000, emptyTtlMs: 1000 })
    s.register(SEED, KEY, PINS)
    c.advance(800)
    s.register(SEED, KEY, PINS)
    c.advance(800)
    assert.equal(s.take(SEED, KEY, 'home').ok, true)
  })

  it('drop deletes the room and its rosters', () => {
    const s = createGuestRosterStore()
    s.register(SEED, KEY, PINS)
    s.submit(SEED, 'home', '123456', roster())
    assert.equal(s.drop(SEED, KEY).ok, true)
    assert.equal(s.size, 0)
    assert.equal(s.submit(SEED, 'home', '123456', roster()).reason, 'no-room')
  })
})
