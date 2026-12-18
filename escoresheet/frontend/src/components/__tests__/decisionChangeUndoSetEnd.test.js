// A1-F1: Undo of a decision change at set point (25:20 -> 24:21 -> 25:20) must
// ask the set end again, and the stored running scores follow the undo / swap.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
const sb = readFileSync(resolve(__dirname, '../Scoreboard.jsx'), 'utf8')
const between = (a, b) => { const i = sb.indexOf(a); return sb.slice(i, sb.indexOf(b, i)) }
describe('undo of a decision change at set point', () => {
  it('the decision branch of undoEventTx checks the set end after the score is back', () => {
    const branch = between("if (lastEvent.type === 'decision_change') {", "// A going back (domain/rectify) is reversed")
    const settle = branch.indexOf('await settleCourtSwitchAfterUndo(')
    const check = branch.indexOf('await afterPointScored({ set: setAfterUndo')
    expect(settle).toBeGreaterThan(-1)
    expect(check).toBeGreaterThan(settle)
    expect(branch).toContain('if (setAfterUndo && !setAfterUndo.finished)')
  })
  it('the undo restamps the running scores of the points after the undone one', () => {
    const branch = between("if (lastEvent.type === 'decision_change') {", "// A going back (domain/rectify) is reversed")
    expect(branch).toContain('restampedRunningScores(await db.events.where')
  })
  it('the swap restamps the running scores after the team edit', () => {
    const swap = between('await db.events.update(lastEvent.id, {\n          payload: {\n            ...lastEvent.payload,\n            team: newTeam', 'Log a decision_change event for the record')
    expect(swap).toContain('restampedRunningScores(await db.events.where')
  })
  it('the afterPointScored dependency is in the undo deps', () => {
    expect(sb).toContain('applyForfeitReversal, afterPointScored, resyncSetScoreFromEvents')
  })
})
