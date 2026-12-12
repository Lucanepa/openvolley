// Tests for lib/storage.js (local-filesystem replacement for Supabase Storage).
// Pure filesystem: runs against a fresh temp directory, no Postgres needed.
//   cd escoresheet/backend && node --test tests/storage.test.js
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  createStorage,
  createWriteQuota,
  parseStoragePath,
  normalizeContentType,
  isRateLimitExempt,
  objectId,
  storageOptionsFromEnv,
  maxBodyBytesFor,
  StorageError,
  SENTINEL_NAME,
  TMP_DIR_NAME,
  DEFAULTS
} from '../lib/storage.js'

const GiB = 1024 ** 3
const silent = { error() {}, warn() {}, log() {} }
const b64 = (s) => Buffer.from(s).toString('base64')
const plenty = async () => ({ bavail: 100 * GiB / 4096, bsize: 4096 })

let base   // temp dir holding root + an "outside" dir
let root
let outside

async function makeRoot({ sentinel = true } = {}) {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'ov-storage-test-'))
  root = path.join(base, 'storage')
  outside = path.join(base, 'outside')
  await fs.mkdir(root)
  await fs.mkdir(outside)
  await fs.writeFile(path.join(outside, 'secret.json'), '{"secret":true}')
  if (sentinel) await fs.writeFile(path.join(root, SENTINEL_NAME), '')
}

function make(opts = {}) {
  return createStorage({ root, statfs: plenty, logger: silent, ...opts })
}

async function exists(p) {
  try {
    await fs.lstat(p)
    return true
  } catch {
    return false
  }
}

async function rejectsWith(promise, status, code) {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof StorageError, `expected StorageError, got ${e?.stack || e}`)
    assert.equal(e.status, status, `status for ${e.code}: ${e.message}`)
    if (code) assert.equal(e.code, code)
    return true
  })
}

async function walkFiles(dir) {
  const out = []
  for (const d of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, d.name)
    if (d.isDirectory()) out.push(...(await walkFiles(full)))
    else out.push(full)
  }
  return out
}

describe('parseStoragePath', () => {
  it('accepts the paths the app writes', () => {
    assert.deepEqual(parseStoragePath('2026-10-05/game12_final.json'), ['2026-10-05', 'game12_final.json'])
    assert.deepEqual(parseStoragePath('backups/backup_g1/backup_g1_set2_scoreleft15_scoreright12_20250104_153045_123.json').length, 3)
    assert.deepEqual(parseStoragePath('logs/game_7/logs.txt'), ['logs', 'game_7', 'logs.txt'])
    assert.deepEqual(parseStoragePath('%2e%2e/x.json'), ['%2e%2e', 'x.json']) // no URL decoding: literal name
  })

  it('rejects traversal, absolute, backslash and empty segments', () => {
    for (const p of ['../x', 'a/../../x', '..', '.', 'a/./b', '/etc/passwd', 'a\\b', '..\\x', 'a//b', 'a/', '', ' /..'.trim(), 'a/..']) {
      assert.equal(parseStoragePath(p), null, JSON.stringify(p))
    }
  })

  it('rejects hidden names (sentinel, temp dir)', () => {
    assert.equal(parseStoragePath(SENTINEL_NAME), null)
    assert.equal(parseStoragePath(`${TMP_DIR_NAME}/x`), null)
    assert.equal(parseStoragePath('a/.hidden.json'), null)
  })

  it('rejects control chars, NUL, bidi and zero-width characters', () => {
    // Literals use \u escapes only: no invisible characters in the source.
    const bad = [
      'a\u0000b', 'a\nb', 'a\u007f', 'a\u0080b', 'a\u0085b', 'a\u009fb', // C0, DEL, C1 (NEL)
      'a\u00adb', 'a\u061cb', 'a\u180eb',                                // soft hyphen, ALM, MVS
      'a\u200bb', 'a\u200fb', '\ufeffa',                                 // zero-width, RLM, BOM
      'a\u2028b', 'a\u2029b',                                            // line / paragraph separator
      'a\u202eb.json', 'a\u2066b', 'a\ufff9b'                            // bidi override, isolate, annotation
    ]
    for (const p of bad) assert.equal(parseStoragePath(p), null, JSON.stringify(p))
  })

  it('rejects unicode look-alikes that normalise to dots or slashes', () => {
    for (const p of ['\uff0e\uff0e/x', '\u2025/x', 'a\uff0fb', '\uff0ehidden', 'a/\u2024x', 'a\uff3cb']) {
      assert.equal(parseStoragePath(p), null, JSON.stringify(p))
    }
  })

  it('rejects slash look-alikes NFKC leaves alone, without leaning on a .. prefix', () => {
    for (const p of ['a\u2215b', 'a\u2044b', 'a\u2216b', 'a\u29f8b', 'a\ufe68b', 'x/a\u2215b.json']) {
      assert.equal(parseStoragePath(p), null, JSON.stringify(p))
    }
  })

  it('rejects Windows-hostile names (ADS colon, reserved devices, trailing dot/space)', () => {
    const bad = [
      'a:b.json', 'x/a:stream', 'C:', 'a<b', 'a>b', 'a"b', 'a|b', 'a?b', 'a*b',
      'CON', 'con.json', 'x/NUL', 'nul.txt', 'Aux', 'prn.pdf', 'COM1', 'com9.json', 'LPT1.txt', 'com\u00b9',
      'a.', 'a ', 'x/b./c.json', 'x/b /c.json'
    ]
    for (const p of bad) assert.equal(parseStoragePath(p), null, JSON.stringify(p))
    // close-but-fine names stay accepted
    for (const p of ['console.json', 'nully/x.json', 'com10.json', 'lpt.txt', 'game 1/logs.txt', 'a.b.json']) {
      assert.ok(parseStoragePath(p), JSON.stringify(p))
    }
  })

  it('rejects lone surrogates, non-strings and oversize input', () => {
    assert.equal(parseStoragePath('a\ud800b'), null)
    assert.equal(parseStoragePath(42), null)
    assert.equal(parseStoragePath({}), null)
    assert.equal(parseStoragePath('a/'.repeat(40) + 'x'), null)
    assert.equal(parseStoragePath('x'.repeat(256)), null)
    assert.equal(parseStoragePath('x'.repeat(1025)), null)
  })

  it('normalises to NFC', () => {
    const nfd = 'cafe\u0301.json'
    assert.deepEqual(parseStoragePath(nfd), ['caf\u00e9.json'])
  })

  it('allowEmpty for list: root and one trailing slash', () => {
    assert.deepEqual(parseStoragePath('', { allowEmpty: true }), [])
    assert.deepEqual(parseStoragePath(undefined, { allowEmpty: true }), [])
    assert.deepEqual(parseStoragePath('backups/', { allowEmpty: true }), ['backups'])
    assert.equal(parseStoragePath('backups//', { allowEmpty: true }), null)
    assert.deepEqual(parseStoragePath('/', { allowEmpty: true }), [])
  })
})

