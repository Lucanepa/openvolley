/**
 * /api/guest/* end to end (lib/guestRoster.js), server.js without a database:
 * a guest match exists nowhere but on the scorer's device and in the relay's
 * memory. The routes answer on their own; the database-backed upload route
 * is not touched by them.
 *
 *   - only the match's scorer registers the upload PINs: the relay holds the
 *     guest room and the caller proves its game PIN (a squatter cannot, the
 *     scorer always takes the registration over: chaos test 2026-12-18 F8)
 *   - wrong upload PINs lock the guessing range only, not the coach (F7)
 *   - a wrong PIN is refused, the right one stores the roster the scorer takes
 *   - a roster that fails the rules is refused and nothing is kept
 *   - clear and drop leave nothing behind
 *   - an unknown room answers 404; a malformed body 400
 *
 * Made-up names and PINs.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { bootServer, api, openSocket, sleep } from './helpers/e2eServer.js'

const SEED = 'test-match-default-e2e0a1b2c3d4'
const KEY = 'CCCCCCCCCCCCCCCCCCCCCC-scorer_e2e'
const PINS = { upload_home: '413579', upload_away: '975310' }
const GAME_PIN = '582904'
const player = (number, extra = {}) => ({ number, firstName: 'Anna', lastName: `Muster${number}`, dob: '14/03/2008', libero: '', isCaptain: false, ...extra })
const roster = () => ({
  players: [player(4, { isCaptain: true }), player(9, { libero: 'libero1' })],
  bench: [{ role: 'Coach', firstName: 'Hans', lastName: 'Exemple', dob: '' }],
  timestamp: '2026-12-17T18:30:00.000Z'
})

describe('guest roster: /api/guest/* without a database', () => {
  let srv
  let ipSeq = 1
  const ip = () => ({ 'cf-connecting-ip': `203.0.113.${ipSeq++}` })
  let scorer
  before(async () => { srv = await bootServer({ TRUST_PROXY: 'cloudflare', TRUST_PROXY_FROM: '127.0.0.1/32,::1/128' }) })
  after(async () => {
    try { scorer?.ws.terminate() } catch { /* gone */ }
    if (srv) await srv.stop()
  })
  const register = (body) => api(srv.base, '/api/guest/roster-pins', { headers: ip(), body: { seedKey: SEED, scorerKey: KEY, pins: PINS, ...body } })

  it('no guest room on the relay: nobody registers', async () => {
    const r = await register({ gamePin: GAME_PIN })
    assert.equal(r.status, 409)
    assert.equal(r.json.code, 'no-relay-room')
  })

  it('the scorer registers once its guest room is on the relay and it proves the game PIN; a squatter cannot, and the scorer always takes it over', async () => {
    scorer = await openSocket(srv.wsUrl, { headers: { 'cf-connecting-ip': '198.51.100.10' } })
    scorer.send({
      type: 'sync-match-data', matchId: 1,
      match: { id: 1, seed_key: SEED, guest: true, status: 'scheduled', gamePin: GAME_PIN },
      homeTeam: { id: 1, name: 'VBC Musterdorf' }, awayTeam: { id: 2, name: 'Volley Beispiel' },
      homePlayers: [], awayPlayers: [], sets: [], events: [], device: { id: '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a' }
    })
    await sleep(300)
    const squat = await register({ scorerKey: 'DDDDDDDDDDDDDDDDDDDDDD-other', gamePin: '000001' })
    assert.equal(squat.status, 403)
    assert.equal(squat.json.code, 'wrong-game-pin')
    const noPin = await register({ scorerKey: 'DDDDDDDDDDDDDDDDDDDDDD-other' })
    assert.equal(noPin.status, 400)
    const ok = await register({ gamePin: GAME_PIN })
    assert.equal(ok.status, 200)
    assert.deepEqual(ok.json, { success: true })
    const other = await api(srv.base, '/api/guest/roster/take', { headers: ip(), body: { seedKey: SEED, scorerKey: 'DDDDDDDDDDDDDDDDDDDDDD-other', team: 'home' } })
    assert.equal(other.status, 403)
  })

  it('a wrong PIN is refused; the right one stores the roster for the scorer', async () => {
    const wrong = await api(srv.base, '/api/guest/roster', { headers: ip(), body: { seedKey: SEED, team: 'home', pin: '000000', roster: roster() } })
    assert.equal(wrong.status, 403)
    assert.equal(wrong.json.success, false)
    const right = await api(srv.base, '/api/guest/roster', { headers: ip(), body: { seedKey: SEED, team: 'home', pin: PINS.upload_home, roster: roster() } })
    assert.equal(right.status, 200)
    const taken = await api(srv.base, '/api/guest/roster/take', { headers: ip(), body: { seedKey: SEED, scorerKey: KEY, team: 'home' } })
    assert.equal(taken.status, 200)
    assert.equal(taken.json.pending.roster.players.length, 2)
    assert.equal(taken.json.pending.roster.coachSignature, null)
  })

  it('the team names come with the right upload PIN only (check), a wrong PIN shows nothing', async () => {
    const wrong = await api(srv.base, '/api/guest/roster/check', { headers: ip(), body: { seedKey: SEED, team: 'home', pin: '000000' } })
    assert.equal(wrong.status, 403)
    assert.equal(JSON.stringify(wrong.json).includes('Musterdorf'), false)
    const right = await api(srv.base, '/api/guest/roster/check', { headers: ip(), body: { seedKey: SEED, team: 'away', pin: PINS.upload_away } })
    assert.equal(right.status, 200)
    assert.deepEqual(right.json.teams, { home: 'VBC Musterdorf', away: 'Volley Beispiel' })
  })

  it('the other team PIN does not open the home roster', async () => {
    const r = await api(srv.base, '/api/guest/roster', { headers: ip(), body: { seedKey: SEED, team: 'home', pin: PINS.upload_away, roster: roster() } })
    assert.equal(r.status, 403)
  })

  it('a roster that fails the rules is refused and nothing is stored', async () => {
    const bad = { ...roster(), players: [player(4, { firstName: 'A'.repeat(500) })] }
    const r = await api(srv.base, '/api/guest/roster', { headers: ip(), body: { seedKey: SEED, team: 'away', pin: PINS.upload_away, roster: bad } })
    assert.equal(r.status, 400)
    const taken = await api(srv.base, '/api/guest/roster/take', { headers: ip(), body: { seedKey: SEED, scorerKey: KEY, team: 'away' } })
    assert.equal(taken.json.pending, null)
  })

  it('clear removes the pending roster; drop closes the room', async () => {
    const cleared = await api(srv.base, '/api/guest/roster/clear', { headers: ip(), body: { seedKey: SEED, scorerKey: KEY, team: 'home' } })
    assert.equal(cleared.status, 200)
    const after1 = await api(srv.base, '/api/guest/roster/take', { headers: ip(), body: { seedKey: SEED, scorerKey: KEY, team: 'home' } })
    assert.equal(after1.json.pending, null)
    const dropped = await api(srv.base, '/api/guest/roster/drop', { headers: ip(), body: { seedKey: SEED, scorerKey: KEY } })
    assert.equal(dropped.status, 200)
    const up = await api(srv.base, '/api/guest/roster', { headers: ip(), body: { seedKey: SEED, team: 'home', pin: PINS.upload_home, roster: roster() } })
    assert.equal(up.status, 404)
  })

  it('wrong upload PINs from many addresses lock those addresses, not the coach (F7)', async () => {
    // a fresh room: the earlier test dropped SEED's registration
    assert.equal((await register({ gamePin: GAME_PIN })).status, 200)
    for (let i = 0; i < 25; i++) {
      const r = await api(srv.base, '/api/guest/roster', { headers: { 'cf-connecting-ip': `100.80.${i}.1` }, body: { seedKey: SEED, team: 'away', pin: String(100000 + i), roster: roster() } })
      assert.equal(r.status, 403)
    }
    const coach = await api(srv.base, '/api/guest/roster', { headers: { 'cf-connecting-ip': '198.51.100.20' }, body: { seedKey: SEED, team: 'away', pin: PINS.upload_away, roster: roster() } })
    assert.equal(coach.status, 200, 'the coach is not locked out')
    const guesser = { 'cf-connecting-ip': '100.81.0.1' }
    let last = null
    for (let i = 0; i < 21; i++) last = await api(srv.base, '/api/guest/roster', { headers: guesser, body: { seedKey: SEED, team: 'away', pin: String(200000 + i), roster: roster() } })
    assert.equal(last.status, 429, 'one guessing address is locked')
    assert.equal(last.headers.get('retry-after'), '600')
  })

  it('an unknown room is 404 and a malformed body is 400', async () => {
    const none = await api(srv.base, '/api/guest/roster', { headers: ip(), body: { seedKey: 'test-match-default-nope0000', team: 'home', pin: '123456', roster: roster() } })
    assert.equal(none.status, 404)
    const bad = await api(srv.base, '/api/guest/roster', { headers: ip(), body: { seedKey: SEED, team: 'middle', pin: '123456', roster: roster() } })
    assert.equal(bad.status, 400)
  })

  it('a flood of guesses from one address is refused by the address budget', async () => {
    const h = { 'cf-connecting-ip': '198.51.100.77' }
    let last = null
    for (let i = 0; i < 80; i++) last = await api(srv.base, '/api/guest/roster', { headers: h, body: { seedKey: SEED, team: 'home', pin: '000000', roster: roster() } })
    assert.equal(last.status, 429)
  })
})
