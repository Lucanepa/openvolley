import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, createHash } from 'node:crypto'
import { createPhotoDrops, photoEndpointOf, PHOTO_CAPS, PHOTO_MAX_BYTES, PHOTO_TTL_MS } from '../lib/photoDrops.js'

const make = (over = {}) => {
  const clock = { t: 1_000_000 }
  const drops = createPhotoDrops({ randomBytes, sha256: (x) => createHash('sha256').update(x).digest('hex'), now: () => clock.t, waitMs: 50, ...over })
  return { drops, clock }
}
const picture = Buffer.alloc(5000, 7)
const codeOf = (r) => r.body.code

describe('photo drops', () => {
  it('start, open, send, wait, take: the bytes once, then nothing is left', async () => {
    const { drops } = make()
    const { body: s } = drops.start('ip')
    assert.equal(drops.open('phone', s.token).status, 200)
    const waiting = drops.wait({ watch: s.watch, known: 'pending' })
    assert.equal(drops.beginSend('phone', s.token, picture.length).store(picture).status, 200)
    assert.equal((await waiting).body.state, 'sent')
    assert.equal(codeOf(drops.open('phone', s.token)), 'OV_PHOTO_USED')
    assert.equal(codeOf(drops.beginSend('phone', s.token, 5000).error), 'OV_PHOTO_USED')
    assert.deepEqual(drops.take(s.watch).data, picture)
    assert.equal(codeOf(drops.take(s.watch)), 'OV_PHOTO_NOT_FOUND')
    assert.deepEqual(drops.size(), { live: 0, bytes: 0 })
  })

  it('the QR code\'s token cannot take, the watch secret cannot send', () => {
    const { drops } = make()
    const { body: s } = drops.start('ip')
    drops.beginSend('p', s.token, 5000).store(picture)
    assert.equal(codeOf(drops.take(s.token)), 'OV_PHOTO_NOT_FOUND')
    const { body: s2 } = drops.start('ip')
    assert.equal(codeOf(drops.beginSend('p', s2.watch, 5000).error), 'OV_PHOTO_NOT_FOUND')
  })

  it('ten minutes, then gone, the picture too; a close ends it at once and wakes the wait', async () => {
    const { drops, clock } = make()
    const { body: s } = drops.start('ip')
    drops.beginSend('p', s.token, 5000).store(picture)
    assert.equal(drops.size().bytes, 5000)
    clock.t += PHOTO_TTL_MS
    drops.sweep()
    assert.deepEqual(drops.size(), { live: 0, bytes: 0 })
    const { body: s2 } = drops.start('ip')
    const waiting = drops.wait({ watch: s2.watch, known: 'pending' })
    drops.close(s2.watch)
    assert.equal(codeOf(await waiting), 'OV_PHOTO_NOT_FOUND')
  })

  it('bounds: size, one upload at a time, memory given back after a broken one, links per address', () => {
    const { drops } = make({ caps: { ...PHOTO_CAPS, totalBytes: 8000 } })
    const { body: a } = drops.start('ip')
    const { body: b } = drops.start('ip')
    assert.equal(codeOf(drops.beginSend('p', a.token, PHOTO_MAX_BYTES + 1).error), 'OV_PHOTO_TOO_LARGE')
    assert.equal(codeOf(drops.beginSend('p', a.token, NaN).error), 'OV_PHOTO_BAD_REQUEST')
    const up = drops.beginSend('p', a.token, 5000)
    assert.equal(codeOf(drops.beginSend('p', a.token, 100).error), 'OV_PHOTO_BUSY')
    assert.equal(codeOf(drops.beginSend('p', b.token, 5000).error), 'OV_PHOTO_BUSY')
    up.cancel()
    assert.equal(drops.size().bytes, 0)
    assert.equal(drops.beginSend('p', b.token, 5000).store(picture).status, 200)
    for (let i = 2; i < PHOTO_CAPS.livePerIp; i++) assert.equal(drops.start('ip').status, 201)
    assert.equal(codeOf(drops.start('ip')), 'OV_PHOTO_BUSY')
    assert.equal(drops.start('other').status, 201)
  })

  it('an upload that ends after the link was closed stores nothing', () => {
    const { drops } = make()
    const { body: s } = drops.start('ip')
    const up = drops.beginSend('p', s.token, 5000)
    drops.close(s.watch)
    assert.equal(codeOf(up.store(picture)), 'OV_PHOTO_NOT_FOUND')
    assert.deepEqual(drops.size(), { live: 0, bytes: 0 })
  })

  it('only its own paths', () => {
    assert.equal(photoEndpointOf('/api/photo/send'), 'send')
    assert.equal(photoEndpointOf('/api/photo/constructor'), null)
    assert.equal(photoEndpointOf('/api/photo/send/x'), null)
  })
})
