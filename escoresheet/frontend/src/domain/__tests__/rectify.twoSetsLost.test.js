// Two "set lost" corrections on one match: the second counts every played set
// (also those the first set aside), in either order.
import 'fake-indexeddb/auto'
import { describe, it, expect } from 'vitest'
import { db } from '../../db/db'
import { applyCorrectionPlan } from '../../services/corrections/applyCorrectionPlan'
import { eventHistorySettled } from '../../db/eventHistory'
import { planLoseSet, rectifyMoments, planRectificationReversal } from '../rectify'
import { countSetsWon, getMatchWinner } from '../matchEnd'
import { buildMatch, MATCH, HOME_TEAM, AWAY_TEAM, pointsFor } from './fixtures/correctionsMatch'

const settle = async () => { await new Promise(r => setTimeout(r, 20)); await eventHistorySettled() }
const read = async (id) => ({
  match: await db.matches.get(id),
  events: await db.events.where('matchId').equals(id).toArray(),
  sets: (await db.sets.where('matchId').equals(id).toArray()).sort((a, b) => a.index - b.index)
})
const ctxOf = (match, matchId) => ({ match, homeTeam: HOME_TEAM, awayTeam: AWAY_TEAM, mode: 'review', matchId })
const state = (d) => ({ status: d.match.status, won: countSetsWon(d.sets), winner: getMatchWinner(d.sets, 5), notCounted: d.sets.filter(s => s.notCounted).map(s => s.index) })

// away wins sets 1-2, home sets 3-5 (3:2 home); each correction: fault at 17
async function run(order) {
  await db.open()
  await Promise.all(db.tables.map(t => t.clear()))
  const ended = { ...MATCH, status: 'ended' }
  const built = buildMatch({ match: ended, sets: [
    { points: pointsFor(12, 25), finished: true }, { points: pointsFor(20, 25), finished: true },
    { points: pointsFor(25, 20), finished: true }, { points: pointsFor(25, 20), finished: true },
    { points: pointsFor(15, 10), finished: true }] })
  const id = await db.matches.add({ ...ended, id: undefined, test: true })
  for (const s of built.sets) await db.sets.add({ ...s, id: undefined, matchId: id })
  for (const e of built.events) await db.events.add({ ...e, id: undefined, matchId: id })
  const states = []
  for (const [setIndex, team] of order) {
    const d = await read(id)
    const ctx = ctxOf(d.match, id)
    const moment = rectifyMoments(d.events, { setIndex }, ctx).find(m => m.score[team] === 17)
    const p = planLoseSet(d.events, d.sets, { setIndex, team, moment }, ctx)
    expect(p.error).toBeUndefined()
    await applyCorrectionPlan(p, { matchId: id, db, mode: 'review' })
    await settle()
    states.push(state(await read(id)))
  }
  return { states, id }
}

// removes the newest "set lost" (the one of `setIndex`)
async function removeLoseSet(id, setIndex) {
  const d = await read(id)
  const head = d.events.filter(e => e.type === 'rectification' && e.setIndex === setIndex).sort((a, b) => b.seq - a.seq)[0]
  const plan = planRectificationReversal(d.events, head.id, ctxOf(d.match, id))
  expect(plan.error).toBeUndefined()
  await applyCorrectionPlan(plan, { matchId: id, db, mode: 'review' })
  await settle()
  return state(await read(id))
}

const DECIDED_HOME = { status: 'ended', won: { home: 3, away: 2 }, winner: 'home', notCounted: [] }

describe('two "set lost" corrections', () => {
  it('set 3 then set 1: every played set counts, 3:2 home, ended', async () => {
    const { states } = await run([[3, 'home'], [1, 'away']])
    expect(states[0].notCounted).toEqual([4, 5])
    expect(states[1]).toEqual(DECIDED_HOME)
  })

  it('set 3 then set 1, the second removed: back to the first one\'s result', async () => {
    const { states, id } = await run([[3, 'home'], [1, 'away']])
    expect(await removeLoseSet(id, 1)).toEqual(states[0])
  })

  it('set 1 then set 3: the same result', async () => {
    const { states } = await run([[1, 'away'], [3, 'home']])
    expect(states[0].notCounted).toEqual([5])
    expect(states[1]).toEqual(DECIDED_HOME)
  })

})
