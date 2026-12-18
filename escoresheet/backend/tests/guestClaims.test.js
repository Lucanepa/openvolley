// lib/guestClaims.js: the guest handover claims are bounded (chaos test 2026-12-18 F1)
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createGuestClaims } from '../lib/guestClaims.js'

const claim = (address, net, deviceId = 'd') => ({ deviceId, proof: 'p'.repeat(64), address, net })

describe('guestClaims', () => {
  it('keeps one claim per room key, the latest', () => {
    const s = createGuestClaims()
    s.set('k', claim('a', 'n', 'one'))
    s.set('k', claim('a', 'n', 'two'))
    assert.equal(s.size, 1)
    assert.equal(s.get('k').deviceId, 'two')
  })

  it('an address over its share pushes out its own oldest claim, nobody else\'s', () => {
    const s = createGuestClaims({ perAddress: 3, perNet: 100, max: 100 })
    s.set('other', claim('b', 'n2'))
    for (let i = 0; i < 5; i++) s.set(`k${i}`, claim('a', 'n1'))
    assert.equal(s.get('k0'), null)
    assert.equal(s.get('k1'), null)
    assert.ok(s.get('k4'))
    assert.ok(s.get('other'))
    assert.equal(s.size, 4)
  })

  it('a network over its share (many addresses) pushes out its own oldest', () => {
    const s = createGuestClaims({ perAddress: 100, perNet: 4, max: 100 })
    s.set('mine', claim('x', 'home'))
    for (let i = 0; i < 10; i++) s.set(`f${i}`, claim(`a${i}`, 'flood'))
    assert.ok(s.get('mine'))
    assert.equal(s.size, 5)
  })

  it('at the global cap the network holding the most gives way', () => {
    const s = createGuestClaims({ perAddress: 100, perNet: 100, max: 10 })
    s.set('mine', claim('x', 'home'))
    for (let i = 0; i < 30; i++) s.set(`f${i}`, claim(`a${i % 7}`, `flood${i % 2}`))
    assert.equal(s.size, 10)
    assert.ok(s.get('mine'), 'the lone claim stays')
  })

  it('sweep drops the claims whose room the relay no longer holds, and expired ones', () => {
    let t = 0
    const s = createGuestClaims({ keepMs: 1000, now: () => t })
    s.set('held', claim(null, null))
    s.set('gone', claim(null, null))
    s.sweep((k) => k === 'held')
    assert.ok(s.get('held'))
    assert.equal(s.get('gone'), null)
    t = 2000
    assert.equal(s.get('held'), null, 'expired')
    s.set('again', claim(null, null))
    t = 4000
    s.sweep()
    assert.equal(s.size, 0)
  })

  it('a claim of the relay host itself (no address) counts in the total only', () => {
    const s = createGuestClaims({ perAddress: 1, perNet: 1, max: 3 })
    for (let i = 0; i < 5; i++) s.set(`h${i}`, claim(null, null))
    assert.equal(s.size, 3)
  })
})