describe('helpers', () => {
  it('normalizeContentType strips parameters and infers from extension', () => {
    assert.equal(normalizeContentType('Text/Plain; charset=utf-8'), 'text/plain')
    assert.equal(normalizeContentType(undefined, 'a.json'), 'application/json')
    assert.equal(normalizeContentType('', 'a.PDF'), 'application/pdf')
    assert.equal(normalizeContentType(undefined, 'a.exe'), 'application/octet-stream')
  })

  it('isRateLimitExempt covers scoresheets {date}/game{n}_final.json only', () => {
    assert.equal(isRateLimitExempt({ bucket: 'scoresheets', path: '2026-10-05/game1_final.json' }), true)
    assert.equal(isRateLimitExempt({ bucket: 'scoresheets', path: '2026-10-05/gameunknown_final.json' }), true)
    assert.equal(isRateLimitExempt({ bucket: 'scoresheets', path: '2026-10-05/game1.pdf' }), false)
    assert.equal(isRateLimitExempt({ bucket: 'scoresheets', path: '2026-10-05/game1.json' }), false)
    assert.equal(isRateLimitExempt({ bucket: 'backup', path: '2026-10-05/game1_final.json' }), false)
    // arbitrary names ending in _final.json are no longer exempt
    for (const p of ['junk/f1_final.json', 'x_final.json', '2026-10-05/a/game1_final.json', '2026-10-05/f_final.json', 'a/2026-10-05/game1_final.json']) {
      assert.equal(isRateLimitExempt({ bucket: 'scoresheets', path: p }), false, p)
    }
  })

  it('objectId is stable and uuid-shaped', () => {
    const id = objectId('backup', 'a/b.json')
    assert.equal(id, objectId('backup', 'a/b.json'))
    assert.notEqual(id, objectId('scoresheets', 'a/b.json'))
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  it('storageOptionsFromEnv', () => {
    // Phase 7 default: every account sees only its own backup/ objects
    assert.deepEqual(storageOptionsFromEnv({}), { root: '/data/storage', ownerScope: 'prefix', ownerScopeBuckets: ['backup'], uploaderReadBuckets: ['scoresheets'] })
    const o = storageOptionsFromEnv({ STORAGE_DIR: '/x', STORAGE_BACKUP_MIN_FREE_MB: '100', STORAGE_SCORESHEETS_MIN_FREE_MB: '0', STORAGE_MAX_FILE_MB: '2', STORAGE_OWNER_SCOPE: 'Prefix' })
    assert.deepEqual(o, { root: '/x', minFreeBytes: { backup: 100 * 1024 * 1024, scoresheets: 0 }, maxFileBytes: 2 * 1024 * 1024, ownerScope: 'prefix', ownerScopeBuckets: ['backup'], uploaderReadBuckets: ['scoresheets'] })
    assert.deepEqual(storageOptionsFromEnv({ STORAGE_OWNER_SCOPE_BUCKETS: 'all' }).ownerScopeBuckets, ['scoresheets', 'backup'])
    assert.deepEqual(storageOptionsFromEnv({ STORAGE_OWNER_SCOPE: 'require', STORAGE_OWNER_SCOPE_BUCKETS: 'backup, scoresheets' }).ownerScopeBuckets, ['backup', 'scoresheets'])
    assert.throws(() => storageOptionsFromEnv({ STORAGE_OWNER_SCOPE_BUCKETS: 'logs' }), /STORAGE_OWNER_SCOPE_BUCKETS/)
    assert.equal(storageOptionsFromEnv({ STORAGE_OWNER_SCOPE: 'off', STORAGE_OWNER_SCOPE_BUCKETS: 'logs' }).ownerScopeBuckets, undefined)
    assert.deepEqual(storageOptionsFromEnv({ STORAGE_UPLOADER_READ_BUCKETS: 'None' }).uploaderReadBuckets, [])
    assert.deepEqual(storageOptionsFromEnv({ STORAGE_UPLOADER_READ_BUCKETS: 'scoresheets, backup' }).uploaderReadBuckets, ['scoresheets', 'backup'])
    assert.equal(storageOptionsFromEnv({ STORAGE_OWNER_SCOPE: 'off' }).ownerScope, undefined)
    assert.equal(storageOptionsFromEnv({ STORAGE_OWNER_SCOPE: ' ' }).ownerScope, 'prefix')
  })

  it('storageOptionsFromEnv throws on values it does not understand', () => {
    for (const v of ['on', 'true', 'bogus', '1']) {
      assert.throws(() => storageOptionsFromEnv({ STORAGE_OWNER_SCOPE: v }), /STORAGE_OWNER_SCOPE/, v)
    }
    assert.throws(() => storageOptionsFromEnv({ STORAGE_MAX_FILE_MB: '0' }), /STORAGE_MAX_FILE_MB/)
    assert.throws(() => storageOptionsFromEnv({ STORAGE_MAX_FILE_MB: 'lots' }), /STORAGE_MAX_FILE_MB/)
    assert.throws(() => storageOptionsFromEnv({ STORAGE_BACKUP_MIN_FREE_MB: '-1' }), /STORAGE_BACKUP_MIN_FREE_MB/)
    for (const v of ['off', 'logs', 'scoresheets,nope', ',']) {
      assert.throws(() => storageOptionsFromEnv({ STORAGE_UPLOADER_READ_BUCKETS: v }), /STORAGE_UPLOADER_READ_BUCKETS/, v)
    }
  })

  it('maxBodyBytes leaves room for base64 of a maxFileBytes upload', () => {
    assert.equal(maxBodyBytesFor(3), 4 + 64 * 1024)
    const s = createStorage({ root: '/tmp', maxFileBytes: 6 * 1024 * 1024 })
    assert.equal(s.maxFileBytes, 6 * 1024 * 1024)
    assert.ok(s.maxBodyBytes >= Buffer.alloc(s.maxFileBytes).toString('base64').length + 1024)
    assert.deepEqual(s.bodyTooLarge(), { status: 413, body: { data: null, error: { message: 'File too large', code: 'OV_STORAGE_TOO_LARGE' } } })
  })

  it('createStorage rejects an unknown ownerScope', () => {
    assert.throws(() => createStorage({ root: '/tmp', ownerScope: 'everyone' }), TypeError)
  })

  it('createStorage rejects an uploader-only bucket it does not serve', () => {
    assert.throws(() => createStorage({ root: '/tmp', uploaderReadBuckets: ['logs'] }), TypeError)
  })
})

describe('storage operations', () => {
  beforeEach(async () => makeRoot())
  afterEach(async () => fs.rm(base, { recursive: true, force: true }))

  it('upload then download round-trips and returns the supabase shape', async () => {
    const s = make()
    const res = await s.upload({ bucket: 'scoresheets', path: '2026-10-05/game1_final.json', fileBase64: b64('{"a":1}'), contentType: 'application/json', upsert: true })
    assert.equal(res.path, '2026-10-05/game1_final.json')
    assert.equal(res.fullPath, 'scoresheets/2026-10-05/game1_final.json')
    assert.equal(res.id, objectId('scoresheets', '2026-10-05/game1_final.json'))
    // too small to gain from gzip: stored as sent
    assert.equal(await fs.readFile(path.join(root, 'scoresheets/2026-10-05/game1_final.json'), 'utf8'), '{"a":1}')
    const buf = await s.download({ bucket: 'scoresheets', path: '2026-10-05/game1_final.json' })
    assert.equal(buf.toString(), '{"a":1}')
  })

  it('scoresheet JSON is gzipped at rest; older plain files, backups and PDFs are read as they are', async () => {
    const s = make()
    const big = JSON.stringify({ events: Array.from({ length: 300 }, (_, i) => ({ seq: i, stateSnapshot: { score: [i, i + 1], players: 'x'.repeat(200) } })) })
    await s.upload({ bucket: 'scoresheets', path: '2026-10-05/game2_k1.json', data: Buffer.from(big), contentType: 'application/json' })
    const disk = await fs.readFile(path.join(root, 'scoresheets/2026-10-05/game2_k1.json'))
    assert.deepEqual([...disk.subarray(0, 2)], [0x1f, 0x8b])
    assert.ok(disk.length * 10 < big.length, `${big.length} -> ${disk.length}`)
    assert.equal((await s.download({ bucket: 'scoresheets', path: '2026-10-05/game2_k1.json' })).toString(), big)
    assert.equal((await s.readTrusted({ bucket: 'scoresheets', path: '2026-10-05/game2_k1.json' })).toString(), big)
    // a file stored before this change
    await fs.writeFile(path.join(root, 'scoresheets/2026-10-05/game3_k1.json'), '{"old":true}')
    assert.equal((await s.download({ bucket: 'scoresheets', path: '2026-10-05/game3_k1.json' })).toString(), '{"old":true}')
    // the backup bucket stays plain (the app sizes its restores from the listed size)
    await s.upload({ bucket: 'backup', path: 'backups/b/x.json', fileBase64: b64('{"b":1}'), contentType: 'application/json' })
    assert.equal(await fs.readFile(path.join(root, 'backup/backups/b/x.json'), 'utf8'), '{"b":1}')
    // a PDF that happens to start with the gzip bytes is not touched
    const pdfish = Buffer.from([0x1f, 0x8b, 1, 2, 3])
    await s.upload({ bucket: 'scoresheets', path: 'd/game4.pdf', data: pdfish, contentType: 'application/pdf' })
    assert.ok((await s.download({ bucket: 'scoresheets', path: 'd/game4.pdf' })).equals(pdfish))
  })

  it('binary content (PDF) survives byte-for-byte', async () => {
    const s = make()
    const bytes = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 256))
    await s.upload({ bucket: 'scoresheets', path: 'd/game1.pdf', data: bytes, contentType: 'application/pdf' })
    assert.ok((await s.download({ bucket: 'scoresheets', path: 'd/game1.pdf' })).equals(bytes))
  })

  it('upsert defaults to true and replaces atomically; upsert:false refuses an existing object', async () => {
    const s = make()
    const p = 'logs/game_1/logs.txt'
    await s.upload({ bucket: 'backup', path: p, fileBase64: b64('one'), contentType: 'text/plain' })
    await s.upload({ bucket: 'backup', path: p, fileBase64: b64('two'), contentType: 'text/plain' })
    assert.equal((await s.download({ bucket: 'backup', path: p })).toString(), 'two')
    await rejectsWith(s.upload({ bucket: 'backup', path: p, fileBase64: b64('three'), contentType: 'text/plain', upsert: false }), 409, 'OV_STORAGE_EXISTS')
    assert.equal((await s.download({ bucket: 'backup', path: p })).toString(), 'two')
    await s.upload({ bucket: 'backup', path: 'backups/backup_g1/new.json', fileBase64: b64('{}'), contentType: 'application/json', upsert: false })
  })

  it('leaves no temp files behind, on success or failure', async () => {
    const s = make()
    await s.upload({ bucket: 'backup', path: 'a/b.json', fileBase64: b64('{}'), contentType: 'application/json' })
    await rejectsWith(s.upload({ bucket: 'backup', path: 'a/b.json', fileBase64: b64('{}'), contentType: 'application/json', upsert: false }), 409)
    assert.deepEqual(await fs.readdir(path.join(root, TMP_DIR_NAME)), [])
  })

  it('concurrent upserts to one path leave one complete version', async () => {
    const s = make()
    const bodies = Array.from({ length: 12 }, (_, i) => JSON.stringify({ i, pad: String(i).repeat(50_000) }))
    await Promise.all(bodies.map((body) => s.upload({ bucket: 'backup', path: 'race/x.json', fileBase64: b64(body), contentType: 'application/json' })))
    const final = (await s.download({ bucket: 'backup', path: 'race/x.json' })).toString()
    assert.ok(bodies.includes(final), 'final content is exactly one of the writes')
    assert.deepEqual(await fs.readdir(path.join(root, TMP_DIR_NAME)), [])
  })

  it('concurrent upsert:false writes: exactly one wins', async () => {
    const s = make()
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) =>
      s.upload({ bucket: 'backup', path: 'once/x.json', fileBase64: b64(`{"i":${i}}`), contentType: 'application/json', upsert: false })))
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
    for (const r of results.filter((x) => x.status === 'rejected')) assert.equal(r.reason.code, 'OV_STORAGE_EXISTS')
  })

  it('NFD and NFC spellings address the same object', async () => {
    const s = make()
    await s.upload({ bucket: 'backup', path: 'caf\u00e9/x.json', fileBase64: b64('{"v":1}'), contentType: 'application/json' })
    const buf = await s.download({ bucket: 'backup', path: 'cafe\u0301/x.json' })
    assert.equal(buf.toString(), '{"v":1}')
  })

  it('rejects unknown buckets and malformed bodies', async () => {
    const s = make()
    await rejectsWith(s.upload({ bucket: 'avatars', path: 'a.json', fileBase64: b64('{}'), contentType: 'application/json' }), 400, 'OV_STORAGE_INVALID_BUCKET')
    await rejectsWith(s.upload({ bucket: '../outside', path: 'a.json', fileBase64: b64('{}'), contentType: 'application/json' }), 400, 'OV_STORAGE_INVALID_BUCKET')
    await rejectsWith(s.upload({ bucket: 'backup', path: 'a.json', fileBase64: 'not base64!!', contentType: 'application/json' }), 400, 'OV_STORAGE_INVALID_REQUEST')
    await rejectsWith(s.upload({ bucket: 'backup', path: 'a.json', fileBase64: 12, contentType: 'application/json' }), 400, 'OV_STORAGE_INVALID_REQUEST')
  })

  it('enforces the content-type allowlist and the size cap', async () => {
    const s = make({ maxFileBytes: 1000 })
    await rejectsWith(s.upload({ bucket: 'backup', path: 'a.html', fileBase64: b64('<script>'), contentType: 'text/html' }), 415, 'OV_STORAGE_CONTENT_TYPE')
    await rejectsWith(s.upload({ bucket: 'backup', path: 'a.bin', fileBase64: b64('x') }), 415) // inferred octet-stream
    await s.upload({ bucket: 'backup', path: 'a.json', fileBase64: b64('{}') }) // inferred application/json
    await s.upload({ bucket: 'backup', path: 'b.txt', fileBase64: b64('x'), contentType: 'text/plain;charset=UTF-8' })
    await rejectsWith(s.upload({ bucket: 'backup', path: 'big.json', data: Buffer.alloc(1001), contentType: 'application/json' }), 413, 'OV_STORAGE_TOO_LARGE')
    assert.equal(await exists(path.join(root, 'backup/big.json')), false)
  })

  it('a folder at the target path is a conflict, a file on the folder path too', async () => {
    const s = make()
    await s.upload({ bucket: 'backup', path: 'a/b/c.json', fileBase64: b64('{}'), contentType: 'application/json' })
    await rejectsWith(s.upload({ bucket: 'backup', path: 'a/b', fileBase64: b64('x'), contentType: 'text/plain' }), 409, 'OV_STORAGE_CONFLICT')
    await rejectsWith(s.upload({ bucket: 'backup', path: 'a/b/c.json/d.json', fileBase64: b64('{}'), contentType: 'application/json' }), 409, 'OV_STORAGE_CONFLICT')
  })

  it('download of a missing object or a folder is 404', async () => {
    const s = make()
    await rejectsWith(s.download({ bucket: 'backup', path: 'nope.json' }), 404, 'OV_STORAGE_NOT_FOUND')
    await rejectsWith(s.download({ bucket: 'backup', path: 'no/such/dir.json' }), 404)
    await s.upload({ bucket: 'backup', path: 'dir/x.json', fileBase64: b64('{}'), contentType: 'application/json' })
    await rejectsWith(s.download({ bucket: 'backup', path: 'dir' }), 404)
    await rejectsWith(s.download({ bucket: 'backup', path: 'dir/x.json/y' }), 404)
  })
})

