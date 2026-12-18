import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'

const storage = vi.hoisted(() => ({ uploads: [], downloads: 0, result: null }))
vi.mock('../../lib/apiClient', () => ({
  AUTH_TOKEN_STORAGE_KEY: 'api_auth_token',
  apiStorage: {
    from: (bucket) => ({
      upload: async (path, body, options) => {
        storage.uploads.push({ bucket, path, body, options })
        return storage.result || { data: { path }, error: null }
      },
      download: async () => {
        storage.downloads++
        return { data: null, error: { code: 'OV_STORAGE_NOT_FOUND' } }
      }
    })
  }
}))

import {
  captureConsole,
  getLogs,
  getUnsentLogs,
  uploadLogsToCloud,
  uploadBackupToCloud,
  triggerContinuousBackup,
  flushContinuousBackup,
  NO_ACCOUNT_BACKUP_DEBOUNCE_MS,
  persistPendingLogs,
  restorePendingLogs,
  discardUnsentLogs,
  buildLogChunk,
  setDebugLogging,
  isDebugOnlyMessage,
  resetLoggerForTests,
  LOG_CURSOR_KEY,
  LOG_PENDING_KEY,
  LOG_UPLOAD_MIN_INTERVAL_MS,
  EARLY_UPLOAD_UNSENT,
  BACKUP_MIN_INTERVAL_MS
} from '../logger'

const signIn = (userId = 'u1') => localStorage.setItem('api_auth_token', JSON.stringify({ access_token: 't', expires_at: Date.now() / 1000 + 3600, user: { id: userId } }))
const sink = () => ({ log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })
const lines = (body) => body.split('\n').filter(Boolean)

// The backup upload writes the app backup file (utils/backupFile), whose
// modules load on first use: loaded here, before the fake timers
beforeAll(async () => {
  const { backupFileText } = await import('../backupFile')
  await backupFileText('warm-up', { match: { test: true } })
})

beforeEach(() => {
  localStorage.clear()
  resetLoggerForTests()
  setDebugLogging(false, { persist: false })
  storage.uploads = []
  storage.downloads = 0
  storage.result = null
})

afterEach(() => {
  vi.useRealTimers()
})

