// A1-F7: Go back across the deciding set's court switch asks for the change back
// as Undo does (explicit question), instead of clearing the flag silently in
// applyCorrectionPlan. Source-level check of the order in applyRectification.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
const sb = readFileSync(resolve(__dirname, '../Scoreboard.jsx'), 'utf8')
const between = (a, b) => { const i = sb.indexOf(a); return sb.slice(i, sb.indexOf(b, i)) }
describe('Go back and the set-5 court switch', () => {
  it('keeps the flag across the plan and asks through afterPointScored (as Undo does)', () => {
    const body = between('const applyRectification = useCallback(', '}, [data?.set, matchId, runAction')
    const restore = body.indexOf('if (switchedBefore) await db.matches.update(matchId, { set5CourtSwitched: true })')
    const apply = body.indexOf('await applyCorrectionPlan(plan')
    const ask = body.indexOf('await afterPointScored(')
    expect(body).toContain('const switchedBefore = !!(await db.matches.get(matchId))?.set5CourtSwitched')
    expect(apply).toBeGreaterThan(-1)
    expect(restore).toBeGreaterThan(apply)
    expect(ask).toBeGreaterThan(restore)
  })
})