describe('confinement', () => {
  beforeEach(async () => makeRoot())
  afterEach(async () => fs.rm(base, { recursive: true, force: true }))

  const evil = [
    '../outside/secret.json',
    '../../outside/secret.json',
    'a/../../outside/secret.json',
    '/etc/passwd',
    `${'..'}\\outside\\secret.json`,
    '\uff0e\uff0e/outside/secret.json',
    '\u2025/outside/secret.json',
    '..\u2215outside',
    'x\u2215..\u2215outside',
    'a:b.json',
    `${SENTINEL_NAME}`,
    `${TMP_DIR_NAME}/x.json`,
    'a\u0000/../../x.json'
  ]

  for (const p of evil) {
    it(`refuses ${JSON.stringify(p)} on upload, download and list`, async () => {
      const s = make()
      await rejectsWith(s.upload({ bucket: 'backup', path: p, fileBase64: b64('{}'), contentType: 'application/json' }), 400, 'OV_STORAGE_INVALID_PATH')
      await rejectsWith(s.download({ bucket: 'backup', path: p }), 400, 'OV_STORAGE_INVALID_PATH')
      await rejectsWith(s.list({ bucket: 'backup', path: p }), 400, 'OV_STORAGE_INVALID_PATH')
    })
  }

  it('refuses a symlinked folder inside the bucket (write, read, list)', async () => {
    const s = make()
    await fs.mkdir(path.join(root, 'backup'))
    await fs.symlink(outside, path.join(root, 'backup/link'))
    await rejectsWith(s.upload({ bucket: 'backup', path: 'link/pwn.json', fileBase64: b64('{}'), contentType: 'application/json' }), 403, 'OV_STORAGE_INVALID_PATH')
    await rejectsWith(s.download({ bucket: 'backup', path: 'link/secret.json' }), 403)
    await rejectsWith(s.list({ bucket: 'backup', path: 'link' }), 403)
    assert.equal(await exists(path.join(outside, 'pwn.json')), false)
    // the symlink itself is not listed
    assert.deepEqual((await s.list({ bucket: 'backup', path: '' })).map((e) => e.name), [])
  })

  it('refuses a symlinked file (no read-through, no overwrite of the target)', async () => {
    const s = make()
    await fs.mkdir(path.join(root, 'backup/d'), { recursive: true })
    await fs.symlink(path.join(outside, 'secret.json'), path.join(root, 'backup/d/secret.json'))
    await rejectsWith(s.download({ bucket: 'backup', path: 'd/secret.json' }), 403)
    await rejectsWith(s.upload({ bucket: 'backup', path: 'd/secret.json', fileBase64: b64('{"pwn":1}'), contentType: 'application/json' }), 403)
    assert.equal(await fs.readFile(path.join(outside, 'secret.json'), 'utf8'), '{"secret":true}')
  })

  it('refuses a bucket directory that is itself a symlink', async () => {
    const s = make()
    await fs.symlink(outside, path.join(root, 'backup'))
    await rejectsWith(s.download({ bucket: 'backup', path: 'secret.json' }), 403)
    await rejectsWith(s.upload({ bucket: 'backup', path: 'x.json', fileBase64: b64('{}'), contentType: 'application/json' }), 403)
    await rejectsWith(s.list({ bucket: 'backup' }), 403)
  })

  it('a temp dir that is a symlink to elsewhere cannot redirect writes', async () => {
    const s = make()
    await fs.symlink(outside, path.join(root, TMP_DIR_NAME))
    await rejectsWith(s.upload({ bucket: 'backup', path: 'x.json', fileBase64: b64('{}'), contentType: 'application/json' }), 403)
    assert.deepEqual((await fs.readdir(outside)).sort(), ['secret.json'])
  })

  it('literal percent-encoded names stay inside the bucket', async () => {
    const s = make()
    await s.upload({ bucket: 'backup', path: '%2e%2e/x.json', fileBase64: b64('{}'), contentType: 'application/json' })
    assert.equal(await exists(path.join(root, 'backup/%2e%2e/x.json')), true)
  })

  it('every file written lives under {root}/{bucket}', async () => {
    const s = make()
    const paths = ['a.json', 'x/y/z.json', 'caf\u00e9/\u00fc.json', 'game 1/logs.txt']
    for (const p of paths) await s.upload({ bucket: 'backup', path: p, fileBase64: b64('{}') })
    const files = await walkFiles(base)
    for (const f of files) {
      const ok = f.startsWith(path.join(root, 'backup') + path.sep) || f === path.join(root, SENTINEL_NAME) || f === path.join(outside, 'secret.json')
      assert.ok(ok, `unexpected file ${f}`)
    }
  })
})

describe('sentinel and free-space guards', () => {
  afterEach(async () => fs.rm(base, { recursive: true, force: true }))

  it('refuses every write when the sentinel is missing (unmounted volume) and creates nothing', async () => {
    await makeRoot({ sentinel: false })
    const s = make()
    await rejectsWith(s.upload({ bucket: 'scoresheets', path: 'd/game1_final.json', fileBase64: b64('{}'), contentType: 'application/json' }), 503, 'OV_STORAGE_UNAVAILABLE')
    await rejectsWith(s.upload({ bucket: 'backup', path: 'd/x.json', fileBase64: b64('{}'), contentType: 'application/json' }), 503)
    await rejectsWith(s.sweep(), 503)
    assert.deepEqual(await fs.readdir(root), [])
    const h = await s.health()
    assert.equal(h.sentinel, false)
    assert.equal(h.storageWritable, false)
  })

  it('a sentinel that is a directory or a symlink does not count', async () => {
    await makeRoot({ sentinel: false })
    await fs.mkdir(path.join(root, SENTINEL_NAME))
    await rejectsWith(make().upload({ bucket: 'backup', path: 'x.json', fileBase64: b64('{}') }), 503)
    await fs.rmdir(path.join(root, SENTINEL_NAME))
    await fs.writeFile(path.join(outside, 'sent'), '')
    await fs.symlink(path.join(outside, 'sent'), path.join(root, SENTINEL_NAME))
    await rejectsWith(make().upload({ bucket: 'backup', path: 'x.json', fileBase64: b64('{}') }), 503)
  })

  it('a missing root gives 503 on writes and empty/404 on reads', async () => {
    await makeRoot()
    const s = createStorage({ root: path.join(base, 'not-mounted'), statfs: plenty, logger: silent })
    await rejectsWith(s.upload({ bucket: 'backup', path: 'x.json', fileBase64: b64('{}') }), 503)
    await rejectsWith(s.download({ bucket: 'backup', path: 'x.json' }), 503)
    await rejectsWith(s.list({ bucket: 'backup' }), 503)
    assert.deepEqual(await s.health(), { sentinel: false, storageWritable: false, diskFreeMB: null, lowSpace: null, alerts: { growthMB: {}, grewFast: [], accountsNearQuota: 0 } })
  })

  it('reads keep working without the sentinel', async () => {
    await makeRoot()
    const s = make()
    await s.upload({ bucket: 'scoresheets', path: 'd/a.json', fileBase64: b64('{"ok":1}') })
    await fs.rm(path.join(root, SENTINEL_NAME))
    assert.equal((await s.download({ bucket: 'scoresheets', path: 'd/a.json' })).toString(), '{"ok":1}')
  })

  it('refuses backup/ writes below the free-space floor; scoresheets still pass', async () => {
    await makeRoot()
    const free = 1.5 * GiB
    const s = make({ statfs: async () => ({ bavail: free / 4096, bsize: 4096 }) })
    await rejectsWith(s.upload({ bucket: 'backup', path: 'backups/backup_g1/x.json', fileBase64: b64('{}') }), 507, 'OV_STORAGE_LOW_SPACE')
    assert.equal(await exists(path.join(root, 'backup')), false)
    await s.upload({ bucket: 'scoresheets', path: 'd/game1_final.json', fileBase64: b64('{}') })
    const h = await s.health()
    assert.equal(h.diskFreeMB, 1536)
    assert.equal(h.lowSpace, true)
    assert.equal(h.storageWritable, true)
  })

  it('the floor counts the incoming file and is configurable', async () => {
    await makeRoot()
    const free = 2 * GiB + 100
    const s = make({ statfs: async () => ({ bavail: free, bsize: 1 }) })
    await s.upload({ bucket: 'backup', path: 'small.json', data: Buffer.alloc(50), contentType: 'application/json' })
    await rejectsWith(s.upload({ bucket: 'backup', path: 'big.json', data: Buffer.alloc(200), contentType: 'application/json' }), 507)
    const s2 = make({ statfs: async () => ({ bavail: 10, bsize: 1 }), minFreeBytes: { backup: 0 } })
    await rejectsWith(s2.upload({ bucket: 'backup', path: 'x.json', data: Buffer.alloc(11), contentType: 'application/json' }), 507)
    await s2.upload({ bucket: 'backup', path: 'x.json', data: Buffer.alloc(10), contentType: 'application/json' })
  })

  it('scoresheets/ has its own smaller floor so the volume never reaches ENOSPC', async () => {
    await makeRoot()
    const MiB = 1024 * 1024
    const s = make({ statfs: async () => ({ bavail: 200 * MiB, bsize: 1 }) })
    await rejectsWith(s.upload({ bucket: 'scoresheets', path: '2026-10-05/game1_final.json', fileBase64: b64('{}') }), 507, 'OV_STORAGE_LOW_SPACE')
    const s2 = make({ statfs: async () => ({ bavail: 300 * MiB, bsize: 1 }) })
    await s2.upload({ bucket: 'scoresheets', path: '2026-10-05/game1_final.json', fileBase64: b64('{}') })
    const s3 = make({ statfs: async () => ({ bavail: 200 * MiB, bsize: 1 }), minFreeBytes: { scoresheets: 0 } })
    await s3.upload({ bucket: 'scoresheets', path: '2026-10-05/game2_final.json', fileBase64: b64('{}') })
  })

  it('statfs failure refuses writes with 503', async () => {
    await makeRoot()
    const s = make({ statfs: async () => { throw new Error('EIO') } })
    await rejectsWith(s.upload({ bucket: 'backup', path: 'x.json', fileBase64: b64('{}') }), 503)
  })

  it('real statfs works on the temp dir', async () => {
    await makeRoot()
    const s = createStorage({ root, logger: silent, minFreeBytes: { backup: 0 } })
    await s.upload({ bucket: 'backup', path: 'x.json', fileBase64: b64('{}') })
    const h = await s.health()
    assert.equal(h.sentinel, true)
    assert.ok(h.diskFreeMB > 0)
  })
})

