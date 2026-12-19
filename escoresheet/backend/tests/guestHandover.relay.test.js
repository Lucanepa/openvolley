/**
 * Guest and Global matches: the handover between devices without an account
 * (server.js guestClaims, 17.12). The owner's device that restores the match
 * by its backup code syncs with a handover proof; the relay keeps that claim
 * for the room and tells the other scorers. A device the claim does not name
 * is refused (with the claim, so it locks at once or on its next connect), until
 * its own handover takes the match back. A proof of the wrong shape is no
 * handover; a socket that never proved the room's PIN cannot make one.
 * The relay cannot check the proof (it holds no key): the scoring devices do
 * (frontend utils/guestHandover).
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { bootServer, openSocket, sleep } from './helpers/e2eServer.js'

const PINS = Object.freeze({ gamePin: '483920', refereePin: '594031', homeTeamPin: '605142', awayTeamPin: '716253' })
const DEV_A = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a' // the first scorer
const DEV_B = '2b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b' // the device that restores
const DEV_C = '3c3c3c3c-3c3c-4c3c-8c3c-3c3c3c3c3c3c' // a third device
const PROOF_A = 'a'.repeat(64)
const PROOF_B = 'b'.repeat(64)

describe('guest handover: the relay keeps the room\'s scorer claim', () => {
  let srv
  const sockets = []
  before(async () => { srv = await bootServer({}, ['--local']) })
  after(async () => {
    for (const c of sockets) { try { c.ws.terminate() } catch { /* gone */ } }
    await srv?.stop()
  })
  const open = async () => {
    const c = await openSocket(srv.wsUrl)
    sockets.push(c)
    return c
  }
  const settle = async (c) => {
    const n = c.messages.filter((m) => m.type === 'pong').length
    c.send({ type: 'ping' })
    await c.waitFor(() => c.messages.filter((m) => m.type === 'pong').length > n, 5000, 'pong')
  }
  const quiet = async (...cs) => {
    await sleep(100)
    for (const c of cs) await settle(c)
  }
  const claimsOf = (c, room) => c.messages.filter((m) => m.type === 'scorer-claim' && m.matchId === room)
  const dataOf = (c, room) => c.messages.filter((m) => m.type === 'match-data-update' && m.matchId === room)
  // a guest match of the room, synced by `device` (with a proof when it hands over)
  const sync = (c, room, device, handover = null, gameN = 7611) => c.send({
    type: 'sync-match-data',
    matchId: room,
    match: { id: 1, seed_key: room, guest: true, status: 'live', gameNumber: gameN, ...PINS },
    homeTeam: { id: 1, name: 'VBC Musterdorf' },
    awayTeam: { id: 2, name: 'Volley Beispiel' },
    homePlayers: [],
    awayPlayers: [],
    sets: [{ id: 1, index: 1, homePoints: 0, awayPoints: 0, finished: false }],
    events: [],
    device: { id: device, platform: 'android' },
    ...(handover ? { handover: { proof: handover } } : {}),
    _timestamp: Date.now()
  })
  const roomOf = (name) => `guest-${name}-${Date.now().toString(36)}`

  it('a handover claim reaches the other scorer, who is not refused its own copy', async () => {
    const room = roomOf('basic')
    const a = await open()
    const b = await open()
    sync(a, room, DEV_A)
    await quiet(a, b)
    sync(b, room, DEV_B, PROOF_B)
    await quiet(a, b)
    const seen = claimsOf(a, room)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].deviceId, DEV_B)
    assert.equal(seen[0].proof, PROOF_B)
    // the sender gets its own claim back: its handover is taken (it stops claiming)
    assert.deepEqual(claimsOf(b, room).map((m) => [m.deviceId, m.proof]), [[DEV_B, PROOF_B]])
  })

  it('the device the claim does not name is refused, with the claim, and its copy stays out of the room', async () => {
    const room = roomOf('refuse')
    const a = await open()
    const b = await open()
    sync(a, room, DEV_A)
    await quiet(a, b)
    sync(b, room, DEV_B, PROOF_B)
    await quiet(a, b)
    const before = dataOf(b, room).length
    sync(a, room, DEV_A, null, 7612) // the old device writes on, offline-first
    await quiet(a, b)
    const refused = claimsOf(a, room).at(-1)
    assert.equal(refused.deviceId, DEV_B)
    assert.equal(refused.proof, PROOF_B)
    assert.equal(dataOf(b, room).length, before, 'the refused copy never reaches the room')
  })

  it('a device that was offline sees the lock on its next connect', async () => {
    const room = roomOf('offline')
    const a = await open()
    const b = await open()
    sync(a, room, DEV_A)
    await quiet(a, b)
    a.ws.terminate()
    sync(b, room, DEV_B, PROOF_B)
    await quiet(b)
    const again = await open()
    sync(again, room, DEV_A, null, 7613) // the same installation, back online
    await quiet(again)
    const claim = claimsOf(again, room).at(-1)
    assert.ok(claim, 'the reconnected scorer gets the claim')
    assert.equal(claim.deviceId, DEV_B)
  })

  it('the old device takes the match back with its own handover, and the other one is refused', async () => {
    const room = roomOf('takeback')
    const a = await open()
    const b = await open()
    sync(a, room, DEV_A)
    await quiet(a, b)
    sync(b, room, DEV_B, PROOF_B)
    await quiet(a, b)
    sync(a, room, DEV_A, PROOF_A)
    await quiet(a, b)
    assert.equal(claimsOf(b, room).at(-1).deviceId, DEV_A)
    const before = dataOf(a, room).length
    sync(b, room, DEV_B, null, 7614)
    await quiet(a, b)
    assert.equal(claimsOf(b, room).at(-1).deviceId, DEV_A, 'B is refused under A\'s claim')
    assert.equal(dataOf(a, room).length, before, 'B\'s copy does not reach A\'s room')
  })

  it('with venue device claims (the app sends one): the handover takes the match back, not "scorer-moved"', async () => {
    const room = roomOf('venueclaim')
    const a = await open()
    const b = await open()
    const withClaim = (c, device, claim, handover) => c.send({
      type: 'sync-match-data', matchId: room,
      match: { id: 1, seed_key: room, guest: true, status: 'live', gameNumber: 7615, ...PINS },
      homeTeam: { id: 1, name: 'VBC Musterdorf' }, awayTeam: { id: 2, name: 'Volley Beispiel' },
      homePlayers: [], awayPlayers: [], sets: [], events: [],
      device: { id: device, platform: 'web', claim },
      ...(handover ? { handover: { proof: handover } } : {})
    })
    withClaim(a, DEV_A, 'claim-a-1')
    await quiet(a, b)
    withClaim(b, DEV_B, 'claim-b-1', PROOF_B)
    await quiet(a, b)
    assert.equal(claimsOf(a, room).at(-1).deviceId, DEV_B)
    withClaim(a, DEV_A, 'claim-a-1', PROOF_A)
    await quiet(a, b)
    assert.equal(a.messages.some((m) => m.code === 'scorer-moved' && m.matchId === room), false)
    assert.equal(claimsOf(b, room).at(-1).deviceId, DEV_A)
  })

  it('a handover of the wrong shape is no handover: the claim stays with its device', async () => {
    const room = roomOf('badproof')
    const a = await open()
    const b = await open()
    const c = await open()
    sync(a, room, DEV_A)
    await quiet(a, b, c)
    sync(b, room, DEV_B, PROOF_B)
    await quiet(a, b, c)
    sync(c, room, DEV_C, 'not-a-proof')
    await quiet(a, b, c)
    const refused = claimsOf(c, room).at(-1)
    assert.equal(refused.deviceId, DEV_B, 'the claim still names B')
    assert.equal(claimsOf(a, room).length, 1, 'no second claim was announced')
  })

  it('a socket that never proved the room cannot make a handover', async () => {
    const room = roomOf('stranger')
    const a = await open()
    const stranger = await open()
    sync(a, room, DEV_A)
    await quiet(a, stranger)
    // no PINs: the relay does not take it for the room's scorer
    stranger.send({
      type: 'sync-match-data',
      matchId: room,
      match: { id: 1, seed_key: room, guest: true, status: 'live', gameNumber: 7615 },
      homeTeam: { id: 1, name: 'Intruder' }, awayTeam: { id: 2, name: 'Nobody' },
      homePlayers: [], awayPlayers: [], sets: [], events: [],
      device: { id: DEV_C, platform: 'web' },
      handover: { proof: PROOF_B },
      _timestamp: Date.now()
    })
    await quiet(a, stranger)
    assert.equal(claimsOf(a, room).length, 0, 'the scorer was not told of any handover')
  })

  // chaos test 2026-12-18 F9: the claim names the scoring device and carries its proof
  it('a socket that never proved the room is refused without the claim (no device id, no proof)', async () => {
    const room = roomOf('noleak')
    const a = await open()
    const b = await open()
    const stranger = await open()
    sync(a, room, DEV_A)
    await quiet(a, b)
    sync(b, room, DEV_B, PROOF_B)
    await quiet(a, b)
    const bare = (pin) => stranger.send({
      type: 'sync-match-data', matchId: room,
      match: { id: 1, seed_key: room, guest: true, status: 'live', ...(pin ? { gamePin: pin } : {}) },
      homeTeam: { id: 1, name: 'x' }, awayTeam: { id: 2, name: 'y' }, homePlayers: [], awayPlayers: [], sets: [], events: [],
      device: { id: DEV_C, platform: 'web' }
    })
    bare(null)
    await quiet(stranger)
    bare('000001')
    await quiet(stranger)
    assert.equal(claimsOf(stranger, room).length, 0, 'no claim for a socket without the game PIN')
    assert.equal(JSON.stringify(stranger.messages).includes(DEV_B), false, 'the scorer device id never reaches it')
    assert.deepEqual(stranger.messages.filter((m) => m.type === 'error' && m.matchId === room).map((m) => m.code), ['pins-required', 'not-match-owner'])
    // a socket that scores ANOTHER room (role scoreboard) and watches this one gets no claim either
    const watcher = await open()
    sync(watcher, roomOf('own'), DEV_C)
    await quiet(watcher)
    watcher.send({ type: 'subscribe-match', matchId: room, role: 'livescore' })
    await quiet(watcher)
    sync(a, room, DEV_A, PROOF_A) // the old device takes the match back
    await quiet(a, b, watcher)
    assert.equal(claimsOf(b, room).at(-1).deviceId, DEV_A, 'the room\'s scorer is told')
    assert.equal(claimsOf(watcher, room).length, 0, 'a watcher is not')
  })

  // chaos test 2026-12-18 F1: claims were kept 30 days whatever happened to the room
  it('a deleted room takes its claim with it', async () => {
    const room = roomOf('deleted')
    const a = await open()
    const b = await open()
    sync(a, room, DEV_A)
    await quiet(a, b)
    sync(b, room, DEV_B, PROOF_B)
    await quiet(a, b)
    b.send({ type: 'delete-match', matchId: room })
    await quiet(a, b)
    const c = await open()
    sync(c, room, DEV_C, null, 7620)
    await quiet(c)
    assert.equal(claimsOf(c, room).length, 0, 'no claim outlives the deleted room')
  })

  it('an emptied room keeps its claim for its grace: the old device learns it on reconnect', async () => {
    const room = roomOf('held')
    const a = await open()
    const b = await open()
    sync(a, room, DEV_A)
    await quiet(a, b)
    sync(b, room, DEV_B, PROOF_B)
    await quiet(a, b)
    a.ws.terminate()
    b.ws.terminate()
    await sleep(300) // the room empties and is held
    const again = await open()
    sync(again, room, DEV_A, null, 7621)
    await quiet(again)
    assert.equal(claimsOf(again, room).at(-1)?.deviceId, DEV_B)
  })
})
