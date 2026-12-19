import { describe, expect, it } from 'vitest'
import { bitDistance, overlayPath, placeSample, trackTimes } from '../watch-times.mjs'
import sheet from '../../src/domain/__tests__/fixtures/swissSheet401078.json'

// A made-up overlay: each number is a distinct 6x6 picture
const pic = (n) => Uint8Array.from({ length: 64 }, (_, i) => (Math.imul(i + 1, Math.imul(n + 7, 2654435761)) >>> 13) & 1)

describe('overlay pictures', () => {
  it('a number differs from another and equals itself', () => {
    expect(bitDistance(pic(3), pic(3))).toBe(0)
    expect(bitDistance(pic(3), pic(4))).toBeGreaterThan(0.25)
  })

  it('with the width, one differing digit of two counts in full', () => {
    // 8 wide: the same left column, a right column two pixels apart
    const a = Uint8Array.from({ length: 64 }, (_, i) => (i % 8 === 1 || i % 8 === 5 ? 1 : 0))
    const b = Uint8Array.from({ length: 64 }, (_, i) => (i % 8 === 1 || i % 8 === 7 ? 1 : 0))
    expect(bitDistance(a, b)).toBeLessThan(0.8)
    expect(bitDistance(a, b, 8)).toBe(1)
  })

  it('a number drawn a pixel off is the same number', () => {
    const a = Uint8Array.from({ length: 64 }, (_, i) => (i % 8 === 2 && i > 8 ? 1 : 0))
    const b = Uint8Array.from({ length: 64 }, (_, i) => (i % 8 === 3 && i > 8 ? 1 : 0))
    expect(bitDistance(a, b, 8)).toBe(0)
  })

  it('a known number pins the state, unknown ones only one step ahead', () => {
    const states = [{ top: 0, bottom: 0 }, { top: 1, bottom: 0 }, { top: 2, bottom: 0 }]
    const tpl = new Map([['top0', [pic(0)]], ['bottom0', [pic(0)]]])
    expect(placeSample(states, 0, { top: pic(0), bottom: pic(0) }, tpl)).toEqual({ k: 0 })
    // 1:0 and 2:0 both unknown: halve the gap
    expect(placeSample(states, 0, { top: pic(1), bottom: pic(0) }, tpl)).toMatchObject({ ambiguous: true })
    tpl.set('top1', [pic(1)])
    expect(placeSample(states, 0, { top: pic(1), bottom: pic(0) }, tpl)).toEqual({ k: 1 })
    expect(placeSample(states, 0, { top: pic(9), bottom: pic(9) }, tpl)).toEqual({ none: true })
  })
})

describe('trackTimes on a simulated replay', () => {
  it('finds every point of a whole match to the second', async () => {
    const states = overlayPath(sheet)
    // the truth: a point every 17-31 s, the overlay hidden in the set breaks
    const truth = [0]
    for (let i = 1; i < states.length; i++) truth.push(truth[i - 1] + (states[i].point === 0 ? 240 : 17 + (i * 7) % 15))
    const read = async (t) => {
      let k = -1
      while (k + 1 < truth.length && truth[k + 1] <= t) k++
      if (k < 0) return null
      if (states[k + 1]?.point === 0 && t > truth[k] + 60) return null
      return { top: pic(states[k].top), bottom: pic(states[k].bottom) }
    }
    const { times } = await trackTimes(states, read, { from: 0, to: truth[truth.length - 1] + 30, step: 10 })
    // a set's 0:0 comes out of a hidden overlay: only the points count
    const off = times.map((t, i) => (states[i].point === 0 ? 0 : t == null ? Infinity : t - truth[i]))
    expect(Math.max(...off.map(Math.abs))).toBeLessThanOrEqual(1)
  })
})

describe('each box on its own', () => {
  it('times every point even when the overlay shows two points in another order', async () => {
    const { boxPath, combineBoxTimes } = await import('../watch-times.mjs')
    // sheet: 0:0 1:0 1:1 2:1; the overlay shows 0:1 before 1:1 (a late click)
    const states = [{ set: 1, top: 0, bottom: 0 }, { set: 1, top: 1, bottom: 0 }, { set: 1, top: 1, bottom: 1 }, { set: 1, top: 2, bottom: 1 }]
    const shown = [[0, 0, 0], [20, 0, 1], [30, 1, 1], [50, 2, 1]]
    const read = async (t) => { const s = [...shown].reverse().find(x => x[0] <= t); return { top: pic(s[1]), bottom: pic(s[2]) } }
    const tp = boxPath(states, 'top')
    const bp = boxPath(states, 'bottom')
    const opts = { from: 0, to: 70, step: 10 }
    const times = combineBoxTimes(states, [tp, (await trackTimes(tp, read, opts)).times], [bp, (await trackTimes(bp, read, opts)).times])
    // 1:0 shown after 1:1: capped by the later state seen first
    expect(times).toEqual([0, 20, 20, 50])
  })
})