describe('console capture without debug logging', () => {
  it('keeps warnings and errors on the console and in the buffer', () => {
    const out = sink()
    captureConsole('warn', ['[X] careful'], out)
    captureConsole('error', ['[X] broken'], out)
    expect(out.warn).toHaveBeenCalledWith('[X] careful')
    expect(out.error).toHaveBeenCalledWith('[X] broken')
    expect(getLogs().map(e => e.level)).toEqual(['warn', 'error'])
  })

  it('an Error is its name and message (not "{}"), and an error or warning keeps its stack in memory only', () => {
    const out = sink()
    const err = new TypeError('x is undefined')
    err.stack = 'TypeError: x is undefined\n    at f (https://app.example.test/assets/a.js:1:2)'
    captureConsole('error', ['[Sync] failed:', err], out)
    captureConsole('log', ['[Sync] retry', new Error('later')], out)
    const [e1, e2] = getLogs()
    expect(e1).toMatchObject({ level: 'error', message: '[Sync] failed: TypeError: x is undefined', stack: err.stack })
    expect(e2.message).toBe('[Sync] retry Error: later')
    expect(e2.stack).toBeUndefined()
    signIn()
    persistPendingLogs()
    const saved = JSON.parse(localStorage.getItem(LOG_PENDING_KEY)).entries
    expect(saved[0].message).toBe('[Sync] failed: TypeError: x is undefined')
    expect(saved.some(e => 'stack' in e)).toBe(false)
  })

  // fe-diagnostics-privacy-1: the buffer is uploaded as app logs and goes into
  // the support diagnostics; a line that names an address or carries a
  // signature image keeps neither, and no line is unbounded
  it('a kept line holds no email address or data URL, and is cut at a fixed length', async () => {
    const out = sink()
    captureConsole('log', ['[Email] Button clicked, email:', 'ref.one@example.ch'], out)
    captureConsole('warn', ['[X] update failed', { signatures: { home_coach: 'data:image/png;base64,iVBORw0KGgoNEWCOACHSIG==' } }], out)
    captureConsole('error', ['[X] huge', 'y'.repeat(50000)], out)
    const [mail, sig, huge] = getLogs()
    expect(mail.message).toBe('[Email] Button clicked, email: [email]')
    expect(sig.message).not.toContain('NEWCOACHSIG')
    expect(sig.message).toContain('[data URL]')
    expect(huge.message.length).toBeLessThan(5000)
    expect(huge.message).toMatch(/characters cut\]$/)
    // the console itself still shows what was logged
    expect(out.warn.mock.calls[0][1].signatures.home_coach).toContain('NEWCOACHSIG')
    signIn()
    await uploadLogsToCloud('m1', 12)
    expect(storage.uploads[0].body).not.toContain('ref.one@example.ch')
    expect(storage.uploads[0].body).not.toContain('NEWCOACHSIG')
  })

  it('lines saved by an older version come back without a match payload, an address or a data URL', () => {
    signIn()
    localStorage.setItem(LOG_PENDING_KEY, JSON.stringify({ uid: 'u1', entries: [
      { seq: 1, timestamp: 't', level: 'log', message: '[SyncQueue] Match update payload: {"id":"m","players_home":[{"last_name":"Muster","dob":"12.03.2011"}]}' },
      { seq: 2, timestamp: 't', level: 'error', message: '[SyncQueue] Match insert error: {"status":400} {"external_id":"m","officials":[{"email":"ref.one@example.ch"}]}' },
      { seq: 3, timestamp: 't', level: 'log', message: '[SyncQueue] Match update payload: m {"keys":["players_home"],"chars":80}' },
      { seq: 4, timestamp: 't', level: 'log', message: '[Email] Button clicked, email: ref.one@example.ch' }
    ] }))
    expect(restorePendingLogs()).toBe(2)
    const text = JSON.stringify(getLogs())
    expect(text).not.toContain('Muster')
    expect(text).not.toContain('ref.one@example.ch')
    expect(getLogs().map(e => e.message)).toEqual(['[SyncQueue] Match update payload: m {"keys":["players_home"],"chars":80}', '[Email] Button clicked, email: [email]'])
  })

  it('does not echo console.log, keeps it as a breadcrumb, drops per-rally traces and console.debug', () => {
    const out = sink()
    captureConsole('log', ['[SyncQueue] Processing 1 queued items'], out)
    captureConsole('log', ['[PERF] logEvent START: point'], out)
    captureConsole('log', ['[PERF:snapshot] After match'], out)
    captureConsole('log', ['[DEBUG] Run window.debugLiberoStatus()'], out)
    captureConsole('log', ['[SET_END_DEBUG] STEP 1'], out)
    captureConsole('log', ['[LiveState] Syncing to Supabase:', { a: 1 }], out)
    captureConsole('debug', ['anything'], out)
    expect(out.log).not.toHaveBeenCalled()
    expect(out.debug).not.toHaveBeenCalled()
    expect(getLogs().map(e => e.message)).toEqual(['[SyncQueue] Processing 1 queued items'])
  })

  it('shows and keeps everything once debug logging is on', () => {
    setDebugLogging(true, { persist: false })
    const out = sink()
    captureConsole('log', ['[PERF] logEvent START: point'], out)
    captureConsole('debug', ['detail'], out)
    expect(out.log).toHaveBeenCalledTimes(1)
    expect(out.debug).toHaveBeenCalledTimes(1)
    expect(getLogs()).toHaveLength(2)
  })

  it('remembers the debug switch on this device', () => {
    expect(setDebugLogging(true)).toBe(true)
    expect(localStorage.getItem('ov_debug')).toBe('1')
    expect(setDebugLogging(false)).toBe(false)
    expect(localStorage.getItem('ov_debug')).toBeNull()
  })

  it('recognises the debug-only prefixes only at the start of the first argument', () => {
    expect(isDebugOnlyMessage('[PERF:liveState] TOTAL: 3ms')).toBe(true)
    expect(isDebugOnlyMessage('[LiveState] Synced successfully')).toBe(true)
    expect(isDebugOnlyMessage('[LiveState] SET_END next set')).toBe(false)
    expect(isDebugOnlyMessage('[SyncQueue] [PERF] x')).toBe(false)
    expect(isDebugOnlyMessage({ PERF: 1 })).toBe(false)
  })
})

