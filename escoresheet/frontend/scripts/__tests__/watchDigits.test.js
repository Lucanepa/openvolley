import { describe, expect, it } from 'vitest'
import { blobs, readNumber, trainMeans, trackByValue } from '../watchDigits.mjs'

// 5x7 bitmap digits, drawn into a 20 x 10 box (one or two digits)
const FONT = {
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  3: ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100']
}
const W = 20
const draw = (n) => {
  const bits = new Uint8Array(W * 10)
  String(n).split('').forEach((d, k) => FONT[d].forEach((row, y) => row.split('').forEach((c, x) => { if (c === '1') bits[(y + 1) * W + 2 + k * 7 + x] = 1 })))
  return bits
}

describe('reading the overlay numbers by shape', () => {
  const means = trainMeans(Array.from({ length: 40 }, (_, n) => ({ bits: draw(n), value: n })), W)

  it('cuts a number into its digits', () => {
    expect(blobs(draw(7), W)).toHaveLength(1)
    expect(blobs(draw(25), W)).toHaveLength(2)
  })

  it('reads back every number 0-39 it learnt, and others too', () => {
    for (let n = 0; n < 40; n++) expect(readNumber(draw(n), W, means)).toBe(n)
    expect(readNumber(draw(87), W, means)).toBe(87)
    expect(readNumber(new Uint8Array(W * 10), W, means)).toBeNull()
  })
})

describe('trackByValue', () => {
  const states = [0, 1, 2, 3, 4].map(v => ({ set: 1, top: v }))
  // to a second (halving at half-second steps)
  it('times each change to a second, past a misread and a cut-away', async () => {
    // truth: 1 at 31, 2 at 64, 3 at 95, 4 at 122; a misread at 50, hidden 88-94 (the cut)
    const truth = [0, 31, 64, 95, 122]
    const read = async (t) => {
      if (t === 50) return 7
      if (t >= 88 && t < 95) return null
      let v = 0
      truth.forEach((x, i) => { if (x <= t) v = i })
      return v
    }
    const { times } = await trackByValue(states, 'top', read, { from: 0, to: 140, step: 10 })
    expect(times[1]).toBeGreaterThan(30); expect(times[1]).toBeLessThanOrEqual(32)
    expect(times[2]).toBeGreaterThan(63); expect(times[2]).toBeLessThanOrEqual(65)
    // behind the cut: its start
    expect(times[3]).toBeGreaterThan(87); expect(times[3]).toBeLessThanOrEqual(89)
    expect(times[4]).toBeGreaterThan(121); expect(times[4]).toBeLessThanOrEqual(123)
  })
})