describe('list', () => {
  beforeEach(async () => makeRoot())
  afterEach(async () => fs.rm(base, { recursive: true, force: true }))

  it('returns immediate children with supabase fields; folders have id null', async () => {
    const s = make()
    await s.upload({ bucket: 'scoresheets', path: '2026-10-05/game1_final.json', fileBase64: b64('{"a":1}') })
    await s.upload({ bucket: 'scoresheets', path: '2026-10-05/game1.pdf', data: Buffer.alloc(10), contentType: 'application/pdf' })
    await s.upload({ bucket: 'scoresheets', path: '2026-10-04/game2_final.json', fileBase64: b64('{}') })

    const top = await s.list({ bucket: 'scoresheets', path: '' })
    assert.deepEqual(top, [
      { name: '2026-10-04', id: null, created_at: null, updated_at: null, last_accessed_at: null, metadata: null },
      { name: '2026-10-05', id: null, created_at: null, updated_at: null, last_accessed_at: null, metadata: null }
    ])

    const files = await s.list({ bucket: 'scoresheets', path: '2026-10-05' })
    assert.deepEqual(files.map((f) => f.name), ['game1.pdf', 'game1_final.json'])
    const f = files[1]
    assert.equal(f.id, objectId('scoresheets', '2026-10-05/game1_final.json'))
    assert.equal(f.metadata.size, 7)
    assert.equal(f.metadata.mimetype, 'application/json')
    assert.equal(files[0].metadata.mimetype, 'application/pdf')
    assert.ok(!Number.isNaN(Date.parse(f.created_at)))
    assert.ok(!Number.isNaN(Date.parse(f.updated_at)))
    assert.ok(Date.parse(f.created_at) <= Date.parse(f.updated_at))
    // trailing slash is tolerated
    assert.equal((await s.list({ bucket: 'scoresheets', path: '2026-10-05/' })).length, 2)
  })

  it('created_at survives a migration copy that preserves mtime (rsync -a)', async () => {
    const s = make()
    await s.upload({ bucket: 'backup', path: 'old/x.json', fileBase64: b64('{}') })
    const then = new Date('2025-01-04T15:30:45.000Z')
    await fs.utimes(path.join(root, 'backup/old/x.json'), then, then)
    const [e] = await s.list({ bucket: 'backup', path: 'old' })
    assert.equal(e.created_at, then.toISOString())
    assert.equal(e.updated_at, then.toISOString())
  })

  it('default limit is 100, limit is capped, offset pages', async () => {
    const s = make()
    const dir = path.join(root, 'backup/backups/backup_g1')
    await fs.mkdir(dir, { recursive: true })
    for (let i = 0; i < 130; i++) await fs.writeFile(path.join(dir, `f${String(i).padStart(3, '0')}.json`), '{}')
    const first = await s.list({ bucket: 'backup', path: 'backups/backup_g1' })
    assert.equal(first.length, 100)
    assert.equal(first[0].name, 'f000.json')
    const page2 = await s.list({ bucket: 'backup', path: 'backups/backup_g1', options: { limit: 100, offset: 100 } })
    assert.equal(page2.length, 30)
    assert.equal(page2[0].name, 'f100.json')
    assert.equal((await s.list({ bucket: 'backup', path: 'backups/backup_g1', options: { limit: 5000 } })).length, 130)
    assert.equal((await s.list({ bucket: 'backup', path: 'backups/backup_g1', options: { limit: 0 } })).length, 1)
    assert.equal((await s.list({ bucket: 'backup', path: 'backups/backup_g1', options: { limit: 'x', offset: -5 } })).length, 100)
  })

  it('sortBy name desc (as backupManager/logger call it) and by updated_at', async () => {
    const s = make()
    const dir = path.join(root, 'backup/b')
    await fs.mkdir(dir, { recursive: true })
    await fs.mkdir(path.join(dir, 'sub'))
    const names = ['a.json', 'c.json', 'b.json']
    for (const [i, n] of names.entries()) {
      await fs.writeFile(path.join(dir, n), '{}')
      const t = new Date(Date.UTC(2026, 0, 1 + i))
      await fs.utimes(path.join(dir, n), t, t)
    }
    const desc = await s.list({ bucket: 'backup', path: 'b', options: { sortBy: { column: 'name', order: 'desc' } } })
    assert.deepEqual(desc.map((e) => e.name), ['sub', 'c.json', 'b.json', 'a.json'])
    const byDate = await s.list({ bucket: 'backup', path: 'b', options: { sortBy: { column: 'updated_at', order: 'asc' } } })
    assert.deepEqual(byDate.map((e) => e.name), ['a.json', 'c.json', 'b.json', 'sub']) // folders (null) last on asc
    const byDateDesc = await s.list({ bucket: 'backup', path: 'b', options: { sortBy: { column: 'updated_at', order: 'desc' } } })
    assert.deepEqual(byDateDesc.map((e) => e.name), ['sub', 'b.json', 'c.json', 'a.json'])
    const bogus = await s.list({ bucket: 'backup', path: 'b', options: { sortBy: { column: 'size; drop', order: 'sideways' } } })
    assert.deepEqual(bogus.map((e) => e.name), ['a.json', 'b.json', 'c.json', 'sub'])
  })

  it('search is a case-insensitive prefix match (supabase ILIKE search%)', async () => {
    const s = make()
    for (const n of ['backup_g1_set1.json', 'backup_g1_set2.json', 'other_set1.json']) {
      await s.upload({ bucket: 'backup', path: `x/${n}`, fileBase64: b64('{}') })
    }
    assert.deepEqual((await s.list({ bucket: 'backup', path: 'x', options: { search: 'BACKUP_G1' } })).map((e) => e.name), ['backup_g1_set1.json', 'backup_g1_set2.json'])
    assert.deepEqual(await s.list({ bucket: 'backup', path: 'x', options: { search: 'set1' } }), [])
  })

  it('name-sorted paging with folders and files mixed, both orders', async () => {
    const s = make()
    const dir = path.join(root, 'backup/m')
    await fs.mkdir(dir, { recursive: true })
    for (const n of ['b', 'd']) await fs.mkdir(path.join(dir, n))
    for (const n of ['a.json', 'c.json', 'e.json']) await fs.writeFile(path.join(dir, n), '{}')
    await fs.symlink(outside, path.join(dir, 'f-link'))
    const page = (order, offset, limit) => s.list({ bucket: 'backup', path: 'm', options: { sortBy: { column: 'name', order }, offset, limit } })
    assert.deepEqual((await page('asc', 1, 3)).map((e) => [e.name, e.id === null]), [['b', true], ['c.json', false], ['d', true]])
    assert.deepEqual((await page('desc', 0, 2)).map((e) => e.name), ['e.json', 'd'])
    const [c] = await page('asc', 2, 1)
    assert.equal(c.metadata.size, 2)
  })

  it('missing folder, file path and empty bucket give []', async () => {
    const s = make()
    assert.deepEqual(await s.list({ bucket: 'backup', path: 'backups/backup_g9' }), [])
    assert.deepEqual(await s.list({ bucket: 'backup' }), [])
    await s.upload({ bucket: 'backup', path: 'f.json', fileBase64: b64('{}') })
    assert.deepEqual(await s.list({ bucket: 'backup', path: 'f.json' }), [])
  })

  it('hides dot-entries and temp files', async () => {
    const s = make()
    await s.upload({ bucket: 'backup', path: 'x/a.json', fileBase64: b64('{}') })
    await fs.writeFile(path.join(root, 'backup/x/.emptyFolderPlaceholder'), '')
    assert.deepEqual((await s.list({ bucket: 'backup', path: 'x' })).map((e) => e.name), ['a.json'])
  })
})

describe('quota and owner scoping hooks', () => {
  beforeEach(async () => makeRoot())
  afterEach(async () => fs.rm(base, { recursive: true, force: true }))

  it('checkQuota false / {ok:false} refuses with 429 and writes nothing', async () => {
    const calls = []
    const s = make({ checkQuota: (ctx) => { calls.push(ctx); return ctx.size < 5 ? true : { ok: false, message: 'over quota' } } })
    await s.upload({ bucket: 'backup', path: 'a.json', fileBase64: b64('{}'), userId: 'u1' })
    await assert.rejects(s.upload({ bucket: 'backup', path: 'b.json', fileBase64: b64('{"long":1}'), userId: 'u1' }), (e) => e.status === 429 && e.message === 'over quota')
    assert.equal(await exists(path.join(root, 'backup/b.json')), false)
    assert.deepEqual(calls[0], { userId: 'u1', bucket: 'backup', path: 'a.json', size: 2, contentType: 'application/json' })
    const s2 = make({ checkQuota: async () => false })
    await rejectsWith(s2.upload({ bucket: 'backup', path: 'a.json', fileBase64: b64('{}') }), 429, 'OV_STORAGE_QUOTA')
  })

  it('createWriteQuota: per-user window by count and bytes; final scoresheets skip the count only', async () => {
    let t = 0
    const q = createWriteQuota({ windowMs: 1000, maxWrites: 2, maxBytes: 100, now: () => t })
    const w = (userId, size = 1, p = 'x.json', bucket = 'backup') => q({ userId, bucket, path: p, size })
    assert.equal(w('a'), true)
    assert.equal(w('a'), true)
    assert.equal(w('a').ok, false)
    assert.equal(w('b'), true)                                                // separate user
    assert.equal(w('a', 1, '2026-10-05/game1_final.json', 'scoresheets'), true) // exempt from the count
    t = 1000
    assert.equal(w('a'), true)                                                // new window
    assert.equal(w('c', 101).ok, false)                                       // bytes
  })

  it('createWriteQuota: exempt uploads still hit the byte budget (no fill-the-disk bypass)', async () => {
    const q = createWriteQuota({ maxWrites: 2, maxBytes: 10, now: () => 0 })
    const final = (i, size) => q({ userId: 'u', bucket: 'scoresheets', path: `2026-10-05/game${i}_final.json`, size })
    assert.equal(final(1, 6), true)
    assert.equal(final(2, 4), true)
    assert.equal(final(3, 1).ok, false)
    // the reviewer's probe: names merely ending in _final.json are ordinary writes
    let ok = 0
    for (let i = 0; i < 20; i++) if (q({ userId: 'v', bucket: 'scoresheets', path: `junk/f${i}_final.json`, size: 100 }) === true) ok++
    assert.equal(ok, 0)
    // separate budgets: backups cannot starve the final scoresheet
    const q2 = createWriteQuota({ maxWrites: 100, maxBytes: 10, exemptMaxBytes: 50, now: () => 0 })
    assert.equal(q2({ userId: 'u', bucket: 'backup', path: 'b.json', size: 10 }), true)
    assert.equal(q2({ userId: 'u', bucket: 'backup', path: 'c.json', size: 1 }).ok, false)
    assert.equal(q2({ userId: 'u', bucket: 'scoresheets', path: '2026-10-05/game1_final.json', size: 50 }), true)
  })

  it('createWriteQuota end to end; refused writes (409, 403) do not spend quota', async () => {
    const s = make({ checkQuota: createWriteQuota({ maxWrites: 1 }) })
    await s.upload({ bucket: 'backup', path: 'a.json', fileBase64: b64('{}'), userId: 'u' })
    await rejectsWith(s.upload({ bucket: 'backup', path: 'b.json', fileBase64: b64('{}'), userId: 'u' }), 429)

    const s2 = make({ checkQuota: createWriteQuota({ maxWrites: 1 }) })
    await s2.upload({ bucket: 'backup', path: 'taken.json', fileBase64: b64('{}'), userId: 'other' })
    await rejectsWith(s2.upload({ bucket: 'backup', path: 'taken.json', fileBase64: b64('{}'), upsert: false, userId: 'u' }), 409)
    await rejectsWith(s2.upload({ bucket: 'backup', path: 'taken.json/x.json', fileBase64: b64('{}'), userId: 'u' }), 409)
    await s2.upload({ bucket: 'backup', path: 'mine.json', fileBase64: b64('{}'), userId: 'u' })
  })

  it("ownerScope 'require': first segment must be the caller's id", async () => {
    const s = make({ ownerScope: 'require' })
    await s.upload({ bucket: 'backup', path: 'u1/a.json', fileBase64: b64('{}'), userId: 'u1' })
    await rejectsWith(s.upload({ bucket: 'backup', path: 'u2/a.json', fileBase64: b64('{}'), userId: 'u1' }), 403, 'OV_STORAGE_FORBIDDEN')
    await rejectsWith(s.upload({ bucket: 'backup', path: 'u1/a.json', fileBase64: b64('{}') }), 403)
    await rejectsWith(s.download({ bucket: 'backup', path: 'u1/a.json', userId: 'u2' }), 403)
    await rejectsWith(s.list({ bucket: 'backup', path: '', userId: 'u1' }), 403)
    assert.equal((await s.list({ bucket: 'backup', path: 'u1', userId: 'u1' })).length, 1)
  })

  it("ownerScope 'prefix': user id is prepended transparently, users are isolated", async () => {
    const s = make({ ownerScope: 'prefix', ownerScopeBuckets: ['backup'] })
    const r = await s.upload({ bucket: 'backup', path: 'backups/x.json', fileBase64: b64('{"u":1}'), userId: 'u1' })
    assert.equal(r.path, 'backups/x.json')
    assert.equal(await exists(path.join(root, 'backup/u1/backups/x.json')), true)
    assert.equal((await s.download({ bucket: 'backup', path: 'backups/x.json', userId: 'u1' })).toString(), '{"u":1}')
    await rejectsWith(s.download({ bucket: 'backup', path: 'backups/x.json', userId: 'u2' }), 404)
    assert.deepEqual((await s.list({ bucket: 'backup', path: 'backups', userId: 'u1' })).map((e) => e.name), ['x.json'])
    assert.deepEqual(await s.list({ bucket: 'backup', path: '', userId: 'u2' }), [])
    await rejectsWith(s.upload({ bucket: 'backup', path: 'x.json', fileBase64: b64('{}'), userId: '../evil' }), 403)
    // scoresheets is not scoped in this configuration
    await s.upload({ bucket: 'scoresheets', path: 'd/game1_final.json', fileBase64: b64('{}'), userId: 'u1' })
    assert.equal(await exists(path.join(root, 'scoresheets/d/game1_final.json')), true)
  })

  it('ownerScope function: may rewrite or deny; its output is re-validated', async () => {
    const seen = []
    const s = make({
      ownerScope: ({ op, userId, bucket, path: p }) => {
        seen.push(op)
        if (p.startsWith('deny')) return null
        if (p.startsWith('evil')) return '../outside/secret.json'
        return `team-${userId}/${p}`
      }
    })
    await s.upload({ bucket: 'backup', path: 'a.json', fileBase64: b64('{}'), userId: 'u1' })
    assert.equal(await exists(path.join(root, 'backup/team-u1/a.json')), true)
    await rejectsWith(s.upload({ bucket: 'backup', path: 'deny.json', fileBase64: b64('{}'), userId: 'u1' }), 403)
    await rejectsWith(s.download({ bucket: 'backup', path: 'evil.json', userId: 'u1' }), 403)
    await s.list({ bucket: 'backup', path: '', userId: 'u1' })
    assert.deepEqual([...new Set(seen)].sort(), ['list', 'read', 'write'])
  })

  it('ownerScope predicate returning true allows the path unchanged (no object named "true")', async () => {
    const s = make({ ownerScope: async () => true })
    const r = await s.upload({ bucket: 'backup', path: 'a/b.json', fileBase64: b64('{"x":1}'), userId: 'u1' })
    assert.equal(r.path, 'a/b.json')
    assert.equal(await exists(path.join(root, 'backup/a/b.json')), true)
    assert.equal(await exists(path.join(root, 'backup/true')), false)
    assert.equal((await s.download({ bucket: 'backup', path: 'a/b.json', userId: 'u1' })).toString(), '{"x":1}')
    assert.deepEqual((await s.list({ bucket: 'backup', path: 'a', userId: 'u1' })).map((e) => e.name), ['b.json'])
  })

  it('ownerScope returning a non-string, non-true value is forbidden', async () => {
    for (const out of [{}, { path: 'a.json' }, 1, 0, '', [], ['a.json'], Symbol('x'), 1n]) {
      const s = make({ ownerScope: () => out })
      await rejectsWith(s.upload({ bucket: 'backup', path: 'a.json', fileBase64: b64('{}'), userId: 'u1' }), 403, 'OV_STORAGE_FORBIDDEN')
      await rejectsWith(s.download({ bucket: 'backup', path: 'a.json', userId: 'u1' }), 403)
    }
    assert.deepEqual(await fs.readdir(root), [SENTINEL_NAME])
  })
})