describe('log upload', () => {
  it('sends nothing without a session and keeps the lines for later', async () => {
    captureConsole('warn', ['one'], sink())
    expect(await uploadLogsToCloud('m1', 7)).toBeNull()
    expect(storage.uploads).toHaveLength(0)
    expect(getUnsentLogs()).toHaveLength(1)
  })

  it('uploads only the lines added since the last successful upload, without downloading', async () => {
    signIn()
    captureConsole('warn', ['one'], sink())
    captureConsole('warn', ['two'], sink())
    const first = await uploadLogsToCloud('m1', 7)
    expect(first).toMatch(/^logs\/game_7\/logs_\d{8}_\d{6}_[0-9a-z]+\.txt$/)
    captureConsole('warn', ['three'], sink())
    await uploadLogsToCloud('m1', 7)

    expect(storage.downloads).toBe(0)
    expect(storage.uploads).toHaveLength(2)
    expect(lines(storage.uploads[0].body).map(l => l.split('] ').pop())).toEqual(['one', 'two'])
    expect(lines(storage.uploads[1].body).map(l => l.split('] ').pop())).toEqual(['three'])
    expect(storage.uploads[0].path).not.toBe(storage.uploads[1].path)
    // Nothing new: nothing sent
    expect(await uploadLogsToCloud('m1', 7)).toBeNull()
    expect(storage.uploads).toHaveLength(2)
  })

  it('keeps the cursor across a reload (localStorage)', async () => {
    signIn()
    captureConsole('warn', ['before reload'], sink())
    await uploadLogsToCloud('m1', 7)
    const cursor = Number(localStorage.getItem(LOG_CURSOR_KEY))
    expect(cursor).toBe(getLogs()[0].seq)

    // A reload: memory is gone, the cursor is not
    resetLoggerForTests()
    captureConsole('warn', ['after reload'], sink())
    expect(getLogs()[0].seq).toBeGreaterThan(cursor)
    await uploadLogsToCloud('m1', 7)
    expect(lines(storage.uploads[1].body)).toHaveLength(1)
    expect(storage.uploads[1].body).toContain('after reload')
  })

  it('keeps unsent lines across a reload and does not send uploaded ones again', async () => {
    signIn()
    captureConsole('warn', ['sent'], sink())
    await uploadLogsToCloud('m1', 7)
    captureConsole('warn', ['not sent yet'], sink())
    persistPendingLogs()
    expect(JSON.parse(localStorage.getItem(LOG_PENDING_KEY))).toMatchObject({ uid: 'u1', entries: [{ message: 'not sent yet' }] })

    resetLoggerForTests()
    expect(restorePendingLogs()).toBe(1)
    expect(localStorage.getItem(LOG_PENDING_KEY)).toBeNull()
    captureConsole('warn', ['new session'], sink())
    await uploadLogsToCloud('m1', 7)
    const body = storage.uploads[1].body
    expect(body).toContain('not sent yet')
    expect(body).toContain('new session')
    expect(body).not.toContain('] sent')
  })

  it('drops saved lines of another account (shared courtside device)', async () => {
    signIn('alice')
    captureConsole('warn', ['alice line'], sink())
    persistPendingLogs()

    resetLoggerForTests()
    signIn('bob')
    expect(restorePendingLogs()).toBe(0)
    expect(localStorage.getItem(LOG_PENDING_KEY)).toBeNull()
    captureConsole('warn', ['bob line'], sink())
    await uploadLogsToCloud('m1', 7)
    expect(storage.uploads[0].body).not.toContain('alice line')
  })

  it('sign-out discards the saved and in-memory unsent lines', async () => {
    signIn('alice')
    captureConsole('warn', ['alice line'], sink())
    persistPendingLogs()
    discardUnsentLogs()
    expect(localStorage.getItem(LOG_PENDING_KEY)).toBeNull()
    expect(getUnsentLogs()).toHaveLength(0)

    signIn('bob')
    captureConsole('warn', ['bob line'], sink())
    await uploadLogsToCloud('m1', 7)
    expect(storage.uploads[0].body).toContain('bob line')
    expect(storage.uploads[0].body).not.toContain('alice line')
  })

  it('a second tab: its earlier lines are not skipped by another tab\'s cursor, saved lines merge', async () => {
    signIn()
    captureConsole('warn', ['tab B early'], sink())
    // Another tab uploaded later lines and moved the shared cursor past this tab's line
    localStorage.setItem(LOG_CURSOR_KEY, String(getLogs()[0].seq + 10_000))
    expect(getUnsentLogs().map(e => e.message)).toEqual(['tab B early'])
    await uploadLogsToCloud('m1', 7)
    expect(storage.uploads[0].body).toContain('tab B early')
    // The shared cursor never moves back
    expect(Number(localStorage.getItem(LOG_CURSOR_KEY))).toBe(getLogs()[0].seq + 10_000)

    // Saved lines of another tab (same account) are merged, not overwritten
    localStorage.setItem(LOG_PENDING_KEY, JSON.stringify({ uid: 'u1', entries: [{ seq: Number.MAX_SAFE_INTEGER - 1, timestamp: 't', level: 'warn', message: 'tab A pending' }] }))
    captureConsole('warn', ['tab B pending'], sink())
    persistPendingLogs()
    const saved = JSON.parse(localStorage.getItem(LOG_PENDING_KEY)).entries.map(e => e.message)
    expect(saved).toEqual(['tab B pending', 'tab A pending'])

    // Next start: both come back and go up, although below the shared cursor
    resetLoggerForTests()
    expect(restorePendingLogs()).toBe(2)
    await uploadLogsToCloud('m1', 7)
    const last = storage.uploads[storage.uploads.length - 1].body
    expect(last).toContain('tab B pending')
    expect(last).toContain('tab A pending')
  })

  it('an upload removes its lines from the saved copy', async () => {
    signIn()
    captureConsole('warn', ['hidden then sent'], sink())
    persistPendingLogs()
    await uploadLogsToCloud('m1', 7)
    expect(localStorage.getItem(LOG_PENDING_KEY)).toBeNull()
  })

  it('counts unsent lines evicted from a full buffer in the next chunk', async () => {
    signIn()
    for (let i = 0; i < 1005; i++) captureConsole('warn', [`line ${i}`], sink())
    await uploadLogsToCloud('m1', 7)
    expect(storage.uploads[0].body).toMatch(/^\[logger\] 5 lines dropped/)
    captureConsole('warn', ['after'], sink())
    await uploadLogsToCloud('m1', 7)
    expect(storage.uploads[1].body).not.toContain('lines dropped')
  })

  it('retries a failed upload with the same lines, skips lines refused for good', async () => {
    signIn()
    captureConsole('warn', ['a'], sink())
    storage.result = { data: null, error: { message: 'Bad gateway', status: 502 } }
    expect(await uploadLogsToCloud('m1', 7)).toBeNull()
    storage.result = null
    await uploadLogsToCloud('m1', 7)
    expect(storage.uploads[1].body).toContain('] a')

    captureConsole('warn', ['b'], sink())
    storage.result = { data: null, error: { message: 'File too large', code: 'OV_STORAGE_TOO_LARGE', status: 413 } }
    await uploadLogsToCloud('m1', 7)
    storage.result = null
    captureConsole('warn', ['c'], sink())
    await uploadLogsToCloud('m1', 7)
    const last = storage.uploads[storage.uploads.length - 1].body
    expect(last).toContain('] c')
    expect(last).not.toContain('] b')
  })

  it('a session that expired counts as signed out', async () => {
    localStorage.setItem('api_auth_token', JSON.stringify({ access_token: 't', expires_at: Date.now() / 1000 - 10 }))
    captureConsole('warn', ['x'], sink())
    expect(await uploadLogsToCloud('m1', 7)).toBeNull()
    expect(storage.uploads).toHaveLength(0)
  })

  it('cuts a chunk over the size cap from its oldest lines', () => {
    const entries = Array.from({ length: 200 }, (_, i) => ({ seq: i + 1, timestamp: 't', level: 'warn', message: `line ${i} ${'x'.repeat(100)}` }))
    const text = buildLogChunk(entries, 4000)
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(4000)
    expect(text).toMatch(/^\[logger\] \d+ older lines left out/)
    expect(text).toContain('line 199')
    expect(text).not.toContain('line 0 ')
  })
})

