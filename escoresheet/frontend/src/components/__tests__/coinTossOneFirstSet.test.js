// Chaos monkey s102 (18.12.2026): the coin toss confirmed a second time (the
// guided tour's chapter jump, back from the scoreboard) added a second set-1
// row ("dup set rows 1,1"). The replay is clean with the fix; this guards it.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

describe('coin toss confirm writes set 1 once', () => {
  it('reuses an existing set-1 row and queues no second insert', () => {
    const src = readFileSync(resolve(__dirname, '../CoinToss.jsx'), 'utf8')
    const at = src.indexOf('const existingFirstSet = await db.sets.where(\'matchId\').equals(matchId).and(s => s.index === 1).first()')
    expect(at).toBeGreaterThan(-1)
    const add = src.indexOf('db.sets.add({ matchId, index: 1', at)
    expect(src.slice(at, add)).toContain('existingFirstSet ? existingFirstSet.id :')
    expect(src).toContain('if (!existingFirstSet && !isTest && match?.seed_key) {')
    // no other unguarded set-1 insert in the coin toss
    expect(src.match(/db\.sets\.add\(/g)).toHaveLength(1)
  })
})
