import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { compressScoresheetJson } from '../scripts/compress-scoresheet-json.mjs'
import { createStorage, SENTINEL_NAME } from '../lib/storage.js'

test('compress-scoresheet-json: dry run changes nothing; --apply gzips old JSON in place, readable as before', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ov-compress-'))
  try {
    await fs.writeFile(path.join(root, SENTINEL_NAME), '')
    const day = path.join(root, 'scoresheets/2026-10-05')
    await fs.mkdir(day, { recursive: true })
    await fs.mkdir(path.join(root, 'scoresheets/.owners'), { recursive: true })
    const big = JSON.stringify({ events: Array.from({ length: 200 }, (_, i) => ({ seq: i, stateSnapshot: { x: 'y'.repeat(100) } })) })
    await fs.writeFile(path.join(day, 'game1_k1.json'), big)
    await fs.writeFile(path.join(day, 'game1_k1.pdf'), '%PDF-1.4 not touched')
    await fs.writeFile(path.join(root, 'scoresheets/.owners/abc.json'), big)
    const old = new Date('2026-10-05T12:00:00Z')
    await fs.utimes(path.join(day, 'game1_k1.json'), old, old)

    const dry = await compressScoresheetJson(root, { log: () => {} })
    assert.equal(dry.files, 1)
    assert.equal(await fs.readFile(path.join(day, 'game1_k1.json'), 'utf8'), big)

    const done = await compressScoresheetJson(root, { apply: true, log: () => {} })
    assert.ok(done.after * 10 < done.before)
    const disk = await fs.readFile(path.join(day, 'game1_k1.json'))
    assert.deepEqual([...disk.subarray(0, 2)], [0x1f, 0x8b])
    assert.equal((await fs.stat(path.join(day, 'game1_k1.json'))).mtime.getTime(), old.getTime())
    assert.equal(await fs.readFile(path.join(day, 'game1_k1.pdf'), 'utf8'), '%PDF-1.4 not touched')
    assert.equal(await fs.readFile(path.join(root, 'scoresheets/.owners/abc.json'), 'utf8'), big)
    assert.deepEqual(await fs.readdir(day), ['game1_k1.json', 'game1_k1.pdf'])

    const storage = createStorage({ root, statfs: async () => ({ bavail: 1e9, bsize: 4096 }), logger: { info () {}, warn () {}, error () {} } })
    assert.equal((await storage.readTrusted({ bucket: 'scoresheets', path: '2026-10-05/game1_k1.json' })).toString(), big)
    assert.equal((await compressScoresheetJson(root, { log: () => {} })).files, 0) // a second run finds nothing
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
