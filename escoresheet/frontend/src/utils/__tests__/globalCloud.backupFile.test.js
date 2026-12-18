import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// The Global store (backend lib/globalStore.js) as a map of key/kind -> body
const store = vi.hoisted(() => ({ files: new Map() }))
vi.mock('../backendConfig', async (orig) => ({ ...(await orig()), getCloudApiUrl: (p) => `https://api.test${p}` }))

import { uploadGlobalBackup, uploadGlobalFinal, loadGlobal, globalRestoreData, sendsCloudBackup } from '../globalCloud'
import { isLocalOnly } from '../../domain/matchKind'
import { openWithKnownPins } from '../backupFile'
import { isEncryptedBackup } from '../backupCrypto/envelope'

const KEY = 'AbCdEfGhIjKlMnOpQrStUv'
// Every entry long enough never to turn up by chance in the base64 of the encrypted part (a 3-letter name did, and failed CI at random)
const SECRETS = ['654321', '333333', 'sess-77', '2011-03-04', 'SIGNATURE-PNG', 'Maximilian']

function backup(match = {}) {
  return {
    version: 1,
    lastUpdated: '2026-11-14T18:00:00.000Z',
    match: {
      id: 9, status: 'live', test: true, global: true, globalKey: KEY,
      refereePin: '654321', homeTeamPin: '333333', sessionId: 'sess-77',
      homeCaptainSignature: 'data:image/png;base64,SIGNATURE-PNG',
      ...match
    },
    homeTeam: { name: 'North' },
    awayTeam: { name: 'South' },
    homePlayers: [{ number: 5, firstName: 'Maximilian', lastName: 'Player', dob: '2011-03-04' }],
    awayPlayers: [],
    sets: [{ index: 1, homePoints: 10, awayPoints: 8 }],
    events: [{ seq: 1, type: 'point' }]
  }
}

beforeEach(() => {
  store.files.clear()
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(async (url, { body }) => {
    const req = JSON.parse(body)
    const id = `${req.key}/${req.kind}`
    if (url.endsWith('/api/global/save')) {
      store.files.set(id, Buffer.from(req.fileBase64, 'base64').toString('utf8'))
      return new Response(JSON.stringify({ data: { kind: req.kind }, error: null }), { status: 200 })
    }
    const text = store.files.get(id)
    return new Response(JSON.stringify(text == null
      ? { data: null, error: { code: 'OV_GLOBAL_NOT_FOUND' } }
      : { data: { fileBase64: Buffer.from(text).toString('base64'), contentType: 'application/json' }, error: null }), { status: 200 })
  }))
})
afterEach(() => vi.unstubAllGlobals())

