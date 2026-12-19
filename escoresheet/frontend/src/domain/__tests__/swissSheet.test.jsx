/**
 * Watch and score: Swiss Volley eScoresheets translated to OpenVolley match
 * data, checked against what OUR printed scoresheet draws from it (the sheet
 * model of scoresheet_pdf). The fixtures are the sheets without names
 * (anonymizeSheet): the page's two games in public/watch/, 401078 only as a
 * test fixture; the reader itself is checked
 * against the original PDFs where they are on this machine.
 */
import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import s401089 from '../../../public/watch/401089.json'
import s401100 from '../../../public/watch/401100.json'
import s401078 from './fixtures/swissSheet401078.json'
import { anonymizeSheet, checkSheet, parseSheet, setRallies, setTimeline } from '../swissSheet.js'
import { sheetToMatchData, zurichIso } from '../swissSheetMatch.js'
import { checkBackupShape } from '../../utils/backupManager.js'
import { buildSheetModel } from '../../../scoresheet_pdf/utils/sheetModel'

const SHEETS = { 401089: s401089, 401100: s401100, 401078: s401078 }
const POS = ['I', 'II', 'III', 'IV', 'V', 'VI']

// What the sheet shows for one team in one set, in our sheet model's terms
function expectedSubs (side) {
  return POS.map((p, i) => side.subs.filter(s => s.pos === p).flatMap(s => [
    { playerOut: side.lineup[i], playerIn: s.in, score: s.at.join(':') },
    ...(s.back ? [{ playerOut: s.in, playerIn: side.lineup[i], score: s.back.join(':') }] : [])
  ]))
}
const ours = (subs) => subs.map(col => col.map(({ playerOut, playerIn, score }) => ({ playerOut: Number(playerOut), playerIn: Number(playerIn), score })))
const mergeCols = (a, b = []) => a.map((col, i) => [...col, ...(b[i] || []).filter(x => !col.some(y => y.score === x.score && y.playerIn === x.playerIn))])
const tos = (...lists) => [...new Set(lists.flat().filter(Boolean))]

describe.each(Object.entries(SHEETS))('sheet %s', (game, sheet) => {
  it('holds no person\'s name', () => {
    expect(JSON.stringify(sheet)).not.toMatch(/"name"/)
  })

  it('agrees with itself: rebuilt scores, substitutions and time-outs match RESULTS', () => {
    expect(checkSheet(sheet)).toEqual([])
  })

  it('translates to match data our scoresheet draws the same', () => {
    const data = sheetToMatchData(sheet)
    expect(data.translationProblems).toBeUndefined()
    expect(() => checkBackupShape(data)).not.toThrow()
    const m = buildSheetModel(data, { lfpShown: true })
    expect(m.sheetWarnings).toEqual([])

    for (const set of sheet.sets) {
      const d = m[`set${set.index}Data`]
      const right = set.left === 'A' ? 'B' : 'A'
      const L = set[set.left]
      const R = set[right]
      expect(d.leftLineup.map(Number)).toEqual(L.lineup)
      expect(d.rightLineup.map(Number)).toEqual(R.lineup)
      expect(ours(set.index === 5 ? mergeCols(d.leftSubs, d.leftSubs_After) : d.leftSubs)).toEqual(expectedSubs(L))
      expect(ours(d.rightSubs)).toEqual(expectedSubs(R))
      expect(tos(d.leftTimeouts, d.leftTimeouts_After || [])).toEqual(L.timeouts.map(t => t.join(':')))
      expect(tos(d.rightTimeouts)).toEqual(R.timeouts.map(t => t.join(':')))
      expect(d.leftServiceRounds.map(r => r.points)).toEqual(L.rounds.filter(v => v !== 'X').map(Number))
      expect(d.rightServiceRounds.map(r => r.points)).toEqual(R.rounds.filter(v => v !== 'X').map(Number))
      // their sheet puts the box of the team that received first in position I behind an X
      expect(d.leftServiceRounds[0].position).toBe(L.rounds[0] === 'X' ? 1 : 0)
    }

    const res = sheet.results.sets
    expect(m.setResults.filter(r => r.teamAPoints != null).map(r => [r.teamAPoints, r.teamBPoints, r.teamATimeouts, r.teamBTimeouts, r.teamASubstitutions, r.teamBSubstitutions, r.teamAWon, r.teamBWon, parseInt(r.duration)]))
      .toEqual(res.map(r => [r.A.P, r.B.P, r.A.T, r.B.T, r.A.S, r.B.S, r.A.W, r.B.W, r.minutes]))
    const KIND = { W: 'warning', P: 'penalty', E: 'expulsion', D: 'disqualification' }
    expect(m.sanctionsInBox.map(s => [s.team, s.playerNr, s.type, s.set, s.score]))
      .toEqual(sheet.sanctions.map(s => [s.team, s.who, KIND[s.kind], s.set, s.score.join(':')]))
    // captains and liberos
    for (const [L, players] of [[sheet.homeLetter, data.homePlayers], [sheet.homeLetter === 'A' ? 'B' : 'A', data.awayPlayers]]) {
      expect(players.filter(p => p.isCaptain).map(p => p.number)).toEqual(sheet.teams[L].players.filter(p => p.captain).map(p => p.no))
      expect(players.filter(p => p.libero).map(p => p.number).sort()).toEqual(sheet.teams[L].liberos.map(l => l.no).sort())
      expect(players.every(p => p.lastName === `Player ${p.number}` && !p.firstName)).toBe(true)
    }
  })
})

