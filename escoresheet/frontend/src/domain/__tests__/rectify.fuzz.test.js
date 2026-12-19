// Property test of going back in the game (domain/rectify), owner 18.12.2026:
// "find a situation where we need to go back to a certain score (e.g. from
// 14:10 to 14:7) and that everything then gets recalculated".
//
// Random set 2 being played (time-outs, substitutions, libero replacements of
// both teams, one of them for the player at I after a lost rally),
// a random score to go back to and a random answer, checked on every seed:
//  A. the score: the team at fault keeps the points it had at that score, the
//     opponent keeps all of its points and gains point and service (R15.9.2,
//     7.7.2, CB 4.13, Swiss exam Q225/Q98/Q107); both: the score of that moment;
//  B. who serves next is the team that got the point (or the server of that
//     moment for both) on the screen's rule (servingTeamFromLog), never with a
//     libero at I;
//  C. the rebuild is a fixed point (recomputeMatch on the result changes nothing)
//     and no new "check these entries" issue appears;
//  D. Undo's planner takes all of it back: the original log again.
import { describe, it, expect } from 'vitest'
import { buildMatch, MATCH, HOME_TEAM, AWAY_TEAM, pointsFor } from './fixtures/correctionsMatch'
import { rectifyMoments, planRectification, planRectificationReversal, lineupNow } from '../rectify'
import { applyPlanToEvents } from '../manualCorrections'
import { recomputeMatch, matchIssues } from '../recompute'
import { scoreFromPointEvents, servingTeamFromLog } from '../rules'
import { compareBySeq } from '../describe'

const LIVE = { ...MATCH, status: 'live' }
const ctx = { match: LIVE, homeTeam: HOME_TEAM, awayTeam: AWAY_TEAM, matchId: 1, liveSetIndex: 2, now: new Date('2026-10-03T20:00:00Z') }

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// A set 2 under way: up to 24 points each, never a won set
function randomSet(rnd) {
  let h = 0
  let a = 0
  let pts = ''
  const n = 6 + Math.floor(rnd() * 30)
  for (let i = 0; i < n; i++) {
    const team = rnd() < 0.5 ? 'H' : 'A'
    if (team === 'H' && h < 23) { h++; pts += 'H' } else if (a < 23) { a++; pts += 'A' }
  }
  const extras = []
  if (rnd() < 0.6) extras.push({ at: 1 + Math.floor(rnd() * (pts.length - 1)), type: 'timeout', payload: { team: rnd() < 0.5 ? 'home' : 'away' } })
  // home libero #8 in for whoever stands at I after a rally home lost (final
  // human test 18.12.2026: going back across it proposed the libero as server)
  const lost = [...pts].map((c, i) => (c === 'A' ? i + 1 : 0)).filter(Boolean)
  const homeLibero = lost.length && rnd() < 0.5
  if (homeLibero) extras.push({ at: lost[Math.floor(rnd() * lost.length)], type: 'libero_entry', payload: { team: 'home', position: 'I', liberoIn: 8 } })
  // home #7 in for #3 (III, front row at the start: no libero conflict)
  else if (rnd() < 0.6) extras.push({ at: Math.floor(rnd() * pts.length), type: 'substitution', payload: { team: 'home', playerOut: 3, playerIn: 7 } })
  if (rnd() < 0.5) extras.push({ at: 0, type: 'substitution', payload: { team: 'away', playerOut: 13, playerIn: 17 } })
  // away libero #18 in for #15 (V) before the first serve; the rotation takes him out at IV
  if (rnd() < 0.5) extras.push({ at: 0, type: 'libero_entry', payload: { team: 'away', playerOut: 15, liberoIn: 18 } })
  return { pts, extras }
}

const strip = (list) => list.map(({ stateSnapshot, tempKey, manual, ...rest }) => ({ ...rest, payload: rest.payload })).sort(compareBySeq)
const withIds = (list) => list.map((e, i) => (e.id == null || typeof e.id === 'string' ? { ...e, id: 50000 + i } : e))
const sc = (events) => { const s = scoreFromPointEvents(events, 2); return { home: s.homePoints, away: s.awayPoints } }

describe('rectify fuzz: going back, then everything recalculated', () => {
  for (let seed = 1; seed <= 250; seed++) {
    it(`seed ${seed}`, () => {
      const rnd = mulberry32(seed)
      const { pts, extras } = randomSet(rnd)
      const { events } = buildMatch({ match: LIVE, sets: [{ points: pointsFor(25, 20), finished: true }, { points: pts, finished: false, extras }] })
      const moments = rectifyMoments(events, { setIndex: 2 }, ctx)
      const moment = moments[Math.floor(rnd() * moments.length)]
      const cancel = ['home', 'away', 'both'][Math.floor(rnd() * 3)]
      const penaltyTo = cancel === 'both' ? null : (cancel === 'home' ? 'away' : 'home')
      const before = sc(events)
      const p = planRectification(events, { setIndex: 2, moment, cancel, penaltyTo }, ctx)
      if (p.error) {
        // only "nothing to change" may be refused, and never with a penalty point
        expect(p.error).toBe('rectify.error.nothingToChange')
        expect(penaltyTo).toBeNull()
        return
      }
      const after = withIds(applyPlanToEvents(events, p))
      // A
      const want = cancel === 'both'
        ? { ...moment.score }
        : { [cancel]: moment.score[cancel], [penaltyTo]: before[penaltyTo] + 1 }
      expect(sc(after)).toEqual(want)
      // B
      const server = servingTeamFromLog(after, 2, LIVE)
      if (penaltyTo) expect(server).toBe(penaltyTo)
      else expect(server).toBe(servingTeamFromLog(events.filter(e => (e.seq || 0) <= moment.boundarySeq || e.setIndex !== 2), 2, LIVE))
      // nobody serves with a libero at I (no libero-serve rule)
      expect(['8', '18']).not.toContain(String(lineupNow(after, 2, server)?.lineup?.I))
      expect(['8', '18']).not.toContain(String(p.preview.serverNumber))
      // C
      const again = recomputeMatch(after, ctx)
      expect(again.add.length + again.update.length + again.remove.length).toBe(0)
      const known = new Set(matchIssues(events, ctx).map(i => i.sig))
      expect(matchIssues(after, ctx).filter(i => !known.has(i.sig)).map(i => i.text)).toEqual([])
      // D
      const head = after.find(e => e.type === 'rectification')
      const back = planRectificationReversal(after, head.id, ctx)
      expect(back.error).toBeUndefined()
      const restored = applyPlanToEvents(after, back)
      expect(sc(restored)).toEqual(before)
      // the same rows per base seq (the rebuild writes a point's rotation line-up
      // before its automatic libero exit, the scoreboard after it: N.1 / N.2)
      const rowsOf = (list) => strip(list).map(e => `${Math.floor(e.seq)}:${e.type}:${e.payload?.team ?? ''}`).sort()
      expect(rowsOf(restored)).toEqual(rowsOf(events))
      // by meaning: a number or its string (recompute.sameLineup)
      const plain = (l) => JSON.parse(JSON.stringify(l, (k, v) => (typeof v === 'number' ? String(v) : v)))
      for (const team of ['home', 'away']) expect(plain(lineupNow(restored, 2, team))).toEqual(plain(lineupNow(events, 2, team)))
      const again2 = recomputeMatch(restored, ctx)
      expect(again2.add.length + again2.update.length + again2.remove.length).toBe(0)
    })
  }
})
