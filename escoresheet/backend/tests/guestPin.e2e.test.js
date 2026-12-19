/**
 * Phone sign and phone pairing on the cloud for a guest or Global match, with
 * no account (owner 17.12.2026: sign-up is optional). The scoring device that
 * holds the room (its scoreboard socket at its address) starts with the
 * match's game PIN, as on the LAN; the phone page shows the room's team names
 * and number. Also: no token for a database match still needs the account,
 * wrong PINs are counted per address until 429, and a test room never counts.
 *
 * Needs PG_TEST_URL (a throwaway Postgres, see tests/helpers/pgTestDb.js) or
 * OV_E2E_DOCKER=1.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { SKIP, bootServer, provisionDatabase, openSocket, sleep } from './helpers/e2eServer.js'

const GAME_PIN = '246810'
const ROOM_HOME = 'Guest Home'
const ROOM_AWAY = 'Guest Away'
const MADE_UP = { home: 'Made Up', away: 'Names' }
const HOLDER_IP = '192.0.2.40'
const OTHER_IP = '192.0.2.41'

describe('Sign on phone and pair a phone for a guest or Global match, cloud, no account', { skip: SKIP }, () => {
  let db, srv, sql, storageRoot, statusDir
  let ipSeq = 100
  const nextIp = () => `198.51.100.${ipSeq++}`
  const sockets = []

  const env = () => ({
    DATABASE_URL: db.url,
    STORAGE_ROOT: storageRoot,
    STATUS_DIR: statusDir,
    TRUST_PROXY: 'cloudflare',
    TRUST_PROXY_FROM: '127.0.0.1/32,::1/128',
    OV_PIN_SECRET: 'p'.repeat(48),
    STORAGE_BACKUP_MIN_FREE_MB: '1',
    STORAGE_SCORESHEETS_MIN_FREE_MB: '1'
  })

  /** A scoreboard socket at `ip` that holds a room: a guest (or Global, or test) match with its game PIN. */
  async function holdRoom(matchId, { ip = HOLDER_IP, kind = { guest: true }, gamePin = GAME_PIN } = {}) {
    const socket = await openSocket(srv.wsUrl, { headers: { 'cf-connecting-ip': ip } })
    socket.send({
      type: 'sync-match-data',
      matchId,
      match: { id: 1, seed_key: matchId, status: 'live', gamePin, refereePin: '314159', refereeConnectionEnabled: true, ...kind },
      homeTeam: { name: ROOM_HOME }, awayTeam: { name: ROOM_AWAY }, homePlayers: [], awayPlayers: [], sets: [], events: []
    })
    await sleep(300)
    sockets.push(socket)
    return socket
  }

  const post = async (path, body, headers = {}) => {
    const res = await fetch(srv.base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
    return { status: res.status, json: await res.json().catch(() => null) }
  }
  const startSign = (matchKey, { ip = HOLDER_IP, pin = GAME_PIN, token = null, context = MADE_UP } = {}) => post('/api/sign/start',
    { slot: 'captain-a', matchKey, context },
    { 'cf-connecting-ip': ip, ...(pin ? { 'X-OV-Match-Pin': pin } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) })
  const startPair = (matchKey, { ip = HOLDER_IP, pin = GAME_PIN } = {}) => post('/api/pair/start',
    { matchKey, context: MADE_UP },
    { 'cf-connecting-ip': ip, ...(pin ? { 'X-OV-Match-Pin': pin } : {}) })

  before(async () => {
    db = await provisionDatabase()
    sql = new pg.Client({ connectionString: db.url })
    await sql.connect()
    storageRoot = mkdtempSync(join(tmpdir(), 'ov-guestpin-storage-'))
    writeFileSync(join(storageRoot, '.ovdata'), '')
    statusDir = mkdtempSync(join(tmpdir(), 'ov-guestpin-status-'))
    writeFileSync(join(statusDir, 'last_backup'), new Date().toISOString())
    srv = await bootServer(env())
  })

  after(async () => {
    for (const s of sockets) s.ws?.close?.()
    await srv?.stop()
    await sql?.end().catch(() => {})
    await db?.drop()
    if (storageRoot) rmSync(storageRoot, { recursive: true, force: true })
    if (statusDir) rmSync(statusDir, { recursive: true, force: true })
  })

  it('a guest room: the holder starts a sign with the game PIN (201); the phone page shows the room\'s teams', async () => {
    const id = `guest_${randomBytes(4).toString('hex')}`
    await holdRoom(id)
    const r = await startSign(id)
    assert.equal(r.status, 201, JSON.stringify(r.json))
    assert.match(r.json.token, /^[A-Za-z0-9_-]{43}$/)
    const open = await post('/api/sign/open', { k: r.json.token }, { 'cf-connecting-ip': nextIp() })
    assert.equal(open.json.state, 'opened')
    assert.equal(open.json.context.home, ROOM_HOME)
    assert.equal(open.json.context.away, ROOM_AWAY)
    await post('/api/sign/close', { watch: r.json.watch }, { 'cf-connecting-ip': HOLDER_IP })
  })

  it('a Global room works the same way', async () => {
    const id = `global_${randomBytes(4).toString('hex')}`
    await holdRoom(id, { kind: { global: true } })
    assert.equal((await startSign(id)).status, 201)
  })

  it('the wrong PIN, a PIN from another device, and a room not on this relay are refused', async () => {
    const id = `guest_${randomBytes(4).toString('hex')}`
    await holdRoom(id)
    // from the holding device (a wrong PIN from anywhere else is FORBIDDEN, below)
    const wrong = await startSign(id, { pin: '000000' })
    assert.equal(wrong.status, 403)
    assert.equal(wrong.json.code, 'OV_SIGN_PIN_INVALID')
    const other = await startSign(id, { ip: OTHER_IP })
    assert.equal(other.status, 403)
    assert.equal(other.json.code, 'OV_SIGN_FORBIDDEN')
    const none = await startSign(id, { pin: null, ip: nextIp() })
    assert.equal(none.status, 403)
    assert.equal(none.json.code, 'OV_SIGN_FORBIDDEN')
    // a made-up room name is not a guest room: the account is asked for
    assert.equal((await startSign('not-on-this-relay', { ip: nextIp() })).json.code, 'OV_AUTH_REQUIRED')
  })

  it('a database match (no room kind of guest or Global) still needs the account, even with its PIN', async () => {
    const id = `dbroom_${randomBytes(4).toString('hex')}`
    await holdRoom(id, { kind: {} })
    const r = await startSign(id, { ip: HOLDER_IP })
    assert.equal(r.status, 401)
    assert.equal(r.json.code, 'OV_AUTH_REQUIRED')
  })

  it('a test room never counts as a guest room', async () => {
    const id = `test_${randomBytes(4).toString('hex')}`
    await holdRoom(id, { kind: { guest: true, test: true } })
    const r = await startSign(id)
    assert.equal(r.status, 401)
    assert.equal(r.json.code, 'OV_AUTH_REQUIRED')
  })

  it('wrong PINs are counted per address: after 20, even the right PIN waits (429)', async () => {
    // a room held from a fresh address, so its PIN budget is its own
    const id = `guest_${randomBytes(4).toString('hex')}`
    const holderIp = nextIp()
    await holdRoom(id, { ip: holderIp })
    for (let i = 0; i < 20; i++) {
      const r = await startSign(id, { ip: holderIp, pin: String(100000 + i) })
      assert.equal(r.status, 403)
      assert.equal(r.json.code, 'OV_SIGN_PIN_INVALID')
    }
    const blocked = await startSign(id, { ip: holderIp })
    assert.equal(blocked.status, 429)
    assert.equal(blocked.json.code, 'OV_SIGN_RATE_LIMITED')
  })

  it('pairing a phone works the same for a guest room, and a database match still needs the account', async () => {
    const id = `guest_${randomBytes(4).toString('hex')}`
    await holdRoom(id)
    const ok = await startPair(id)
    assert.equal(ok.status, 201, JSON.stringify(ok.json))
    assert.ok(ok.json.watch && ok.json.code, JSON.stringify(ok.json))
    const none = await startPair(id, { pin: null, ip: nextIp() })
    assert.equal(none.json.code, 'OV_PAIR_FORBIDDEN')
    const dbId = `dbroom_${randomBytes(4).toString('hex')}`
    await holdRoom(dbId, { kind: {} })
    const db401 = await startPair(dbId)
    assert.equal(db401.status, 401)
    assert.equal(db401.json.code, 'OV_AUTH_REQUIRED')
  })

  it('the tablets find a guest room with no account by its link (it is not in the public list, D2), and its referee PIN checks out', async () => {
    const id = `guest_${randomBytes(4).toString('hex')}`
    await holdRoom(id)
    const list = await fetch(`${srv.base}/api/match/list`, { headers: { 'cf-connecting-ip': nextIp() } }).then((r) => r.json())
    assert.equal(list.matches.some((m) => m.id === id), false, JSON.stringify(list).slice(0, 300))
    const pin = await post('/api/match/validate-pin', { matchId: id, pin: '314159', type: 'referee' }, { 'cf-connecting-ip': nextIp() })
    assert.equal(pin.status, 200, JSON.stringify(pin.json))
  })

  it('a bearer token that is not an account is still refused: the guest path needs no token, a bad token is 401', async () => {
    const id = `guest_${randomBytes(4).toString('hex')}`
    await holdRoom(id)
    const r = await startSign(id, { token: 'x'.repeat(40), ip: nextIp() })
    assert.equal(r.status, 401)
    assert.equal(r.json.code, 'OV_AUTH_REQUIRED')
  })
})