describe('uploader-only buckets (final scoresheets)', () => {
  beforeEach(async () => makeRoot())
  afterEach(async () => fs.rm(base, { recursive: true, force: true }))
  const sheet = '2026-10-05/game991404_k0123456789abcdef0123456789abcdef_final.json'
  const up = (s, userId, body, p = sheet, extra = {}) =>
    s.upload({ bucket: 'scoresheets', path: p, fileBase64: b64(body), contentType: 'application/json', userId, ...extra })
  const down = async (s, userId, p = sheet) => (await s.download({ bucket: 'scoresheets', path: p, userId })).toString()

  it('only the account that created an object may download or replace it', async () => {
    const s = make({ uploaderReadBuckets: ['scoresheets'] })
    await up(s, 'alice', '{"a":1}')
    assert.equal(await down(s, 'alice'), '{"a":1}')
    await rejectsWith(s.download({ bucket: 'scoresheets', path: sheet, userId: 'mallory' }), 403, 'OV_STORAGE_FORBIDDEN')
    await rejectsWith(s.download({ bucket: 'scoresheets', path: sheet }), 403, 'OV_STORAGE_FORBIDDEN')
    // The owner re-approving (another device, same account) replaces it
    await up(s, 'alice', '{"a":2}')
    assert.equal(await down(s, 'alice'), '{"a":2}')
    // Other buckets are unaffected
    await s.upload({ bucket: 'backup', path: 'x.json', fileBase64: b64('{}'), userId: 'alice' })
    assert.equal((await s.download({ bucket: 'backup', path: 'x.json', userId: 'mallory' })).toString(), '{}')
  })

  it('overwrite by a stranger: refused, the object and its owners stay as they were', async () => {
    const s = make({ uploaderReadBuckets: ['scoresheets'] })
    await up(s, 'alice', '{"real":true}')
    await rejectsWith(up(s, 'mallory', '{"fake":true}'), 403, 'OV_STORAGE_FORBIDDEN')
    // upsert:false does not let a stranger probe for the object either (403, not 409)
    await rejectsWith(up(s, 'mallory', '{}', sheet, { upsert: false }), 403, 'OV_STORAGE_FORBIDDEN')
    await rejectsWith(up(s, 'alice', '{}', sheet, { upsert: false }), 409, 'OV_STORAGE_EXISTS')
    assert.equal(await down(s, 'alice'), '{"real":true}')
    await rejectsWith(s.download({ bucket: 'scoresheets', path: sheet, userId: 'mallory' }), 403, 'OV_STORAGE_FORBIDDEN')
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: sheet }), ['alice'])
  })

  it('pre-squat: a stranger who uploads first owns only their own object, never the scorer\'s', async () => {
    const s = make({ uploaderReadBuckets: ['scoresheets'] })
    // mallory guesses the legacy, key-less name days before the match
    const legacy = '2026-10-05/game991404_final.json'
    await up(s, 'mallory', '{"dummy":true}', legacy)
    // the scorer's path has a random part mallory cannot know: no collision, no lock-out
    await up(s, 'alice', '{"real":true}')
    assert.equal(await down(s, 'alice'), '{"real":true}')
    await rejectsWith(s.download({ bucket: 'scoresheets', path: sheet, userId: 'mallory' }), 403, 'OV_STORAGE_FORBIDDEN')
    // and were alice to write mallory's squatted path, she is refused rather than sharing it
    await rejectsWith(up(s, 'alice', '{"real":true}', legacy), 403, 'OV_STORAGE_FORBIDDEN')
    assert.equal(await down(s, 'mallory', legacy), '{"dummy":true}')
    // listings show each account only its own objects (the random names never leak)
    const names = async (userId) => (await s.list({ bucket: 'scoresheets', path: '2026-10-05', userId })).map((e) => e.name)
    assert.deepEqual(await names('alice'), [path.basename(sheet)])
    assert.deepEqual(await names('mallory'), [path.basename(legacy)])
    assert.deepEqual(await names('eve'), [])
    assert.deepEqual(await names(undefined), [])
    assert.deepEqual((await s.list({ bucket: 'scoresheets', path: '', userId: 'eve' })).map((e) => e.name), ['2026-10-05'])
    const searched = await s.list({ bucket: 'scoresheets', path: '2026-10-05', userId: 'alice', options: { search: 'game991404_' } })
    assert.deepEqual(searched.map((e) => e.name), [path.basename(sheet)])
  })

  it('race: concurrent uploads and downloads never let a stranger read or become an owner', async () => {
    const s = make({ uploaderReadBuckets: ['scoresheets'] })
    await up(s, 'alice', '{"v":0}')
    const ops = []
    for (let i = 1; i <= 20; i++) {
      ops.push(up(s, 'alice', `{"v":${i}}`))
      ops.push(up(s, 'mallory', '{"fake":true}').then(() => 'uploaded', (e) => e.code))
      ops.push(s.download({ bucket: 'scoresheets', path: sheet, userId: 'mallory' }).then((b) => b.toString(), (e) => e.code))
    }
    const results = await Promise.all(ops)
    for (let i = 0; i < results.length; i += 3) {
      assert.equal(results[i + 1], 'OV_STORAGE_FORBIDDEN')
      assert.equal(results[i + 2], 'OV_STORAGE_FORBIDDEN')
    }
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: sheet }), ['alice'])
    assert.notEqual(await down(s, 'alice'), '{"fake":true}')
  })

  it('race: concurrent first uploads by two accounts leave exactly one owner, who reads its own bytes', async () => {
    const s = make({ uploaderReadBuckets: ['scoresheets'] })
    const p = '2026-10-05/game7_k00000000000000000000000000000007_final.json'
    const settled = await Promise.allSettled([up(s, 'alice', '{"by":"alice"}', p), up(s, 'bob', '{"by":"bob"}', p)])
    const winners = ['alice', 'bob'].filter((_, i) => settled[i].status === 'fulfilled')
    assert.equal(winners.length, 1)
    const loser = winners[0] === 'alice' ? 'bob' : 'alice'
    assert.equal(settled[winners[0] === 'alice' ? 1 : 0].reason.code, 'OV_STORAGE_FORBIDDEN')
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: p }), winners)
    assert.equal(await down(s, winners[0], p), `{"by":"${winners[0]}"}`)
    await rejectsWith(s.download({ bucket: 'scoresheets', path: p, userId: loser }), 403, 'OV_STORAGE_FORBIDDEN')
  })

  it('a missing object stays "not found" (404); an object stored before owners were recorded is readable and writable by nobody until an operator grants it', async () => {
    const s = make({ uploaderReadBuckets: ['scoresheets'] })
    await rejectsWith(s.download({ bucket: 'scoresheets', path: sheet, userId: 'alice' }), 404, 'OV_STORAGE_NOT_FOUND')
    const legacy = '2026-10-05/game991404_final.json'
    await fs.mkdir(path.join(root, 'scoresheets', '2026-10-05'), { recursive: true })
    await fs.writeFile(path.join(root, 'scoresheets', legacy), '{"legacy":true}')
    await rejectsWith(s.download({ bucket: 'scoresheets', path: legacy, userId: 'alice' }), 403, 'OV_STORAGE_FORBIDDEN')
    await rejectsWith(up(s, 'mallory', '{}', legacy), 403, 'OV_STORAGE_FORBIDDEN')
    // operator grant (scripts/storage-owner.mjs)
    assert.deepEqual(await s.setOwners({ bucket: 'scoresheets', path: legacy, userIds: ['alice'] }), ['alice'])
    assert.equal(await down(s, 'alice', legacy), '{"legacy":true}')
    assert.deepEqual(await s.setOwners({ bucket: 'scoresheets', path: legacy, userIds: [], mode: 'set' }), [])
    await rejectsWith(s.download({ bucket: 'scoresheets', path: legacy, userId: 'alice' }), 403, 'OV_STORAGE_FORBIDDEN')
    await rejectsWith(s.setOwners({ bucket: 'scoresheets', path: '2026-10-05/nope.json', userIds: ['alice'] }), 404, 'OV_STORAGE_NOT_FOUND')
    await rejectsWith(s.setOwners({ bucket: 'backup', path: legacy, userIds: ['alice'] }), 400)
    await rejectsWith(s.setOwners({ bucket: 'scoresheets', path: legacy, userIds: ['../x'] }), 400)
  })

  it('a stale owner record (object gone) never reaches a later object; sweep() removes it', async () => {
    let t = Date.now()
    const s = make({ uploaderReadBuckets: ['scoresheets'], now: () => t, sweepDirGraceMs: 1000 })
    await up(s, 'mallory', '{"old":true}')
    await fs.unlink(path.join(root, 'scoresheets', sheet))
    // a new object at the same path belongs to its creator alone
    await up(s, 'alice', '{"new":true}')
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: sheet }), ['alice'])
    await rejectsWith(s.download({ bucket: 'scoresheets', path: sheet, userId: 'mallory' }), 403, 'OV_STORAGE_FORBIDDEN')
    // sweep: a record whose object is gone goes (after the grace period), others stay
    const other = '2026-10-06/game1_k11111111111111111111111111111111_final.json'
    await up(s, 'bob', '{}', other)
    await fs.unlink(path.join(root, 'scoresheets', other))
    assert.equal((await s.sweep()).ownerRecordsRemoved, 0) // inside the grace period
    t += 60_000
    assert.equal((await s.sweep()).ownerRecordsRemoved, 1)
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: other }), [])
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: sheet }), ['alice'])
    assert.equal((await fs.readdir(path.join(root, '.owners', 'scoresheets'))).length, 1)
  })

  it('an upload without an account is refused, and owner records stay out of the bucket listing', async () => {
    const s = make({ uploaderReadBuckets: ['scoresheets'] })
    await rejectsWith(s.upload({ bucket: 'scoresheets', path: sheet, fileBase64: b64('{}'), contentType: 'application/json' }), 403, 'OV_STORAGE_FORBIDDEN')
    assert.equal(await exists(path.join(root, 'scoresheets', sheet)), false)
    await up(s, 'u1', '{}')
    assert.deepEqual((await s.list({ bucket: 'scoresheets', path: '', userId: 'u1' })).map((e) => e.name), ['2026-10-05'])
    assert.deepEqual((await s.list({ bucket: 'scoresheets', path: '2026-10-05', userId: 'u1' })).map((e) => e.name), [path.basename(sheet)])
  })

  // lib/scoresheets.js: an account that may write the match the path is of
  // (an OpenBeach name has no secret part, so another scorer could create it first)
  it('adopt (trusted callers only): the caller replaces an object it did not create, and the owners it keeps stay', async () => {
    const s = make({ uploaderReadBuckets: ['scoresheets'] })
    const beach = 'beach/2026-10-05/game7_match_1_abc.pdf'
    await up(s, 'mallory', '{"squatted":true}', beach)
    await up(s, 'alice', '{"real":true}', beach, { adopt: (owners) => owners.filter((o) => o === 'carol') })
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: beach }), ['alice'])
    assert.equal(await down(s, 'alice', beach), '{"real":true}')
    await rejectsWith(s.download({ bucket: 'scoresheets', path: beach, userId: 'mallory' }), 403, 'OV_STORAGE_FORBIDDEN')
    await rejectsWith(up(s, 'mallory', '{"again":true}', beach), 403, 'OV_STORAGE_FORBIDDEN')
    // an owner the caller keeps (another account of the same match) still reads it
    await up(s, 'carol', '{"by":"carol"}', beach, { adopt: (owners) => owners.filter((o) => o === 'alice') })
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: beach }), ['carol', 'alice'])
    assert.equal(await down(s, 'alice', beach), '{"by":"carol"}')
    // an owner's own replace leaves the record as it is; upsert:false still refuses an existing object
    await up(s, 'alice', '{"v":3}', beach, { adopt: () => [] })
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: beach }), ['carol', 'alice'])
    await rejectsWith(up(s, 'dave', '{}', beach, { upsert: false, adopt: () => [] }), 409, 'OV_STORAGE_EXISTS')
    // never from the HTTP body: handle() takes it from the server's context only
    const viaBody = await s.handle('upload', { bucket: 'scoresheets', path: beach, fileBase64: b64('{}'), contentType: 'application/json', adopt: true }, { userId: 'mallory' })
    assert.equal(viaBody.status, 403)
    const viaCtx = await s.handle('upload', { bucket: 'scoresheets', path: beach, fileBase64: b64('{"ctx":1}'), contentType: 'application/json' }, { userId: 'erin', adopt: () => ['alice'] })
    assert.equal(viaCtx.status, 200)
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: beach }), ['erin', 'alice'])
    // an object without owners (stored before owner records, or its uploader's account deleted) stays as it is
    const legacy = '2026-10-05/game991405_k0123456789abcdef0123456789abcdef.pdf'
    await fs.mkdir(path.join(root, 'scoresheets', '2026-10-05'), { recursive: true })
    await fs.writeFile(path.join(root, 'scoresheets', legacy), '%PDF-1.4 approved')
    await rejectsWith(up(s, 'alice', '%PDF-1.4 changed', legacy, { adopt: (owners) => owners }), 403, 'OV_STORAGE_FORBIDDEN')
    assert.equal(await fs.readFile(path.join(root, 'scoresheets', legacy), 'utf8'), '%PDF-1.4 approved')
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: legacy }), [])
  })

  it('handle: the HTTP adapter answers 403 to a non-owner and 200 + not-found for a missing object', async () => {
    const s = make({ uploaderReadBuckets: ['scoresheets'] })
    await s.handle('upload', { bucket: 'scoresheets', path: sheet, fileBase64: b64('{}'), contentType: 'application/json' }, { userId: 'alice' })
    assert.equal((await s.handle('download', { bucket: 'scoresheets', path: sheet }, { userId: 'alice' })).status, 200)
    const other = await s.handle('download', { bucket: 'scoresheets', path: sheet }, { userId: 'mallory' })
    assert.equal(other.status, 403)
    assert.equal(other.body.error.code, 'OV_STORAGE_FORBIDDEN')
    const overwrite = await s.handle('upload', { bucket: 'scoresheets', path: sheet, fileBase64: b64('{}'), contentType: 'application/json' }, { userId: 'mallory' })
    assert.equal(overwrite.status, 403)
    const missing = await s.handle('download', { bucket: 'scoresheets', path: '2026-10-05/game1_final.json' }, { userId: 'alice' })
    assert.deepEqual(missing, { status: 200, body: { data: null, error: { message: 'Object not found', code: 'OV_STORAGE_NOT_FOUND' } } })
  })
})