describe('rallies from service rounds', () => {
  it('serving team scores up to each box, then loses the rally', () => {
    // A serves: loses at 0, B wins 2 then loses, A wins 2 (side-out + 1)...
    const set = { index: 1, first: 'A', A: { rounds: ['0', '2', '3'] }, B: { rounds: ['X', '2', '3'] } }
    expect(setRallies(set).join('')).toBe('BBAABA')
  })

  it('a service turn that goes back is refused', () => {
    expect(() => setRallies({ index: 1, first: 'A', A: { rounds: ['5', '3'] }, B: { rounds: ['X', '1'] } })).toThrow(/goes back/)
  })

  it('a penalty gives the opponent the next point, without a rally', () => {
    const set = { index: 1, first: 'A', left: 'A', A: { lineup: [1, 2, 3, 4, 5, 6], subs: [], timeouts: [], rounds: ['3'] }, B: { lineup: [7, 8, 9, 10, 11, 12], subs: [], timeouts: [], rounds: ['X', '1'] } }
    const sheet = { sanctions: [{ kind: 'P', who: '7', team: 'B', set: 1, score: [0, 1] }] }
    const { steps, problems } = setTimeline(sheet, set)
    expect(problems).toEqual([])
    expect(steps.filter(s => s.kind === 'point').map(s => (s.penalty ? 'p' : '') + s.team).join(' ')).toBe('A pA A B')
  })
})

it('Swiss local time to ISO across the change to winter time', () => {
  expect(zurichIso('2026-11-07', '18.00')).toBe('2026-11-07T17:00:00.000Z')
  expect(zurichIso('2026-10-18', '17.00')).toBe('2026-10-18T15:00:00.000Z')
})

// The reader on the original PDFs (with names): only on the owner's machine
const PDF_DIR = join(homedir(), 'ov-ops', 'watch-and-score', 'pdf')
describe.skipIf(!existsSync(join(PDF_DIR, '401089.pdf')))('reader on the original PDFs', () => {
  it.each(Object.keys(SHEETS))('%s reads to the committed sheet', async (game) => {
    const { readPdf } = await import('../../../scripts/swiss-sheet.mjs')
    const { words, paths } = await readPdf(join(PDF_DIR, `${game}.pdf`))
    const sheet = parseSheet(words, paths)
    const { video, ...sheetOnly } = SHEETS[game]
    expect(anonymizeSheet(sheet)).toEqual(sheetOnly)
  })
})

describe('the real-match view steps', () => {
  it('gives a point the time it is scored, other steps the time their score stood, and a replay its own', async () => {
    const { watchSteps } = await import('../../WatchMatch.jsx')
    const sheet = { ...s401078, video: { event: 0, start: 0, points: s401078.sets.map((_, si) => Array.from({ length: 60 }, (_, i) => si * 1000 + i * 10)), replays: [{ set: 1, after: 2, time: 25 }] } }
    const steps = watchSteps(sheet)
    // the overlay shows a score 11 s after the point
    const points = steps.filter(s => s.kind === 'point')
    expect(points[0].time).toBe(Math.max(0, sheet.video.points[0][1] - 11))
    expect(points[1].time).toBe(sheet.video.points[0][2] - 11)
    const replay = steps.find(s => s.kind === 'replay')
    expect(replay).toMatchObject({ set: 1, after: 2, time: 25, score: points[1].score })
    expect(steps[steps.indexOf(points[1]) + 1]).toBe(replay)
    const to = steps.find(s => s.kind === 'timeout')
    expect(to.time).toBe(Math.floor(steps.indexOf(to) >= 0 ? sheet.video.points[to.set - 1][to.after] : NaN))
    expect(steps.filter(s => s.kind === 'point').length).toBe(s401078.results.sets.reduce((n, r) => n + r.A.P + r.B.P, 0))
  })
})

describe('the real-match view preparation', () => {
  it('names team A as the toss winner and who serves first in set 1', async () => {
    const { render, screen } = await import('@testing-library/react')
    const { default: WatchMatch } = await import('../../WatchMatch.jsx')
    globalThis.fetch = async () => ({ ok: true, json: async () => s401089 })
    render(<WatchMatch lang="en" />)
    // 401089: team A is the away team and serves first in set 1
    expect(await screen.findByText(`Coin toss: ${s401089.away} is team A. The scoresheet does not record the toss, so take team A as its winner. ${s401089.away} serves first in set 1.`)).toBeTruthy()
  })
})

describe('the real-match player', () => {
  it('loads nothing from volleyballarena.tv until the tap', async () => {
    const { render, screen, fireEvent } = await import('@testing-library/react')
    const { default: WatchMatch } = await import('../../WatchMatch.jsx')
    globalThis.fetch = async () => ({ ok: true, json: async () => s401100 })
    const { container } = render(<WatchMatch lang="de" />)
    await screen.findByText(/Auslosung:/)
    expect(container.querySelector('iframe')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Video von volleyballarena\.tv laden/ }))
    expect(container.querySelector('iframe').getAttribute('src')).toBe('https://volleyballarena.tv/event/80102/embed')
  })
})

describe('the real-match game picker', () => {
  it('names the games by their teams and date, matching the sheets', async () => {
    const { WATCH_GAMES } = await import('../../WatchMatch.jsx')
    const sheets = { 401089: s401089, 401100: s401100 }
    for (const g of WATCH_GAMES) {
      const s = sheets[g.game]
      expect(g.teams).toBe(`${s.home} – ${s.away}`)
      expect(g.date).toBe(s.date.split('-').reverse().join('.'))
    }
  })
})
