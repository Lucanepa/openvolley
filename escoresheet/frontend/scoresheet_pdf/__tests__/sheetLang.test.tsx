// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import App from '../App_Scoresheet'
import { formatSanctionRemark, REMARKS_CONTINUED } from '../components/FooterSection'
import { generatedRemarks } from '../utils/sheetRemarks'
import { remarksIn, SHEET_WORDS, sheetWord } from '../utils/sheetLang'
import { eventRemark, injurySubstitutionText, exceptionalSubstitutionText, liberoUnableText, liberoRecoveredText, actualStartLine } from '../../src/domain/remarks'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_k: string, d?: unknown) => (typeof d === 'string' ? d : _k) }) }))

const data = () => ({
  match: { id: 1, bestOf: 5, coinTossTeamA: 'home', coinTossConfirmed: true, scheduledAt: '2026-11-16T18:00:00Z', remarks: 'Net repaired in set 2' },
  homeTeam: { name: 'Home' }, awayTeam: { name: 'Away' }, homePlayers: [], awayPlayers: [], sets: [], events: []
})
const heading = () => screen.getByTestId('remarks-text').closest('.border')!.textContent

beforeEach(() => localStorage.clear())
afterEach(cleanup)

describe('the language of the sheet', () => {
  it('opens in English, follows the picker and keeps the choice on this device', () => {
    const { unmount } = render(<App matchData={data()} autoAction="preview" />)
    expect(heading()).toContain('REMARKS')
    fireEvent.click(screen.getByRole('button', { name: 'Deutsch' }))
    expect(heading()).toContain('BEMERKUNGEN')
    expect(heading()).toContain('Net repaired in set 2')
    unmount()
    render(<App matchData={data()} autoAction="preview" />)
    expect(heading()).toContain('BEMERKUNGEN')
  })

  it('the official sheet stays English, without a picker, whatever was chosen', () => {
    localStorage.setItem('scoresheetLang', 'fr')
    for (const props of [{ autoAction: 'getBlob' as const, dataReady: false, onBlob: () => {} }, { onSheetInfo: () => {} }]) {
      const { unmount } = render(<App matchData={data()} {...props} />)
      expect(heading()).toContain('REMARKS')
      expect(screen.queryByTestId('sheet-language')).toBeNull()
      unmount()
    }
  })

  it('an automatic save is English too', () => {
    localStorage.setItem('scoresheetLang', 'it')
    render(<App matchData={data()} autoAction="save" dataReady={false} />)
    expect(heading()).toContain('REMARKS')
  })
})

describe('the words', () => {
  it('every word the components ask for is in the list', () => {
    const dir = join(__dirname, '../components')
    const asked = readdirSync(dir).filter(f => f.endsWith('.tsx')).flatMap(f => [...readFileSync(join(dir, f), 'utf8').matchAll(/\bw\('([^']+)'\)/g)].map(m => m[1]))
    expect(asked.length).toBeGreaterThan(60)
    expect(asked.filter(k => !Object.hasOwn(SHEET_WORDS, k))).toEqual([])
    // asked for by variable: the APPROVAL roles and the id heading
    for (const k of ['1st Referee', '2nd Referee', 'Scorer', 'Assistant Scorer', 'Licence', 'DoB']) expect(sheetWord('de', k)).not.toBe(k)
  })
})

describe('the automatic remarks', () => {
  const at = new Date('2026-11-16T18:28:00Z')
  const point = (team: string, seq: number, forfeitAwarded = false) => ({ type: 'point', setIndex: 1, seq, payload: { team, forfeitAwarded } })
  const forfait = (payload: object) => generatedRemarks({
    sets: [{ index: 1, finished: true, homePoints: 1, awayPoints: 25 }], teamAKey: 'home', bestOf: 5,
    events: [point('home', 1), { type: 'forfait', setIndex: 1, seq: 2, payload: { team: 'home', setIndex: 1, ...payload } }]
  })
  const lines = [
    ...[injurySubstitutionText(4), exceptionalSubstitutionText(4, 7, 'expulsion'), exceptionalSubstitutionText(4, 7, ''), liberoUnableText(2, 'injury'),
      liberoUnableText(2, 'declared'), liberoRecoveredText(2), '#5 re-designated as Libero (replacing #2)', '#4 injured (bench)']
      .map(text => eventRemark({ set: 3, at, team: 'B', teamScore: 15, oppScore: 5, text })),
    actualStartLine(at), actualStartLine(at, 'Bus late' as any), REMARKS_CONTINUED, 'Sanctions (overflow):',
    ...(['warning', 'penalty', 'expulsion', 'disqualification'] as const).flatMap(type => ['5', 'D'].map(playerNr => formatSanctionRemark({ team: 'A', type, playerNr, set: 1, score: '3:4' } as any))),
    ...forfait({ scope: 'set', reason: 'injury' }), ...forfait({ scope: 'match', reason: 'injury', inDefault: false }),
    ...forfait({ scope: 'match', reason: 'noshow', inDefault: true }),
    ...generatedRemarks({ sets: [{ index: 1, finished: true, homePoints: 0, awayPoints: 25 }], teamAKey: 'home', bestOf: 5, events: [{ type: 'forfait', setIndex: 1, seq: 1, payload: { team: 'home', scope: 'match', reason: 'noshow', inDefault: true } }] }),
    ...generatedRemarks({ sets: [{ index: 2, finished: true, homePoints: 50, awayPoints: 48 }], teamAKey: 'home', bestOf: 5, events: [] })
  ]

  it.each(['de', 'fr', 'it'] as const)('every one is translated (%s), no English word or gap left', (lang) => {
    for (const line of lines) {
      const out = remarksIn(lang, line)
      expect(out, line).not.toBe(line)
      expect(out, line).not.toMatch(/undefined|\$\d|\b(incomplete|awarded|default|injury|show|unable)\b/)
      // the numbers are the record: the same, in the same order
      expect(out.match(/\d+/g), line).toEqual(line.match(/\d+/g))
    }
  })

  it('reads as a sentence', () => {
    expect(remarksIn('de', lines[1])).toBe('Satz 3, 19:28, B 15:5, #4 ausnahmsweise ausgewechselt durch #7 (Hinausstellung)')
    expect(remarksIn('de', forfait({ scope: 'set', reason: 'injury' })[0])).toBe('Team A, Satz 1, Stand 1:0: unvollständiges Team (Verletzung). Satz zugesprochen: Team B, 25:1.')
    expect(remarksIn('de', actualStartLine(at, 'Bus late' as any))).toBe('Tatsächlicher Spielbeginn: 19:28 (Bus late)')
  })

  it('typed lines stay as they stand, and English changes nothing', () => {
    const typed = 'Team A protests\nSet 2, 19:43, A 15:12, floor wet\nCorrected after the match: Set 1'
    expect(remarksIn('fr', typed)).toBe(typed)
    expect(remarksIn('en', lines.join('\n'))).toBe(lines.join('\n'))
  })
})