describe('every-action backup', () => {
  it('uploads nothing while signed out', async () => {
    const getBackupData = vi.fn(async () => ({ match: { gameN: 7 }, sets: [] }))
    await triggerContinuousBackup('m1', getBackupData, 7)
    expect(getBackupData).not.toHaveBeenCalled()
    expect(await uploadBackupToCloud('m1', { match: { gameN: 7 } })).toBeNull()
    expect(storage.uploads).toHaveLength(0)
  })

  it('sends logs at most once a minute while the actions keep coming', async () => {
    signIn()
    vi.useFakeTimers({ now: new Date('2026-10-06T08:00:00Z') })
    const getBackupData = async () => ({ match: { gameN: 7 }, sets: [] })
    const logUploads = () => storage.uploads.filter(u => u.path.startsWith('logs/')).length
    const backupUploads = () => storage.uploads.filter(u => u.path.startsWith('backups/')).length

    for (let i = 0; i < 10; i++) {
      captureConsole('warn', [`rally ${i}`], sink())
      await triggerContinuousBackup('m1', getBackupData, 7)
      await vi.advanceTimersByTimeAsync(3000)
    }
    expect(backupUploads()).toBe(1)
    expect(logUploads()).toBe(1)

    await vi.advanceTimersByTimeAsync(LOG_UPLOAD_MIN_INTERVAL_MS)
    captureConsole('warn', ['later'], sink())
    await triggerContinuousBackup('m1', getBackupData, 7)
    await vi.advanceTimersByTimeAsync(10)
    expect(logUploads()).toBe(2)
    // Each line went up exactly once
    const all = storage.uploads.filter(u => u.path.startsWith('logs/')).flatMap(u => lines(u.body))
    expect(all.filter(l => l.endsWith('rally 0'))).toHaveLength(1)
    expect(all).toHaveLength(11)
  })

  it('uploads early when many lines wait, without the 60 s wait', async () => {
    signIn()
    vi.useFakeTimers({ now: new Date('2026-10-06T08:00:00Z') })
    const getBackupData = async () => ({ match: { gameN: 7 }, sets: [] })
    const logUploads = () => storage.uploads.filter(u => u.path.startsWith('logs/')).length
    captureConsole('warn', ['first'], sink())
    await triggerContinuousBackup('m1', getBackupData, 7)
    await vi.advanceTimersByTimeAsync(3000)
    expect(logUploads()).toBe(1)
    for (let i = 0; i < EARLY_UPLOAD_UNSENT; i++) captureConsole('warn', [`burst ${i}`], sink())
    await triggerContinuousBackup('m1', getBackupData, 7)
    await vi.advanceTimersByTimeAsync(10)
    expect(logUploads()).toBe(2)
  })

  // National peak load test 2026-10-26: one backup per action (2 s
  // throttle), each the whole match as a new pretty-printed file, wrote about
  // 105 MB per 5-set match: a 13-match evening 1.4 GB of the 15 GB volume,
  // which refuses backups below 2 GiB free (30-day sweep)
  it('one backup a minute at most, compact JSON; the newest state goes up at the end of the minute', async () => {
    signIn()
    vi.useFakeTimers({ now: new Date('2026-10-06T08:00:00Z') })
    let point = 0
    const getBackupData = vi.fn(async () => ({
      match: { gameN: 7 },
      sets: [{ index: 1, homePoints: point, awayPoints: 0 }],
      events: [{ id: point, type: 'point', stateSnapshot: { pointsA: point, lineupA: { I: 1 } } }]
    }))
    const backups = () => storage.uploads.filter(u => u.path.startsWith('backups/'))
    // three minutes of play: a rally start and a point every 10 s
    for (let i = 1; i <= 18; i++) {
      await triggerContinuousBackup('m1', getBackupData, 7)
      await vi.advanceTimersByTimeAsync(5000)
      point = i
      await triggerContinuousBackup('m1', getBackupData, 7)
      await vi.advanceTimersByTimeAsync(5000)
    }
    await vi.advanceTimersByTimeAsync(BACKUP_MIN_INTERVAL_MS)
    expect(BACKUP_MIN_INTERVAL_MS).toBe(60 * 1000)
    expect(backups().length).toBeGreaterThanOrEqual(3)
    expect(backups().length).toBeLessThanOrEqual(4)
    // the last point reached the bucket without another action
    const last = JSON.parse(backups().at(-1).body)
    expect(last.sets[0].homePoints).toBe(18)
    expect(last.events[0].stateSnapshot).toEqual({ pointsA: 18, lineupA: { I: 1 } })
    for (const u of backups()) expect(u.body).not.toMatch(/\n/)
    // each one a new file, as before (the restore lists them)
    expect(new Set(backups().map(u => u.path)).size).toBe(backups().length)
    expect(backups().every(u => u.options.upsert === false)).toBe(true)
  })

  it('a set/match end upload is not rate limited', async () => {
    signIn()
    captureConsole('warn', ['a'], sink())
    await uploadLogsToCloud('m1', 7)
    captureConsole('warn', ['set end'], sink())
    expect(await uploadLogsToCloud('m1', 7)).not.toBeNull()
    expect(storage.uploads).toHaveLength(2)
  })
})