describe('the Global store copy is an app backup file (utils/backupFile)', () => {
  it('a copy another device scores now (locked) never replaces that device\'s backup', async () => {
    expect(await uploadGlobalBackup(backup({ cloudBlock: { code: 'OV_SCORER_MOVED', guest: true } }), null)).toBeNull()
    expect(store.files.size).toBe(0)
  })

  it('every-minute backup: no PIN, session id, birth date, name or signature in the clear; the referee PIN opens it', async () => {
    expect(await uploadGlobalBackup(backup(), 9)).toBe(`global/${KEY}/backup`)
    const body = store.files.get(`${KEY}/backup`)
    for (const secret of SECRETS) expect(body).not.toContain(secret)
    const file = JSON.parse(await loadGlobal(KEY, 'backup'))
    expect(isEncryptedBackup(file)).toBe(true)
    const opened = await openWithKnownPins(file, ['654321'])
    expect(opened.homePlayers[0].dob).toBe('2011-03-04')
    expect(opened.match.global).toBe(true)
    expect(opened.match.globalKey).toBe(KEY)
    expect(opened.match.refereePin).toBeUndefined()
    // the connection PINs ride inside the encryption, for a restore on another device
    expect(opened.connectionPins).toMatchObject({ referee: '654321', bench_home: '333333' })
  }, 60000)

  it('the closed match: the final backup sealed the same way, the PDF as it is', async () => {
    const pdfBlob = new Blob(['%PDF-1.4 x'], { type: 'application/pdf' })
    const r = await uploadGlobalFinal({ match: backup().match, matchId: 9, pdfBlob, backupData: backup() }, { retries: 0 })
    expect(r.ok).toBe(true)
    expect(store.files.get(`${KEY}/scoresheet-final`)).toBe('%PDF-1.4 x')
    const body = store.files.get(`${KEY}/backup`)
    for (const secret of SECRETS) expect(body).not.toContain(secret)
    expect(isEncryptedBackup(JSON.parse(body))).toBe(true)
  }, 60000)

  it('a guest match (the Swiss "New match" signed out) uses the same keyed store, sealed the same way', async () => {
    const guest = (m = {}) => backup({ test: false, global: undefined, guest: true, ...m })
    expect(sendsCloudBackup(guest().match)).toBe(true)
    expect(await uploadGlobalBackup(guest(), 9)).toBe(`global/${KEY}/backup`)
    const body = store.files.get(`${KEY}/backup`)
    for (const secret of SECRETS) expect(body).not.toContain(secret)
    const opened = await openWithKnownPins(JSON.parse(body), ['654321'])
    expect(opened.match.guest).toBe(true)
    const pdfBlob = new Blob(['%PDF-1.4 g'], { type: 'application/pdf' })
    const r = await uploadGlobalFinal({ match: guest().match, matchId: 9, pdfBlob, backupData: guest() }, { retries: 0 })
    expect(r.ok).toBe(true)
    expect(store.files.get(`${KEY}/scoresheet-final`)).toBe('%PDF-1.4 g')
  }, 60000)

  it('an official or test match never goes to the keyed store', async () => {
    expect(await uploadGlobalBackup(backup({ global: undefined, test: false }), 9)).toBeNull()
    expect(await uploadGlobalBackup(backup({ global: undefined, test: true }), 9)).toBeNull()
    expect(store.files.size).toBe(0)
  })

  // the server keeps only an encrypted backup (lib/globalStore.js): a plain
  // file (names, birth dates in the clear) is never sent (audit 2026-11-14)
  it('a match without a PIN is not sent: its file would be plain', async () => {
    expect(await uploadGlobalBackup(backup({ refereePin: null }), 9)).toBeNull()
    expect(store.files.has(`${KEY}/backup`)).toBe(false)
    const r = await uploadGlobalFinal({ match: backup({ refereePin: null }).match, matchId: 9, pdfBlob: null, backupData: backup({ refereePin: null }) }, { retries: 0 })
    expect(r.ok).toBe(false)
    expect(store.files.has(`${KEY}/backup`)).toBe(false)
  }, 60000)

  it('not a Global match: nothing sent', async () => {
    expect(await uploadGlobalBackup(backup({ global: false }), 9)).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })
})

// Global mode restores only a Global match: a backup under a code that holds
// an official (Swiss) match, or one that says test: false, would queue a
// restore job against the league's server (backupManager.restoreMatchFromJson)
describe('globalRestoreData (restore by backup code)', () => {
  it('takes a Global match as a real match that stays local (never synced)', () => {
    const d = globalRestoreData({ match: { id: 1, global: true, test: false, seedKey: 'x' }, sets: [] })
    expect(d.match).toMatchObject({ global: true, test: false, seedKey: 'x' })
    expect(isLocalOnly(d.match)).toBe(true)
  })
  it('drops the test flag of a backup made before 2026-11-17', () => {
    const d = globalRestoreData({ match: { id: 1, global: true, test: true, seedKey: 'x' }, sets: [] })
    expect(d.match.test).toBe(false)
  })
  it('refuses anything else', () => {
    for (const d of [null, {}, { match: null }, { match: { global: false, test: false } }, { match: { test: true } }, { match: { global: 'true' } }]) {
      expect(globalRestoreData(d)).toBeNull()
    }
  })
})

describe('sendsCloudBackup', () => {
  it('sends an official match, a Global match, never a test match', async () => {
    const { sendsCloudBackup } = await import('../globalCloud')
    expect(sendsCloudBackup({ test: false })).toBe(true)
    expect(sendsCloudBackup({})).toBe(true)
    expect(sendsCloudBackup({ test: true, global: true })).toBe(true)
    expect(sendsCloudBackup({ test: true })).toBe(false)
    expect(sendsCloudBackup(null)).toBe(false)
  })
})