describe('sweep', () => {
  beforeEach(async () => makeRoot())
  afterEach(async () => fs.rm(base, { recursive: true, force: true }))

  it('deletes old files anywhere in backup/ (backups, logs, stray objects), keeps new ones, never follows symlinks', async () => {
    const now = Date.UTC(2026, 9, 5)
    const s = make({ now: () => now })
    const old = new Date(now - 31 * 24 * 3600 * 1000)
    await s.upload({ bucket: 'backup', path: 'backups/backup_g1/old.json', fileBase64: b64('{}') })
    await s.upload({ bucket: 'backup', path: 'backups/backup_g1/new.json', fileBase64: b64('{}') })
    await s.upload({ bucket: 'backup', path: 'backups/backup_g2/old.json', fileBase64: b64('{}') })
    await s.upload({ bucket: 'backup', path: 'logs/game_1/logs.txt', fileBase64: b64('x') })
    await s.upload({ bucket: 'backup', path: 'stray.json', fileBase64: b64('{"a":1}') })
    await s.upload({ bucket: 'backup', path: 'stray-new.json', fileBase64: b64('{}') })
    for (const p of ['backups/backup_g1/old.json', 'backups/backup_g2/old.json', 'logs/game_1/logs.txt', 'stray.json']) {
      await fs.utimes(path.join(root, 'backup', p), old, old)
    }
    await fs.utimes(path.join(outside, 'secret.json'), old, old)
    await fs.symlink(outside, path.join(root, 'backup/backups/link'))
    await fs.writeFile(path.join(root, TMP_DIR_NAME, 'stale.part'), 'x')
    await fs.utimes(path.join(root, TMP_DIR_NAME, 'stale.part'), old, old)
    // folders last touched long ago are eligible for removal once emptied
    for (const d of ['backups/backup_g1', 'backups/backup_g2']) await fs.utimes(path.join(root, 'backup', d), old, old)

    const r = await s.sweep()
    assert.deepEqual(r, { deletedFiles: 4, deletedBytes: 12, removedDirs: 1, tmpRemoved: 1, ownerRecordsRemoved: 0 })
    assert.equal(await exists(path.join(root, 'backup/backups/backup_g1/new.json')), true)
    assert.equal(await exists(path.join(root, 'backup/backups/backup_g2')), false)
    assert.equal(await exists(path.join(root, 'backup/logs/game_1/logs.txt')), false)
    assert.equal(await exists(path.join(root, 'backup/stray.json')), false)
    assert.equal(await exists(path.join(root, 'backup/stray-new.json')), true)
    assert.equal(await exists(path.join(outside, 'secret.json')), true)
    assert.equal(await exists(path.join(root, 'backup/backups')), true)
  })

  it('a prefix narrows the sweep to it', async () => {
    const now = Date.UTC(2026, 9, 5)
    const s = make({ now: () => now })
    const old = new Date(now - 31 * 24 * 3600 * 1000)
    await s.upload({ bucket: 'backup', path: 'backups/backup_g1/old.json', fileBase64: b64('{}') })
    await s.upload({ bucket: 'backup', path: 'logs/game_1/logs.txt', fileBase64: b64('x') })
    for (const p of ['backups/backup_g1/old.json', 'logs/game_1/logs.txt']) await fs.utimes(path.join(root, 'backup', p), old, old)
    assert.equal((await s.sweep({ prefix: 'backups' })).deletedFiles, 1)
    assert.equal(await exists(path.join(root, 'backup/logs/game_1/logs.txt')), true)
  })

  it('maxAgeMs Infinity (server.js while the host backup is stale) deletes no file but still clears temp files', async () => {
    const now = Date.UTC(2026, 9, 5)
    const s = make({ now: () => now })
    const old = new Date(now - 365 * 24 * 3600 * 1000)
    await s.upload({ bucket: 'backup', path: 'backups/backup_g1/old.json', fileBase64: b64('{}') })
    await fs.utimes(path.join(root, 'backup/backups/backup_g1/old.json'), old, old)
    await fs.writeFile(path.join(root, TMP_DIR_NAME, 'stale.part'), 'x')
    await fs.utimes(path.join(root, TMP_DIR_NAME, 'stale.part'), old, old)
    const r = await s.sweep({ maxAgeMs: Infinity })
    assert.equal(r.deletedFiles, 0)
    assert.equal(r.tmpRemoved, 1)
    assert.equal(await exists(path.join(root, 'backup/backups/backup_g1/old.json')), true)
  })

  it('keeps a freshly created empty folder (an upload may be about to rename into it)', async () => {
    const s = make() // real clock
    await fs.mkdir(path.join(root, 'backup/backups/backup_g7'), { recursive: true })
    const r = await s.sweep()
    assert.equal(r.removedDirs, 0)
    assert.equal(await exists(path.join(root, 'backup/backups/backup_g7')), true)
    // once it is older than the grace period it goes
    const old = new Date(Date.now() - 10 * 60 * 1000)
    await fs.utimes(path.join(root, 'backup/backups/backup_g7'), old, old)
    assert.equal((await s.sweep()).removedDirs, 1)
  })

  it('an upload whose folder is removed before the rename recreates it and succeeds', async () => {
    let removed = false
    const s = make({
      // runs after resolve() created backup/backups/backup_g5 and before the rename
      checkQuota: async () => {
        await fs.rmdir(path.join(root, 'backup/backups/backup_g5'))
        removed = true
        return true
      }
    })
    for (const upsert of [true, false]) {
      removed = false
      const p = `backups/backup_g5/x_${upsert}.json`
      await s.upload({ bucket: 'backup', path: p, fileBase64: b64('{"ok":1}'), upsert })
      assert.equal(removed, true)
      assert.equal((await s.download({ bucket: 'backup', path: p })).toString(), '{"ok":1}')
      await fs.rm(path.join(root, 'backup/backups/backup_g5', `x_${upsert}.json`))
    }
    assert.deepEqual(await fs.readdir(path.join(root, TMP_DIR_NAME)), [])
  })

  it("with the 'prefix' owner scope every account's backups are swept, and the older unprefixed ones", async () => {
    const now = Date.UTC(2026, 9, 5)
    const s = make({ now: () => now, ownerScope: 'prefix', ownerScopeBuckets: ['backup'] })
    const old = new Date(now - 31 * 24 * 3600 * 1000)
    const u1 = '11111111-2222-4333-8444-555555555555'
    const u2 = '66666666-2222-4333-8444-555555555555'
    await s.upload({ bucket: 'backup', path: 'backups/backup_g1/old.json', fileBase64: b64('{}'), userId: u1 })
    await s.upload({ bucket: 'backup', path: 'backups/backup_g1/new.json', fileBase64: b64('{}'), userId: u1 })
    await s.upload({ bucket: 'backup', path: 'backups/backup_g2/old.json', fileBase64: b64('{}'), userId: u2 })
    await s.upload({ bucket: 'backup', path: 'logs/game_1/logs.txt', fileBase64: b64('x'), userId: u2 })
    // a file stored before the scope (no user folder)
    await fs.mkdir(path.join(root, 'backup/backups/legacy'), { recursive: true })
    await fs.writeFile(path.join(root, 'backup/backups/legacy/old.json'), '{}')
    for (const p of [`${u1}/backups/backup_g1/old.json`, `${u2}/backups/backup_g2/old.json`, `${u2}/logs/game_1/logs.txt`, 'backups/legacy/old.json']) {
      await fs.utimes(path.join(root, 'backup', p), old, old)
    }
    const r = await s.sweep()
    assert.equal(r.deletedFiles, 4)
    assert.equal(await exists(path.join(root, `backup/${u1}/backups/backup_g1/new.json`)), true)
    assert.equal(await exists(path.join(root, `backup/${u1}/backups/backup_g1/old.json`)), false)
    assert.equal(await exists(path.join(root, `backup/${u2}/backups/backup_g2/old.json`)), false)
    assert.equal(await exists(path.join(root, `backup/${u2}/logs/game_1/logs.txt`)), false)
    assert.equal(await exists(path.join(root, 'backup/backups/legacy/old.json')), false)
    // the owner still lists and downloads (restore); another account sees nothing
    assert.deepEqual((await s.list({ bucket: 'backup', path: 'backups/backup_g1', userId: u1 })).map((e) => e.name), ['new.json'])
    assert.deepEqual(await s.list({ bucket: 'backup', path: 'backups/backup_g1', userId: u2 }), [])
    await rejectsWith(s.download({ bucket: 'backup', path: 'backups/backup_g1/new.json', userId: u2 }), 404)
  })

  it('missing prefix is a no-op', async () => {
    const s = make()
    assert.deepEqual(await s.sweep(), { deletedFiles: 0, deletedBytes: 0, removedDirs: 0, tmpRemoved: 0, ownerRecordsRemoved: 0 })
  })

  // fe-diagnostics-privacy-1: the uploaded app logs were kept until the account went
  it("the app logs: every account's logs older than 30 days go, the backups stay to their own sweep", async () => {
    const now = Date.UTC(2026, 10, 13)
    const s = make({ now: () => now, ownerScope: 'prefix', ownerScopeBuckets: ['backup'] })
    const old = new Date(now - 31 * 24 * 3600 * 1000)
    const recent = new Date(now - 29 * 24 * 3600 * 1000)
    const u1 = '11111111-2222-4333-8444-555555555555'
    const u2 = '66666666-2222-4333-8444-555555555555'
    await s.upload({ bucket: 'backup', path: 'logs/game_1/logs_a.txt', fileBase64: b64('x'), userId: u1 })
    await s.upload({ bucket: 'backup', path: 'logs/game_1/logs_b.txt', fileBase64: b64('y'), userId: u1 })
    await s.upload({ bucket: 'backup', path: 'logs/general/logs_c.txt', fileBase64: b64('z'), userId: u2 })
    await s.upload({ bucket: 'backup', path: 'backups/backup_g1/old.json', fileBase64: b64('{}'), userId: u2 })
    await fs.mkdir(path.join(root, 'backup/logs/game_2'), { recursive: true })
    await fs.writeFile(path.join(root, 'backup/logs/game_2/legacy.txt'), 'w')
    for (const p of [`${u1}/logs/game_1/logs_a.txt`, `${u2}/logs/general/logs_c.txt`, `${u2}/backups/backup_g1/old.json`, 'logs/game_2/legacy.txt']) {
      await fs.utimes(path.join(root, 'backup', p), old, old)
    }
    await fs.utimes(path.join(root, 'backup', `${u1}/logs/game_1/logs_b.txt`), recent, recent)
    const r = await s.sweepAppLogs()
    assert.equal(r.deletedFiles, 3)
    assert.equal(await exists(path.join(root, `backup/${u1}/logs/game_1/logs_a.txt`)), false)
    assert.equal(await exists(path.join(root, `backup/${u1}/logs/game_1/logs_b.txt`)), true)
    assert.equal(await exists(path.join(root, `backup/${u2}/logs/general/logs_c.txt`)), false)
    assert.equal(await exists(path.join(root, 'backup/logs/game_2/legacy.txt')), false)
    assert.equal(await exists(path.join(root, `backup/${u2}/backups/backup_g1/old.json`)), true)
  })
})

