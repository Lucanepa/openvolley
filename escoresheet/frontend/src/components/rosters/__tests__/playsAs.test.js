// Retest R1 18.12.2026 (A5-F7): while two roster rows share #7 the "plays as"
// list keyed its options by number and React logged two children with key "7"
import { describe, it, expect } from 'vitest'
import { playsAsOptions } from '../playsAs'

describe('playsAsOptions', () => {
  it('gives every option a unique key, a duplicate number included', () => {
    const opts = playsAsOptions([{ number: 7, lastName: 'A' }, { number: 7, lastName: 'B' }, { number: 3 }], (k, d) => d)
    const keys = opts.map(o => o.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(opts.map(o => o.value)).toEqual(['', 'none', '3', '7', '7'])
  })
})