// A guest or Global match (no account): the backup follows each action a few
// seconds after it, one at a time. getBackupData counts the exports (one per
// backup); its data has no key-store flag, so the upload needs no session.
describe('no-account backup debounce', () => {
  const dataFor = (state) => ({ match: { test: true }, sets: [{ index: 1, homePoints: state.points, awayPoints: 0 }] })

  it('a burst of actions makes one backup, about 5 s after the last one', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-18T10:00:00Z') })
    const state = { points: 0 }
    const getBackupData = vi.fn(async () => dataFor(state))
    for (let i = 1; i <= 5; i++) {
      state.points = i
      await triggerContinuousBackup('g1', getBackupData, 3, { noAccount: true })
      await vi.advanceTimersByTimeAsync(1000)
    }
    // 4 s after the last action: nothing yet
    await vi.advanceTimersByTimeAsync(NO_ACCOUNT_BACKUP_DEBOUNCE_MS - 1001)
    expect(getBackupData).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(getBackupData).toHaveBeenCalledTimes(1)
    expect(NO_ACCOUNT_BACKUP_DEBOUNCE_MS).toBe(5000)
  })

  it('an action during an upload gets one more backup after it, with the newest data', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-18T10:00:00Z') })
    const state = { points: 1 }
    const exported = []
    let release
    const getBackupData = vi.fn(async () => {
      const data = dataFor(state)
      exported.push(data.sets[0].homePoints)
      if (exported.length === 1) await new Promise((r) => { release = r })
      return data
    })
    await triggerContinuousBackup('g2', getBackupData, 3, { noAccount: true })
    await vi.advanceTimersByTimeAsync(NO_ACCOUNT_BACKUP_DEBOUNCE_MS)
    expect(getBackupData).toHaveBeenCalledTimes(1) // in flight now
    // two actions while the first export is still running
    state.points = 2
    await triggerContinuousBackup('g2', getBackupData, 3, { noAccount: true })
    state.points = 3
    await triggerContinuousBackup('g2', getBackupData, 3, { noAccount: true })
    await vi.advanceTimersByTimeAsync(NO_ACCOUNT_BACKUP_DEBOUNCE_MS * 2)
    expect(getBackupData).toHaveBeenCalledTimes(1) // still one at a time
    release()
    await vi.advanceTimersByTimeAsync(NO_ACCOUNT_BACKUP_DEBOUNCE_MS + 10)
    expect(getBackupData).toHaveBeenCalledTimes(2)
    expect(exported).toEqual([1, 3])
  })

  it('flush (a set or match end, the app hidden) goes up at once', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-18T10:00:00Z') })
    const getBackupData = vi.fn(async () => dataFor({ points: 7 }))
    await triggerContinuousBackup('g3', getBackupData, 3, { noAccount: true })
    expect(getBackupData).not.toHaveBeenCalled()
    flushContinuousBackup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getBackupData).toHaveBeenCalledTimes(1)
    // the timer was cleared: no second run later
    await vi.advanceTimersByTimeAsync(NO_ACCOUNT_BACKUP_DEBOUNCE_MS * 2)
    expect(getBackupData).toHaveBeenCalledTimes(1)
  })

  it('a no-account match is backed up without a session (a signed-in one is not)', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-18T10:00:00Z') })
    const getBackupData = vi.fn(async () => dataFor({ points: 1 }))
    await triggerContinuousBackup('g4', getBackupData, 3)
    await vi.advanceTimersByTimeAsync(BACKUP_MIN_INTERVAL_MS)
    expect(getBackupData).not.toHaveBeenCalled()
    await triggerContinuousBackup('g4', getBackupData, 3, { noAccount: true })
    await vi.advanceTimersByTimeAsync(NO_ACCOUNT_BACKUP_DEBOUNCE_MS)
    expect(getBackupData).toHaveBeenCalledTimes(1)
  })
})

// Security audit 18.12.2026 (L5): uploaded console lines hold no PINs,
// birth dates or licences printed as object fields (e-mails were already masked)
describe('cleanLogLine: secrets printed as fields', () => {
  it('masks PIN, dob and licence values, keeps the rest', async () => {
    const { cleanLogLine } = await import('../logger')
    const line = cleanLogLine('[x] match {"gameN":"7","gamePin":"123456","referee_pin":"654321","dob":"01.02.2003","licenceNumber":"317644","name":"Muster","playerIn":"4"} a@b.ch')
    expect(line).not.toMatch(/123456|654321|01\.02\.2003|317644|a@b\.ch/)
    expect(line).toContain('"gameN":"7"')
    expect(line).toContain('"name":"Muster"')
    expect(line).toContain('"playerIn":"4"')
    expect(line).toContain('"gamePin":"[redacted]"')
  })
})