describe('per-account totals and growth alerts', () => {
  beforeEach(async () => makeRoot())
  afterEach(async () => fs.rm(base, { recursive: true, force: true }))
  const U1 = '11111111-2222-4333-8444-555555555555'
  const U2 = '66666666-2222-4333-8444-555555555555'
  const scoped = (opts = {}) => make({ ownerScope: 'prefix', ownerScopeBuckets: ['backup'], ...opts })

  it('one account holds at most maxOwnerBytes of backup/, counted on disk; others are not affected', async () => {
    // a file the account stored before (or before a restart) counts too
    await fs.mkdir(path.join(root, 'backup', U1, 'logs'), { recursive: true })
    await fs.writeFile(path.join(root, 'backup', U1, 'logs', 'early.txt'), 'xxxx')
    const s = scoped({ maxOwnerBytes: { backup: 12 } })
    await s.upload({ bucket: 'backup', path: 'backups/g1/a.json', fileBase64: b64('123456'), userId: U1 })
    await rejectsWith(s.upload({ bucket: 'backup', path: 'backups/g1/b.json', fileBase64: b64('123'), userId: U1 }), 507, 'OV_STORAGE_ACCOUNT_FULL')
    // replacing an object counts the difference only
    await s.upload({ bucket: 'backup', path: 'backups/g1/a.json', fileBase64: b64('12345678'), userId: U1 })
    await rejectsWith(s.upload({ bucket: 'backup', path: 'backups/g1/a.json', fileBase64: b64('123456789'), userId: U1 }), 507, 'OV_STORAGE_ACCOUNT_FULL')
    // another account has its own total
    await s.upload({ bucket: 'backup', path: 'backups/g1/a.json', fileBase64: b64('123456789012'), userId: U2 })
    // removing frees it
    await s.remove({ bucket: 'backup', paths: ['backups/g1/a.json'], userId: U1 })
    await s.upload({ bucket: 'backup', path: 'backups/g1/b.json', fileBase64: b64('12345678'), userId: U1 })
    // the HTTP answer
    const r = await s.handle('upload', { bucket: 'backup', path: 'backups/g1/c.json', fileBase64: b64('1234') }, { userId: U1 })
    assert.equal(r.status, 507)
    assert.equal(r.body.error.code, 'OV_STORAGE_ACCOUNT_FULL')
  })

  it('a sweep frees the total; 0 turns it off; unscoped buckets have none', async () => {
    const now = Date.UTC(2026, 9, 5)
    const s = scoped({ now: () => now, maxOwnerBytes: { backup: 8 } })
    await s.upload({ bucket: 'backup', path: 'backups/g1/a.json', fileBase64: b64('12345678'), userId: U1 })
    await rejectsWith(s.upload({ bucket: 'backup', path: 'backups/g1/b.json', fileBase64: b64('1'), userId: U1 }), 507)
    const old = new Date(now - 31 * 24 * 3600 * 1000)
    await fs.utimes(path.join(root, 'backup', U1, 'backups/g1/a.json'), old, old)
    assert.equal((await s.sweep()).deletedFiles, 1)
    await s.upload({ bucket: 'backup', path: 'backups/g1/b.json', fileBase64: b64('1'), userId: U1 })
    const off = scoped({ maxOwnerBytes: { backup: 0 } })
    await off.upload({ bucket: 'backup', path: 'backups/g2/big.json', fileBase64: b64('x'.repeat(64)), userId: U1 })
    const unscoped = make({ maxOwnerBytes: { backup: 1 } })
    await unscoped.upload({ bucket: 'backup', path: 'backups/g3/big.json', fileBase64: b64('x'.repeat(64)) })
  })

  it('the default total holds 30 days of a club account that scores every weekend; STORAGE_BACKUP_ACCOUNT_MAX_MB sets it', () => {
    // a backup a minute, each the whole match: up to 250 MB for a long
    // five-set match; three matches on each of 8 weekend days
    assert.equal(DEFAULTS.maxOwnerBytes.backup, 6 * GiB)
    assert.ok(DEFAULTS.maxOwnerBytes.backup >= 24 * 250 * 1024 * 1024)
    assert.deepEqual(storageOptionsFromEnv({ STORAGE_BACKUP_ACCOUNT_MAX_MB: '8192' }).maxOwnerBytes, { backup: 8 * GiB })
    assert.deepEqual(storageOptionsFromEnv({ STORAGE_BACKUP_ACCOUNT_MAX_MB: '0' }).maxOwnerBytes, { backup: 0 })
    assert.equal(storageOptionsFromEnv({}).maxOwnerBytes, undefined)
  })

  it('the operator is alerted when a bucket grows fast or an account nears its total', async () => {
    const errors = []
    const s = scoped({ logger: { ...silent, error: (...a) => errors.push(a.join(' ')) }, growthAlertBytes: { backup: 10 }, maxOwnerBytes: { backup: 20 } })
    await s.upload({ bucket: 'backup', path: 'backups/g1/a.json', fileBase64: b64('123456'), userId: U1 })
    assert.equal(errors.length, 0)
    await s.upload({ bucket: 'backup', path: 'backups/g1/b.json', fileBase64: b64('1234567890'), userId: U1 })
    await s.upload({ bucket: 'backup', path: 'backups/g1/c.json', fileBase64: b64('12'), userId: U1 })
    assert.equal(errors.filter((e) => /ALERT backup\/ grew/.test(e)).length, 1, 'once an hour')
    assert.equal(errors.filter((e) => /ALERT account/.test(e)).length, 1, 'once per account')
    const h = await s.health()
    assert.deepEqual(h.alerts, { growthMB: { backup: 0 }, grewFast: ['backup'], accountsNearQuota: 1 })
  })
})

