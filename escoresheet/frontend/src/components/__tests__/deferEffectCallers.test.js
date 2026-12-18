// A1-F2: a caller passed a bare function to deferEffect (the libero sync never
// ran, "effect.run is not a function"). Every caller passes { run }.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
const sb = readFileSync(resolve(__dirname, '../Scoreboard.jsx'), 'utf8')
describe('deferEffect callers', () => {
  it('no caller in Scoreboard.jsx passes a bare function', () => {
    expect(sb.match(/deferEffect\(\(/g) || []).toEqual([])
  })
  it('the libero sync after a re-added rally start is wrapped in { run }', () => {
    expect(sb).toContain('deferEffect({ run: () => h.syncToReferee?.() })')
  })
})
