/**
 * lib/guestRoster.js: the pending roster of a guest match (no database row).
 * Wrong PIN, expiry, the scorer's key, the shared roster rules and the caps
 * (total, per address, per network). Made-up names and PINs.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createGuestRosterStore, GUEST_ROOMS_PER_ADDRESS, GUEST_ROOMS_PER_NET, GUEST_ROOMS_MAX, EMPTY_ROOM_TTL_MS } from '../lib/guestRoster.js'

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

describe('guest roster: caps and Retry-After (R3 18.12.2026)', () => {
  it('a hall may register 48 rooms per address and 96 per network, 500 in all', () => {
    assert.equal(GUEST_ROOMS_PER_ADDRESS, 48)
    assert.equal(GUEST_ROOMS_PER_NET, 96)
    assert.equal(GUEST_ROOMS_MAX, 500)
    const s = createGuestRosterStore()
    for (let i = 0; i < 48; i++) assert.equal(s.register(`test-match-default-hall${i}xx`, KEY, PINS, { address: 'hall', net: 'n' }).ok, true)
    const busy = s.register('test-match-default-hall48xx', KEY, PINS, { address: 'hall', net: 'n' })
    assert.equal(busy.reason, 'busy')
  })

  it('Retry-After is the time until the share\'s oldest room expires, 60 s to 3600 s', () => {
    const c = clock()
    const s = createGuestRosterStore({ now: c.now, perAddress: 2, perNet: 50 })
    const seed = (i) => `test-match-default-ra${i}xxxx`
    s.register(seed(1), KEY, PINS, { address: 'a', net: 'n' })
    c.advance(10 * 60 * 1000)
    s.register(seed(2), KEY, PINS, { address: 'a', net: 'n' })
    assert.equal(s.register(seed(3), KEY, PINS, { address: 'a', net: 'n' }).retryAfterSec, 3600, 'a room with hours left: at most an hour')
    c.advance(EMPTY_ROOM_TTL_MS - 10 * 60 * 1000 - 300 * 1000) // the first room has 300 s left
    assert.equal(s.register(seed(3), KEY, PINS, { address: 'a', net: 'n' }).retryAfterSec, 300)
    c.advance(280 * 1000) // 20 s left
    assert.equal(s.register(seed(3), KEY, PINS, { address: 'a', net: 'n' }).retryAfterSec, 60, 'at least a minute')
  })
})

describe('guest roster: the PIN proved shows the team names', () => {
  it('names only with the right PIN of the room; trimmed to 60 characters; by seed key or number', () => {
    const s = createGuestRosterStore()
    s.register(SEED, KEY, PINS, { number: '4711', teams: { home: '  VBC Musterdorf ', away: 'B'.repeat(100) } })
    assert.equal(s.prove(SEED, 'home', '000000').reason, 'wrong-pin')
    assert.equal(s.prove(SEED, 'home', '654321').reason, 'wrong-pin', 'the other team\'s PIN')
    assert.equal(s.prove('test-match-default-none00000', 'home', '123456').reason, 'no-room')
    const ok = s.prove(SEED, 'home', '123456')
    assert.deepEqual(ok, { ok: true, seedKey: SEED, teams: { home: 'VBC Musterdorf', away: 'B'.repeat(60) } })
    assert.equal(s.proveByNumber('4711', 'away', '654321').ok, true)
    assert.equal(s.proveByNumber('4711', 'away', '123456').reason, 'wrong-pin')
    assert.equal(s.proveByNumber('9999', 'away', '654321').reason, 'wrong-pin', 'an unknown number answers as a wrong PIN')
    s.register('test-match-default-b2b2b2b2b2', KEY, PINS)
    assert.deepEqual(s.prove('test-match-default-b2b2b2b2b2', 'home', '123456').teams, { home: null, away: null })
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