describe('handle (HTTP adapter)', () => {
  beforeEach(async () => makeRoot())
  afterEach(async () => fs.rm(base, { recursive: true, force: true }))

  it('upload / download / list in the apiClient wire format', async () => {
    const s = make()
    const up = await s.handle('upload', { bucket: 'backup', path: 'backups/backup_g1/x.json', fileBase64: b64('{"a":1}'), contentType: 'application/json', upsert: false }, { userId: 'u1' })
    assert.equal(up.status, 200)
    assert.deepEqual(Object.keys(up.body), ['data', 'error'])
    assert.equal(up.body.error, null)
    assert.equal(up.body.data.path, 'backups/backup_g1/x.json')

    const down = await s.handle('download', { bucket: 'backup', path: 'backups/backup_g1/x.json' }, { userId: 'u1' })
    assert.deepEqual(down, { status: 200, body: { data: b64('{"a":1}'), error: null } })

    const ls = await s.handle('list', { bucket: 'backup', path: 'backups/backup_g1', options: { sortBy: { column: 'name', order: 'desc' } } }, { userId: 'u1' })
    assert.equal(ls.status, 200)
    assert.equal(ls.body.data[0].name, 'x.json')
    assert.equal(ls.body.data[0].metadata.size, 7)
    // JSON-serialisable as server.js will send it
    assert.doesNotThrow(() => JSON.stringify(ls.body))
  })

  it('maps errors to {data:null, error:{message,code}} with HTTP status', async () => {
    const s = make()
    // A missing object is a normal answer (no backup / log file yet): 200 + error
    const r1 = await s.handle('download', { bucket: 'backup', path: 'nope.json' })
    assert.deepEqual(r1, { status: 200, body: { data: null, error: { message: 'Object not found', code: 'OV_STORAGE_NOT_FOUND' } } })
    const r2 = await s.handle('upload', { bucket: 'backup', path: '../x.json', fileBase64: '' })
    assert.equal(r2.status, 400)
    assert.equal(r2.body.error.code, 'OV_STORAGE_INVALID_PATH')
    assert.equal((await s.handle('upload', null)).status, 400)
    assert.equal((await s.handle('upload', [])).status, 400)
    assert.equal((await s.handle('move', {})).status, 404)
    assert.equal((await s.handle('remove', {})).status, 400)
  })

  it('signed-url is removed (404)', async () => {
    const r = await make().handle('signed-url', { bucket: 'scoresheets', path: 'x.json' })
    assert.equal(r.status, 404)
    assert.equal(r.body.error.code, 'OV_STORAGE_NO_SIGNED_URL')
  })

  it('unexpected errors become a generic 500 without leaking paths', async () => {
    const s = make({ statfs: plenty, checkQuota: () => { throw new Error(`boom at ${root}`) } })
    const r = await s.handle('upload', { bucket: 'backup', path: 'x.json', fileBase64: b64('{}') })
    assert.equal(r.status, 500)
    assert.equal(r.body.error.message, 'Storage operation failed')
    assert.ok(!JSON.stringify(r.body).includes(root))
  })

  it('error messages never contain filesystem paths', async () => {
    await fs.rm(path.join(root, SENTINEL_NAME))
    const r = await make().handle('upload', { bucket: 'backup', path: 'x.json', fileBase64: b64('{}') })
    assert.equal(r.status, 503)
    assert.ok(!JSON.stringify(r.body).includes(base))
  })
})

describe('remove and delete-account clean-up', () => {
  beforeEach(async () => makeRoot())
  afterEach(async () => fs.rm(base, { recursive: true, force: true }))
  const U1 = '11111111-1111-4111-8111-111111111111'
  const U2 = '22222222-2222-4222-8222-222222222222'
  const sheet = '2026-10-05/game991404_k0123456789abcdef0123456789abcdef_final.json'
  const pdf = '2026-10-05/game991404_k0123456789abcdef0123456789abcdef.pdf'
  const opts = { ownerScope: 'prefix', ownerScopeBuckets: ['backup'], uploaderReadBuckets: ['scoresheets'] }
  const upSheet = (s, userId, p = sheet) =>
    s.upload({ bucket: 'scoresheets', path: p, fileBase64: b64('{"sheet":1}'), contentType: p.endsWith('.pdf') ? 'application/pdf' : 'application/json', userId })
  const upBackup = (s, userId, p) =>
    s.upload({ bucket: 'backup', path: p, fileBase64: b64('{"backup":1}'), contentType: 'application/json', userId })
  const ownerRecords = async (bucket = 'scoresheets') => {
    try { return await fs.readdir(path.join(root, '.owners', bucket)) } catch { return [] }
  }

  it('remove: an owner deletes its scoresheet and the .owners sidecar goes with it', async () => {
    const s = make(opts)
    await upSheet(s, U1)
    await upSheet(s, U1, pdf)
    assert.equal((await ownerRecords()).length, 2)
    // not the owner: 403, nothing removed
    await rejectsWith(s.remove({ bucket: 'scoresheets', paths: [sheet], userId: U2 }), 403, 'OV_STORAGE_FORBIDDEN')
    assert.equal(await exists(path.join(root, 'scoresheets', sheet)), true)
    const r = await s.handle('remove', { bucket: 'scoresheets', paths: [sheet, '2026-10-05/missing.json'] }, { userId: U1 })
    assert.deepEqual(r, { status: 200, body: { data: [{ name: sheet }], error: null } })
    assert.equal(await exists(path.join(root, 'scoresheets', sheet)), false)
    assert.equal((await ownerRecords()).length, 1, 'the sidecar of the removed object is gone, the other stays')
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: pdf }), [U1])
  })

  it('remove: backup objects only inside the caller\'s own folder; no deletes in an unscoped bucket', async () => {
    const s = make(opts)
    await upBackup(s, U1, 'backups/backup_g1/a.json')
    await upBackup(s, U2, 'backups/backup_g1/a.json')
    assert.deepEqual(await s.remove({ bucket: 'backup', paths: ['backups/backup_g1/a.json'], userId: U1 }), [{ name: 'backups/backup_g1/a.json' }])
    assert.equal(await exists(path.join(root, 'backup', U1, 'backups/backup_g1/a.json')), false)
    assert.equal(await exists(path.join(root, 'backup', U2, 'backups/backup_g1/a.json')), true, 'another account\'s object is untouched')
    await rejectsWith(s.remove({ bucket: 'backup', paths: ['../x.json'], userId: U1 }), 400)
    await rejectsWith(s.remove({ bucket: 'backup', paths: [], userId: U1 }), 400)
    await rejectsWith(s.remove({ bucket: 'backup', paths: ['a.json'] }), 403)
    const open = make({ uploaderReadBuckets: [] })
    await rejectsWith(open.remove({ bucket: 'scoresheets', paths: [sheet], userId: U1 }), 403, 'OV_STORAGE_FORBIDDEN')
  })

  it('remove never follows or deletes a symlink', async () => {
    const s = make(opts)
    await fs.mkdir(path.join(root, 'backup', U1), { recursive: true })
    await fs.symlink(path.join(outside, 'secret.json'), path.join(root, 'backup', U1, 'link.json'))
    await rejectsWith(s.remove({ bucket: 'backup', paths: ['link.json'], userId: U1 }), 403)
    assert.equal(await exists(path.join(outside, 'secret.json')), true)
  })

  it('removeTrusted (operator tool): an object, or a folder with all in it, whoever owns them; the owner records go too', async () => {
    const s = make(opts)
    await upSheet(s, U1, '2026-10-06')
    await upSheet(s, U1, `${pdf}/x.json`)
    await upSheet(s, U2, `${pdf}/a/b.json`)
    await upSheet(s, U2, sheet)
    assert.equal((await ownerRecords()).length, 4)
    await fs.symlink(path.join(outside, 'secret.json'), path.join(root, 'scoresheets', pdf, 'a', 'link.json'))
    assert.deepEqual(await s.removeTrusted({ bucket: 'scoresheets', path: '2026-10-06' }), { objectsRemoved: 1, bytesRemoved: 11, foldersRemoved: 0 })
    // the symlink stays (never followed): its folder with it
    assert.deepEqual(await s.removeTrusted({ bucket: 'scoresheets', path: pdf }), { objectsRemoved: 2, bytesRemoved: 22, foldersRemoved: 0 })
    assert.equal(await exists(path.join(outside, 'secret.json')), true)
    await fs.unlink(path.join(root, 'scoresheets', pdf, 'a', 'link.json'))
    assert.deepEqual(await s.removeTrusted({ bucket: 'scoresheets', path: pdf }), { objectsRemoved: 0, bytesRemoved: 0, foldersRemoved: 2 })
    assert.equal(await exists(path.join(root, 'scoresheets', pdf)), false)
    assert.equal(await exists(path.join(root, 'scoresheets', '2026-10-06')), false)
    assert.equal((await ownerRecords()).length, 1, 'only the record of the object left')
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: sheet }), [U2])
    assert.deepEqual(await s.removeTrusted({ bucket: 'scoresheets', path: '2026-10-07' }), { objectsRemoved: 0, bytesRemoved: 0, foldersRemoved: 0 })
    await rejectsWith(s.removeTrusted({ bucket: 'scoresheets', path: '../x' }), 400)
  })

  it('deleteUserData: the account\'s backups and owner entries go; scoresheets stay as unowned records', async () => {
    const s = make(opts)
    await upBackup(s, U1, 'backups/backup_g1/a.json')
    await upBackup(s, U1, 'logs/log_g1.json')
    await upBackup(s, U2, 'backups/backup_g1/a.json')
    await upSheet(s, U1)
    const shared = '2026-10-06/game7_k11111111111111111111111111111111_final.json'
    await upSheet(s, U2, shared)
    await s.setOwners({ bucket: 'scoresheets', path: shared, userIds: [U1] }) // operator grant: two owners
    const other = '2026-10-06/game8_k22222222222222222222222222222222_final.json'
    await upSheet(s, U2, other)

    const r = await s.deleteUserData(U1)
    assert.deepEqual(r, { objectsRemoved: 2, bytesRemoved: 24, foldersRemoved: 4, ownerRecordsUpdated: 1, ownerRecordsRemoved: 1 })
    assert.equal(await exists(path.join(root, 'backup', U1)), false, 'the account\'s backup folder is gone')
    assert.equal(await exists(path.join(root, 'backup', U2, 'backups/backup_g1/a.json')), true)
    // the scoresheet file stays (match record), readable by nobody until an operator grants it
    assert.equal(await exists(path.join(root, 'scoresheets', sheet)), true)
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: sheet }), [])
    await rejectsWith(s.download({ bucket: 'scoresheets', path: sheet, userId: U1 }), 403, 'OV_STORAGE_FORBIDDEN')
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: shared }), [U2])
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: other }), [U2])
    assert.equal((await ownerRecords()).length, 2)
    // idempotent
    assert.deepEqual(await s.deleteUserData(U1), { objectsRemoved: 0, bytesRemoved: 0, foldersRemoved: 0, ownerRecordsUpdated: 0, ownerRecordsRemoved: 0 })
    await rejectsWith(s.deleteUserData('../x'), 400)
  })

  it('deleteUserData keeps scoresheets when every bucket is owner-scoped (STORAGE_OWNER_SCOPE_BUCKETS=all)', async () => {
    const s = make({ ...opts, ownerScopeBuckets: ['backup', 'scoresheets'] })
    await upBackup(s, U1, 'backups/backup_g1/a.json')
    await upSheet(s, U1)
    const onDisk = path.join(root, 'scoresheets', U1, sheet)
    assert.equal(await exists(onDisk), true, 'owner-scoped: the scoresheet sits under the uploader\'s folder')
    const r = await s.deleteUserData(U1)
    assert.equal(r.objectsRemoved, 1, 'only the backup object')
    assert.equal(r.ownerRecordsRemoved, 1)
    assert.equal(await exists(path.join(root, 'backup', U1)), false)
    assert.equal(await exists(onDisk), true, 'the scoresheet (official record) stays')
  })

  it('sweep removes orphaned sidecars (object deleted outside the API), in every bucket', async () => {
    let t = Date.now()
    const s = make({ ...opts, now: () => t, sweepDirGraceMs: 1000 })
    const paths = Array.from({ length: 8 }, (_, i) => `2026-10-0${i + 1}/game${i}_k${String(i).repeat(32)}_final.json`)
    for (const p of paths) await upSheet(s, U1, p)
    await upSheet(s, U1) // keeps its object
    for (const p of paths) await fs.unlink(path.join(root, 'scoresheets', p)) // test clean-up with rm
    // a record left under a bucket that is no longer uploader-only
    await fs.mkdir(path.join(root, '.owners', 'backup'), { recursive: true })
    const crypto = await import('node:crypto')
    const key = `${U1}/gone.json`
    await fs.writeFile(path.join(root, '.owners', 'backup', crypto.createHash('sha256').update(key).digest('hex') + '.json'), JSON.stringify({ key, owners: [U1] }))
    assert.equal((await ownerRecords()).length, 9)
    t += 60_000
    const r = await s.sweep()
    assert.equal(r.ownerRecordsRemoved, 9)
    assert.equal((await ownerRecords()).length, 1)
    assert.deepEqual(await ownerRecords('backup'), [])
    assert.deepEqual(await s.getOwners({ bucket: 'scoresheets', path: sheet }), [U1])
  })
})
