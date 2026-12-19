/**
 * Guest matches by MATCH NUMBER and PIN (owner 18.12.2026, chaos tests
 * A2/A5), on a cloud backend in database mode with OV_PIN_ONLY_LOOKUP=beach
 * (D1: production; lookups that name no indoor match are off):
 *   - the cloud's public match list no longer shows guest / Global rooms (D2);
 *   - referee and bench tablets find a guest match by number + PIN (relay
 *     validate-pin) and an official one by number + PIN (validate-connection-pin);
 *     a lookup naming no match is refused (D1);
 *   - one lock per guessing range whichever way the match is named (A5-F4),
 *     the real wait in Retry-After, and a tablet holding its token goes on;
 *   - the right PIN before the scorer lets the tablet in: 'not-enabled' (A2-F5);
 *   - the coach uploads by match number + upload PIN (D2);
 *   - restore lookup by number + game PIN: budget, same answer, delete (A5-F1, A2-F9);
 *   - New match duplicate check (A5-F2); a deleted guest match stays deleted (#488);
 *   - the guest take-back tells both devices the old one's unsent actions (A2-F2).
 * Made-up names and PINs.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { SKIP, bootServer, provisionDatabase, openSocket, api } from './helpers/e2eServer.js'

const hex = () => randomBytes(6).toString('hex')
const PINS = { gamePin: '483920', refereePin: '594031', homeTeamPin: '605142', awayTeamPin: '716253', homeTeamUploadPin: '827364', awayTeamUploadPin: '938475' }
const KEY = 'GuestKeyAAAAAAAAAAAAAA-' + 'x'
const DEV_A = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a'
const DEV_B = '2b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b'
const WRAP = { v: 1, kdf: { alg: 'argon2id', memoryKiB: 32768, iterations: 3, parallelism: 1, salt: 'c2FsdHNhbHRzYWx0c2FsdA==' }, iv: 'aXZpdml2aXZpdml2', ct: 'd3JhcHBlZA==' }

describe('guest matches by number and PIN (cloud, OV_PIN_ONLY_LOOKUP=beach)', { skip: SKIP }, () => {
  let db, srv, sql, storageRoot, statusDir
  const sockets = []
  let ipSeq = 10
  const ip = () => ({ 'cf-connecting-ip': `198.51.100.${ipSeq++}` })
  const open = async (addr = '192.0.2.40') => {
    const c = await openSocket(srv.wsUrl, { headers: { 'cf-connecting-ip': addr } })
    sockets.push(c)
    return c
  }
  const settle = async (c) => {
    const n = c.messages.filter((m) => m.type === 'pong').length
    c.send({ type: 'ping' })
    await c.waitFor(() => c.messages.filter((m) => m.type === 'pong').length > n, 5000, 'pong')
  }
  const guest = (room, number, extra = {}) => ({
    type: 'sync-match-data', matchId: 1,
    match: { id: 1, seed_key: room, guest: true, status: 'live', gameNumber: number, refereeConnectionEnabled: true, homeTeamConnectionEnabled: true, awayTeamConnectionEnabled: false, ...PINS, ...extra.match },
    homeTeam: { id: 1, name: 'VBC Musterdorf' }, awayTeam: { id: 2, name: 'Volley Beispiel' },
    homePlayers: [], awayPlayers: [], sets: [], events: extra.events || [],
    device: { id: extra.device || DEV_A, platform: 'web' },
    ...(extra.handover ? { handover: { proof: extra.handover } } : {})
  })
  const relayPin = (headers, body) => api(srv.base, '/api/match/validate-pin', { proto: null, headers, body })
  const dbPin = (headers, body) => api(srv.base, '/api/match/validate-connection-pin', { proto: null, headers, body })

  before(async () => {
    db = await provisionDatabase()
    sql = new pg.Client({ connectionString: db.url })
    await sql.connect()
    const tmp = process.env.TMPDIR || '/tmp'
    storageRoot = mkdtempSync(join(tmp, 'ov-gnum-storage-'))
    writeFileSync(join(storageRoot, '.ovdata'), '')
    statusDir = mkdtempSync(join(tmp, 'ov-gnum-status-'))
    writeFileSync(join(statusDir, 'last_backup'), new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') + '\n')
    srv = await bootServer({
      DATABASE_URL: db.url, STORAGE_ROOT: storageRoot, STATUS_DIR: statusDir,
      TRUST_PROXY: 'cloudflare', TRUST_PROXY_FROM: '127.0.0.1/32,::1/128',
      STORAGE_BACKUP_MIN_FREE_MB: '1', STORAGE_SCORESHEETS_MIN_FREE_MB: '1',
      OV_PIN_ONLY_LOOKUP: 'beach', OV_PIN_SECRET: 'p'.repeat(48), OV_GLOBAL_LIVE_FORWARD: 'off'
    })
  })
  after(async () => {
    for (const c of sockets) { try { c.ws.terminate() } catch { /* gone */ } }
    await sql?.end().catch(() => {})
    await srv?.stop()
    if (db) await db.drop()
    for (const d of [storageRoot, statusDir]) { try { rmSync(d, { recursive: true, force: true }) } catch { /* best effort */ } }
  })

  it('the public list shows no guest room; a tablet finds it by number + PIN; a lookup naming no match is refused', async () => {
    const room = `test-match-default-${hex()}`
    const scorer = await open()
    scorer.send(guest(room, '990777'))
    await settle(scorer)
    const list = await api(srv.base, '/api/match/list', { method: 'GET', proto: null, headers: ip() })
    assert.equal(list.json.matches.some((m) => m.id === room), false)
    const ok = await relayPin(ip(), { pin: PINS.refereePin, type: 'referee', gameNumber: '990777' })
    assert.equal(ok.status, 200)
    assert.equal(ok.json.match.id, room)
    assert.ok(ok.json.token)
    const pinOnly = await relayPin(ip(), { pin: PINS.refereePin, type: 'referee' })
    assert.equal(pinOnly.status, 409, 'D1: no lookup without the match')
    const dbOnly = await dbPin(ip(), { pin: PINS.refereePin, type: 'referee' })
    assert.equal(dbOnly.status, 409)
    // the right PIN of a tablet the scorer has not let in yet (A2-F5)
    const notYet = await relayPin(ip(), { pin: PINS.awayTeamPin, type: 'awayTeam', gameNumber: '990777' })
    assert.equal(notYet.status, 403)
    assert.equal(notYet.json.code, 'not-enabled')
    // two guest matches share the number: the PIN decides
    const other = await open('192.0.2.41')
    other.send(guest(`test-match-default-${hex()}`, '990777', { match: { refereePin: '111222', gamePin: '333444' }, device: DEV_B }))
    await settle(other)
    assert.equal((await relayPin(ip(), { pin: PINS.refereePin, type: 'referee', gameNumber: '990777' })).json.match.id, room)
  })

  it('an official match by number + PIN (validate-connection-pin), and one lock per range whichever way it is named; a tablet with its token goes on', async () => {
    const ext = `match_${Date.now()}_${hex()}`
    await sql.query(`INSERT INTO matches (external_id, status, sport_type, game_n, game_pin, connection_pins, connections)
      VALUES ($1, 'live', 'indoor', 77012, '121212', $2, $3)`, [ext, { referee: '565656', bench_home: '676767', bench_away: '787878' }, { referee_enabled: true, home_bench_enabled: false, away_bench_enabled: true }])
    const ref = { 'cf-connecting-ip': '203.0.113.200' }
    const ok = await dbPin(ref, { pin: '565656', type: 'referee', gameNumber: 77012 })
    assert.equal(ok.status, 200, ok.text)
    const token = ok.json.token
    const notYet = await dbPin({ 'cf-connecting-ip': '203.0.113.201' }, { pin: '676767', type: 'bench_home', gameNumber: 77012 })
    assert.equal(notYet.json.code, 'not-enabled')
    // kids on the hall's network (one /24) guess by number until the range is locked
    for (let i = 0; i < 41; i++) await dbPin({ 'cf-connecting-ip': `203.0.113.${i + 1}` }, { pin: String(100000 + i), type: 'referee', gameNumber: 77012 })
    const hall = { 'cf-connecting-ip': '203.0.113.200' }
    const last = await dbPin(hall, { pin: '565656', type: 'referee', gameNumber: 77012 })
    assert.equal(last.status, 429)
    const wait = Number(last.headers.get('retry-after'))
    assert.ok(wait > 60 && wait <= 600, `the real wait: ${wait}`)
    assert.equal(last.json.retryAfter, wait)
    // the right PIN by the match's key from that range: refused too (one lock)
    const byKey = await dbPin(hall, { pin: '565656', type: 'referee', matchExternalId: ext })
    assert.ok([404, 429].includes(byKey.status), `by key during the lock: ${byKey.status}`)
    // the referee's tablet that holds its token (a reload) goes on
    const kept = await dbPin(hall, { pin: '565656', type: 'referee', matchExternalId: ext, token })
    assert.equal(kept.status, 200)
    // S1-1: the scorer changes the referee PIN; the old token no longer lets guesses past the budget
    await sql.query('UPDATE matches SET connection_pins = $2 WHERE external_id = $1', [ext, { referee: '898989', bench_home: '676767', bench_away: '787878' }])
    let guess
    for (let i = 0; i < 42; i++) guess = await dbPin({ 'cf-connecting-ip': `203.0.114.${i + 1}` }, { pin: String(200000 + i), type: 'referee', matchExternalId: ext, token })
    assert.equal(guess.status, 429)
  })

  it('a range locked guessing a guest match by number is refused by its key too, with the real wait (A5-F4)', async () => {
    const room = `test-match-default-${hex()}`
    const scorer = await open('192.0.2.45')
    scorer.send(guest(room, '990666'))
    await settle(scorer)
    for (let i = 0; i < 41; i++) await relayPin({ 'cf-connecting-ip': `100.99.1.${i + 1}` }, { pin: String(500000 + i), type: 'referee', gameNumber: '990666' })
    const byKey = await relayPin({ 'cf-connecting-ip': '100.99.1.200' }, { pin: PINS.refereePin, type: 'referee', matchId: room })
    assert.equal(byKey.status, 429)
    assert.ok(Number(byKey.headers.get('retry-after')) > 60)
    const elsewhere = await relayPin({ 'cf-connecting-ip': '100.98.1.1' }, { pin: PINS.refereePin, type: 'referee', matchId: room })
    assert.equal(elsewhere.status, 200, 'another network goes on')
    // the referee tablet of the locked network that holds its token goes on
    const kept = await relayPin({ 'cf-connecting-ip': '100.99.1.201' }, { pin: PINS.refereePin, type: 'referee', matchId: room, token: elsewhere.json.token })
    assert.equal(kept.status, 200)
    // S1-1: after a PIN change the old token is no pass for guesses (each counts as anyone's)
    scorer.send(guest(room, '990666', { match: { refereePin: '424242' } }))
    await settle(scorer)
    let guess
    for (let i = 0; i < 42; i++) guess = await relayPin({ 'cf-connecting-ip': `100.97.1.${i + 1}` }, { pin: String(600000 + i), type: 'referee', matchId: room, token: elsewhere.json.token })
    assert.equal(guess.status, 429)
  })

  it('the set-5 change of courts reaches the bench\'s bundle through the live state (T-1)', async () => {
    const room = `test-match-default-${hex()}`
    const scorer = await open('192.0.2.47')
    scorer.send(guest(room, '990444', { match: { set5LeftTeam: 'A', set5CourtSwitched: false } }))
    await settle(scorer)
    const bench = await open('192.0.2.48')
    bench.send({ type: 'subscribe-match', matchId: room, device: 'bench', pin: PINS.homeTeamPin, team: 'home' })
    await bench.waitFor((m) => m.type === 'match-full-data', 5000, 'bundle')
    const from = bench.messages.length
    scorer.send({ type: 'live-state-update', matchId: 1, liveState: { points_a: 8, points_b: 5, current_set: 5, last_event_type: 'court_switch', last_event_data: { reason: 'set5_8points' } } })
    const upd = await bench.waitFor((m, i) => bench.messages.indexOf(m) >= from && m.type === 'match-data-update', 5000, 'match-data-update')
    assert.equal(upd.match?.set5CourtSwitched ?? upd.data?.match?.set5CourtSwitched, true)
  })

  it('the coach uploads a guest roster by match number + upload PIN', async () => {
    const room = `test-match-default-${hex()}`
    const scorer = await open('192.0.2.50')
    scorer.send(guest(room, '990888'))
    await settle(scorer)
    const reg = await api(srv.base, '/api/guest/roster-pins', { proto: null, headers: ip(), body: { seedKey: room, scorerKey: KEY, gamePin: PINS.gamePin, pins: { upload_home: PINS.homeTeamUploadPin, upload_away: PINS.awayTeamUploadPin } } })
    assert.equal(reg.status, 200, reg.text)
    const roster = { players: [{ number: 4, firstName: 'Anna', lastName: 'Muster' }] }
    const wrong = await api(srv.base, '/api/guest/roster', { proto: null, headers: ip(), body: { gameNumber: '990888', team: 'home', pin: '000000', roster } })
    const unknown = await api(srv.base, '/api/guest/roster', { proto: null, headers: ip(), body: { gameNumber: '990889', team: 'home', pin: PINS.homeTeamUploadPin, roster } })
    assert.equal(wrong.status, 403)
    assert.deepEqual(wrong.json, unknown.json, 'an unknown number answers as a wrong PIN does')
    const up = await api(srv.base, '/api/guest/roster', { proto: null, headers: ip(), body: { gameNumber: '990888', team: 'home', pin: PINS.homeTeamUploadPin, roster } })
    assert.equal(up.status, 200, up.text)
    const taken = await api(srv.base, '/api/guest/roster/take', { proto: null, headers: ip(), body: { seedKey: room, scorerKey: KEY, team: 'home' } })
    assert.equal(taken.json.pending.roster.players[0].lastName, 'Muster')
  })

  it('restore lookup by number + game PIN: same answer for unknown and wrong, a lock with the real wait, delete removes it', async () => {
    // S1-3: no entry before the match's backup is in the Global store
    const early = await api(srv.base, '/api/global/lookup-save', { proto: null, headers: ip(), body: { number: '990555', key: KEY, pin: '246802', wrap: WRAP } })
    assert.equal(early.status, 409)
    assert.equal((await api(srv.base, '/api/global/known', { proto: null, headers: ip(), body: { number: '990555' } })).json.data.exists, false)
    const pdf = Buffer.from('%PDF-1.4 test').toString('base64')
    assert.equal((await api(srv.base, '/api/global/save', { proto: null, headers: ip(), body: { key: KEY, kind: 'scoresheet', contentType: 'application/pdf', fileBase64: pdf } })).status, 200)
    const save = await api(srv.base, '/api/global/lookup-save', { proto: null, headers: ip(), body: { number: '990555', key: KEY, pin: '246802', wrap: WRAP } })
    assert.equal(save.status, 200, save.text)
    const hit = await api(srv.base, '/api/global/lookup', { proto: null, headers: ip(), body: { number: '990555', pin: '246802' } })
    assert.deepEqual(hit.json.data.matches.map((m) => m.wrap.ct), [WRAP.ct])
    const wrong = await api(srv.base, '/api/global/lookup', { proto: null, headers: ip(), body: { number: '990555', pin: '111111' } })
    const unknown = await api(srv.base, '/api/global/lookup', { proto: null, headers: ip(), body: { number: '990556', pin: '246802' } })
    assert.deepEqual(wrong.json, unknown.json)
    const g = { 'cf-connecting-ip': '203.0.113.90' }
    let last
    for (let i = 0; i < 22; i++) last = await api(srv.base, '/api/global/lookup', { proto: null, headers: g, body: { number: '990555', pin: String(300000 + i) } })
    assert.equal(last.status, 429)
    assert.ok(Number(last.headers.get('retry-after')) > 60)
    const locked = await api(srv.base, '/api/global/lookup', { proto: null, headers: g, body: { number: '990555', pin: '246802' } })
    assert.equal(locked.status, 429, 'the right PIN waits too in that range')
    assert.equal((await api(srv.base, '/api/global/known', { proto: null, headers: ip(), body: { number: '990555' } })).json.data.exists, true)
    assert.equal((await api(srv.base, '/api/global/delete', { proto: null, headers: ip(), body: { number: '990555', key: KEY } })).status, 200)
    assert.deepEqual((await api(srv.base, '/api/global/lookup', { proto: null, headers: ip(), body: { number: '990555', pin: '246802' } })).json.data.matches, [])
    assert.equal((await api(srv.base, '/api/global/known', { proto: null, headers: ip(), body: { number: '990555' } })).json.data.exists, false)
    // a match live on the relay counts as known too
    assert.equal((await api(srv.base, '/api/global/known', { proto: null, headers: ip(), body: { number: '990777' } })).json.data.exists, true)
    // R1: a found backup of a match whose room scores now: the room's score and time beside it,
    // only for the room with that game PIN (a backup is a few seconds behind the room)
    const KEY3 = 'LiveKeyBBBBBBBBBBBBBBB-' + 'y'
    await api(srv.base, '/api/global/save', { proto: null, headers: ip(), body: { key: KEY3, kind: 'scoresheet', contentType: 'application/pdf', fileBase64: pdf } })
    assert.equal((await api(srv.base, '/api/global/lookup-save', { proto: null, headers: ip(), body: { number: '990777', key: KEY3, pin: PINS.gamePin, wrap: WRAP } })).status, 200)
    const withLive = await api(srv.base, '/api/global/lookup', { proto: null, headers: ip(), body: { number: '990777', pin: PINS.gamePin } })
    assert.equal(withLive.json.data.matches.length, 1)
    assert.equal(withLive.json.data.live.length, 1, 'the room with this game PIN only')
    assert.ok(withLive.json.data.live[0].at)
    const noEntry = await api(srv.base, '/api/global/lookup', { proto: null, headers: ip(), body: { number: '990777', pin: '333444' } })
    assert.equal(noEntry.json.data.live, undefined, 'no entry matched: nothing about the rooms')
  })

  it('a deleted guest match stays deleted: the other device\'s copy is told so', async () => {
    const room = `test-match-default-${hex()}`
    const a = await open('192.0.2.60')
    a.send(guest(room, '990444'))
    await settle(a)
    // a scorer that only switches matches takes the room off the relay too: no tombstone
    a.send({ type: 'delete-match', matchId: room })
    await settle(a)
    a.send(guest(room, '990444'))
    await settle(a)
    assert.equal(a.messages.some((m) => m.code === 'match-deleted'), false, 'switching back works')
    a.send({ type: 'delete-match', matchId: room, deleted: true })
    await settle(a)
    const b = await open('192.0.2.61')
    b.send(guest(room, '990444', { device: DEV_B }))
    await settle(b)
    assert.equal(b.messages.find((m) => m.type === 'error' && m.matchId === room)?.code, 'match-deleted')
    // a new match under that key (another game PIN) is not refused
    const c = await open('192.0.2.62')
    c.send(guest(room, '990445', { match: { gamePin: '909090' }, device: DEV_B }))
    await settle(c)
    assert.equal(c.messages.some((m) => m.code === 'match-deleted'), false)
  })

  it('guest take-back: the old device learns its unsent actions, and the scoring device is told', async () => {
    const room = `test-match-default-${hex()}`
    const ev = (n) => ({ id: n, type: 'point', ts: `2026-12-18T10:00:${String(n).padStart(2, '0')}.000Z`, payload: { team: 'home' } })
    const a = await open('192.0.2.70')
    a.send(guest(room, '990333', { events: [ev(1), ev(2)] }))
    await settle(a)
    const b = await open('192.0.2.71')
    b.send(guest(room, '990333', { events: [ev(1), ev(2)], device: DEV_B, handover: 'b'.repeat(64) }))
    await settle(b)
    // A was offline and scored two more points
    const a2 = await open('192.0.2.70')
    a2.send(guest(room, '990333', { events: [ev(1), ev(2), ev(3), ev(4), { type: 'rally_start', ts: 'x' }] }))
    await settle(a2)
    await settle(b)
    assert.equal(a2.messages.find((m) => m.type === 'scorer-claim')?.unsent, 2)
    assert.equal(b.messages.find((m) => m.type === 'scorer-unsent' && m.matchId === room)?.count, 2)
  })
})
