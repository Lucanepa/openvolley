/**
 * /api/guest/* end to end (lib/guestRoster.js), server.js without a database:
 * a guest match exists nowhere but on the scorer's device and in the relay's
 * memory. The routes answer on their own; the database-backed upload route
 * is not touched by them.
 *
 *   - the scorer registers the upload PINs with its match key; another key is refused
 *   - a wrong PIN is refused, the right one stores the roster the scorer takes
 *   - a roster that fails the rules is refused and nothing is kept
 *   - clear and drop leave nothing behind
 *   - an unknown room answers 404; a malformed body 400
 *
 * Made-up names and PINs.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { bootServer, api } from './helpers/e2eServer.js'

const SEED = 'test-match-default-e2e0a1b2c3d4'
const KEY = 'CCCCCCCCCCCCCCCCCCCCCC-scorer_e2e'
const PINS = { upload_home: '413579', upload_away: '975310' }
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
  before(async () => { srv = await bootServer({}) })
  after(async () => { if (srv) await srv.stop() })

  it('the scorer registers the upload PINs; another key is refused', async () => {
    const ok = await api(srv.base, '/api/guest/roster-pins', { headers: ip(), body: { seedKey: SEED, scorerKey: KEY, pins: PINS } })
    assert.equal(ok.status, 200)
    assert.deepEqual(ok.json, { success: true })
    const other = await api(srv.base, '/api/guest/roster-pins', { headers: ip(), body: { seedKey: SEED, scorerKey: 'DDDDDDDDDDDDDDDDDDDDDD-other', pins: PINS } })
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
