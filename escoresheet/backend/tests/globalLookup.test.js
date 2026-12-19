// lib/globalLookup.js: a guest match's backup key found by match number + game PIN (owner 18.12.2026, A5-F1)
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, readdirSync, readFileSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createGlobalLookup, isWrap, normalizeNumber } from '../lib/globalLookup.js'
import { hasWholeDigits } from './helpers/wholeDigits.js'

const KEY = 'AAAAAAAAAAAAAAAAAAAAAA-key1'
const KEY2 = 'BBBBBBBBBBBBBBBBBBBBBB-key2'
const wrap = (tag = 'x') => ({ v: 1, kdf: { alg: 'argon2id', memoryKiB: 32768, iterations: 3, parallelism: 1, salt: 'c2FsdHNhbHRzYWx0c2FsdA==' }, iv: 'aXZpdml2aXZpdml2', ct: Buffer.from(`wrapped-${tag}`).toString('base64') })
const FAST = { scrypt: { N: 1024, r: 8, p: 1, maxmem: 32 * 1024 * 1024 } }

describe('globalLookup', () => {
  let root
  before(() => {
    root = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'ov-lookup-'))
    writeFileSync(join(root, '.ovdata'), '')
  })
  after(() => rmSync(root, { recursive: true, force: true }))

  it('finds the entry with the right number and PIN, and only then', async () => {
    const l = createGlobalLookup({ root, pepper: 'p'.repeat(32), ...FAST })
    assert.equal((await l.save({ number: '990777', key: KEY, pin: '482913', wrap: wrap('a') })).status, 200)
    const hit = await l.find({ number: '990777', pin: '482913' })
    assert.equal(hit.found, true)
    assert.deepEqual(hit.body.data.matches.map((m) => m.wrap.ct), [wrap('a').ct])
    const wrong = await l.find({ number: '990777', pin: '000000' })
    const unknown = await l.find({ number: '123456', pin: '482913' })
    assert.deepEqual(wrong.body, unknown.body, 'a wrong PIN and an unknown number answer the same')
    assert.deepEqual(wrong.body.data.matches, [])
  })

  it('takes an entry only for a key the Global store holds files under (S1-3)', async () => {
    const held = new Set([KEY])
    const l = createGlobalLookup({ root, pepper: 'p'.repeat(32), holds: async (k) => held.has(k), ...FAST })
    const squat = await l.save({ number: '990321', key: KEY2, pin: '111111', wrap: wrap('s') })
    assert.equal(squat.status, 409)
    assert.equal(squat.body.error.code, 'OV_GLOBAL_NO_BACKUP')
    assert.equal(await l.known('990321'), false, 'a refused entry makes no number "known"')
    assert.equal((await l.save({ number: '990321', key: KEY, pin: '111111', wrap: wrap('r') })).status, 200)
    assert.equal(await l.known('990321'), true)
  })

  it('several matches with one number: the PIN decides', async () => {
    const l = createGlobalLookup({ root, pepper: 'p'.repeat(32), ...FAST })
    await l.save({ number: '990001', key: KEY, pin: '111111', wrap: wrap('one') })
    await l.save({ number: '990001', key: KEY2, pin: '222222', wrap: wrap('two') })
    assert.deepEqual((await l.find({ number: '990001', pin: '222222' })).body.data.matches.map((m) => m.wrap.ct), [wrap('two').ct])
  })

  it('stores no PIN, no key and nothing about the match: a verifier and the device\'s wrap', async () => {
    const l = createGlobalLookup({ root, pepper: 'p'.repeat(32), ...FAST })
    await l.save({ number: '990555', key: KEY, pin: '654321', wrap: wrap('s') })
    const files = []
    const walk = (d) => { for (const n of readdirSync(d, { withFileTypes: true })) n.isDirectory() ? walk(join(d, n.name)) : files.push(join(d, n.name)) }
    walk(join(root, 'global-lookup'))
    const all = files.map((f) => readFileSync(f, 'utf8')).join('\n')
    assert.ok(!hasWholeDigits(all, '654321') && !all.includes(KEY) && !hasWholeDigits(all, '990555'))
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(files[0], 'utf8'))).sort(), ['at', 'salt', 'v', 'verifier', 'wrap'])
  })

  it('delete by key; malformed input is refused', async () => {
    const l = createGlobalLookup({ root, pepper: '', maxPerNumber: 2, ...FAST })
    await l.save({ number: '42', key: KEY, pin: '123123', wrap: wrap() })
    await l.save({ number: '42', key: KEY2, pin: '123123', wrap: wrap() })
    assert.equal((await l.save({ number: '42', key: KEY, pin: '123124', wrap: wrap() })).status, 200, 'its own entry is refreshed')
    assert.equal(await l.known('42'), true)
    await l.remove({ number: '42', key: KEY })
    await l.remove({ number: '42', key: KEY2 })
    assert.equal(await l.known('42'), false)
    assert.equal((await l.save({ number: '../x', key: KEY, pin: '123123', wrap: wrap() })).status, 400)
    assert.equal((await l.save({ number: '42', key: KEY, pin: '12345', wrap: wrap() })).status, 400)
    assert.equal((await l.save({ number: '42', key: KEY, pin: '123123', wrap: { ...wrap(), extra: 1 } })).status, 400)
    assert.equal((await l.find({ number: '42', pin: 'abc' })).status, 400)
    assert.equal(isWrap(wrap()), true)
    assert.equal(normalizeNumber(' 990777 '), '990777')
  })

  it('entries untouched for the retention go', async () => {
    let t = Date.now()
    const l = createGlobalLookup({ root, now: () => t, retentionDays: 1, ...FAST })
    await l.save({ number: '7777', key: KEY, pin: '777777', wrap: wrap() })
    const dir = join(root, 'global-lookup')
    for (const d of readdirSync(dir)) for (const f of readdirSync(join(dir, d))) utimesSync(join(dir, d, f), new Date(t - 3 * 86400_000), new Date(t - 3 * 86400_000))
    t += 1000
    assert.ok(await l.sweep() >= 1)
    assert.equal(await l.known('7777'), false)
  })

  // follow-up 18.12: one attacker must not fill a predictable number before the real match registers
  it('one network holds at most 3 entries of a number; a full number gives the real match the place refreshed longest ago', async () => {
    let t = Date.parse('2026-12-18T10:00:00Z')
    const l = createGlobalLookup({ root, now: () => t, maxPerNumber: 4, perNetPerNumber: 3, ...FAST })
    const k = (i) => `FillKeyAAAAAAAAAAAAAAA${String(i).padStart(3, '0')}`
    for (let i = 0; i < 3; i++) assert.equal((await l.save({ number: '1', key: k(i), pin: '111111', wrap: wrap() }, { net: 'evil/24' })).status, 200)
    assert.equal((await l.save({ number: '1', key: k(3), pin: '111111', wrap: wrap() }, { net: 'evil/24' })).status, 429, 'the network share')
    assert.equal((await l.save({ number: '1', key: k(4), pin: '111111', wrap: wrap() }, { net: 'evil2/24' })).status, 200)
    // full (4): the real match arrives and takes the place of the entry refreshed longest ago
    const dir = join(root, 'global-lookup')
    for (const d of readdirSync(dir)) for (const f of readdirSync(join(dir, d))) utimesSync(join(dir, d, f), new Date(t - 60_000), new Date(t - 60_000))
    assert.equal((await l.save({ number: '1', key: KEY, pin: '654321', wrap: wrap('real') }, { net: 'hall/24' })).status, 200)
    assert.equal((await l.find({ number: '1', pin: '654321' })).found, true)
    let n = 0
    for (const d of readdirSync(dir)) n += readdirSync(join(dir, d)).filter((f) => f.endsWith('.json') && readFileSync(join(dir, d, f), 'utf8').length > 0).length
    assert.ok(n >= 4)
  })
})
