import { describe, it, expect } from 'vitest'
import { parseRosterContent, parseRosterText, playersFromColumns, playersFromLines } from '../parseRosterPdf'
import { importedRosterOf, fieldIssues } from '../../domain/importedRoster'

// Owner 19.12.2026: "do not block an import if no licence or no bdates.
// Import the names." Made-up people and numbers.
const at = (y, cells) => cells.map(([x, str]) => ({ str, x, y, width: str.length * 5, page: 1 }))
const text = (items) => items.map((it) => it.str).join(' ')

describe('rows without a date of birth or a licence are imported', () => {
  it('a shirt-number list where some rows lack the date: every player, noise lines left out', () => {
    const items = [
      ...at(820, [[40, 'Saison'], [80, '2026'], [120, 'Volley'], [170, 'Musterdorf']]),
      ...at(800, [[40, 'Runde'], [80, '3'], [100, 'Volley'], [150, 'Musterdorf'], [300, '01.09.2026']]),
      // a numbered line above the table, its words where the name cells are
      ...at(780, [[40, '2'], [80, 'Damen'], [200, 'Liga']]),
      ...at(760, [[40, 'Nr'], [80, 'Nachname'], [200, 'Vorname'], [330, 'Geburtsdatum']]),
      ...at(740, [[40, '7'], [80, 'Muster'], [200, 'Anna'], [330, '14.03.2008']]),
      ...at(720, [[40, '12'], [80, 'Beispiel'], [200, 'Lea']]),
      ...at(700, [[40, '3'], [80, 'Exemple'], [200, 'Noa'], [226, 'Maria']]),
      // the match's date and time in a numbered line: no player
      ...at(680, [[40, '4'], [80, 'Halle'], [200, 'Nord'], [330, '01.09.2026']]),
      ...at(660, [[40, '5'], [80, 'Spiel'], [200, 'Beginn'], [330, '19:30']]),
      ...at(640, [[40, 'Coach'], [80, 'Hans'], [200, 'Vorbild']])
    ]
    const players = playersFromColumns(items)
    expect(players.map((p) => [p.number, p.lastName, p.firstName, p.dob])).toEqual([
      [7, 'Muster', 'Anna', '14/03/2008'],
      [12, 'Beispiel', 'Lea', ''],
      [3, 'Exemple', 'Noa Maria', '']
    ])
    expect(parseRosterContent(text(items), items).players).toHaveLength(3)
  })

  it('a list with no dates at all: the names by their columns', () => {
    const items = [
      ...at(800, [[40, 'Kader'], [100, 'Damen']]),
      ...at(740, [[40, '1'], [80, 'Muster'], [200, 'Anna']]),
      ...at(720, [[40, '8'], [80, 'Beispiel'], [200, 'Lea']]),
      ...at(700, [[40, '14'], [80, 'von Exemple'], [200, 'Noa']])
    ]
    expect(playersFromColumns(items).map((p) => [p.number, p.lastName, p.firstName, p.dob, p.licence])).toEqual([
      [1, 'Muster', 'Anna', '', undefined],
      [8, 'Beispiel', 'Lea', '', undefined],
      [14, 'von Exemple', 'Noa', '', undefined]
    ])
  })

  it('a single numbered line without a date and no header is no list', () => {
    expect(playersFromColumns(at(740, [[40, '3'], [80, 'Volley'], [200, 'Musterdorf']]))).toEqual([])
  })

  it('an Einsatzliste row without its date: kept with its licence; the club line still left out', () => {
    const items = [
      ...at(760, [[40, 'SV-Nr'], [100, 'Vorname'], [200, 'Name'], [330, 'G'], [360, 'Geburtsdatum'], [450, 'LFP']]),
      ...at(740, [[40, '123456'], [100, 'Sofia'], [200, 'Garcia'], [330, 'F'], [360, '14.03.2008'], [452, 'X']]),
      ...at(720, [[40, '234567'], [100, 'Anna'], [200, 'Muster'], [330, 'F'], [452, 'X']]),
      ...at(700, [[40, '345678'], [100, 'Lea'], [200, 'Exemple'], [330, 'F']]),
      ...at(660, [[40, '987654'], [100, 'VBC'], [200, 'Musterdorf'], [330, 'H1']]),
      ...at(640, [[40, '876543'], [100, 'Volley'], [200, 'Musterdorf']])
    ]
    expect(playersFromColumns(items).map((p) => [p.licence, p.firstName, p.lastName, p.dob, p.isLfp])).toEqual([
      ['123456', 'Sofia', 'Garcia', '14/03/2008', true],
      ['234567', 'Anna', 'Muster', '', true],
      ['345678', 'Lea', 'Exemple', '', false]
    ])
  })

  it('the text patterns: an SV row with its gender but no date is a player; titles and dates alone are not', () => {
    const r = parseRosterText('Einsatzliste VBC Musterdorf H1 Saison 2026 01.09.2026 123456 Marco Muster M 14.03.2004 234567 Luca Beispiel M 345678 Noah Exemple M 07.10 .2001')
    expect(r.players.map((p) => [p.licence, p.firstName, p.lastName, p.dob])).toEqual([
      ['123456', 'Marco', 'Muster', '14/03/2004'],
      ['234567', 'Luca', 'Beispiel', ''],
      ['345678', 'Noah', 'Exemple', '07/10/2001']
    ])
    // a date that is no date of birth still makes no player
    expect(parseRosterText('123456 Marco Muster M 01.09.2026').players).toEqual([])
  })

  it('a player without a licence or a date imports and only asks for the licence (no block)', () => {
    const roster = importedRosterOf({ players: [{ number: 12, firstName: 'Lea', lastName: 'Beispiel', dob: '' }] }, 'pdf')
    expect(roster.players).toHaveLength(1)
    const issues = fieldIssues(roster)
    expect(issues.players[0].licence).toEqual({ level: 'low', reason: 'missingLicence' })
    expect(issues.blocking).toBe(false)
  })
})

// Owner 19.12.2026, "like, anything": any list, a junk row the scorer deletes
// is better than a missing player
const pick = (r) => r.players.map((p) => [p.number, p.licence || '', p.firstName, p.lastName])

describe('any list: one player per line that looks like one', () => {
  it('a plain name list, no numbers: first name first, a last name in capitals or before a comma', () => {
    const r = parseRosterContent(['Damen 2', 'Anna Muster', 'MUSTER Lea', 'Beispiel, Noa Maria', 'Tim von Exemple'].join('\n'))
    expect(pick(r)).toEqual([
      [null, '', 'Anna', 'Muster'], [null, '', 'Lea', 'MUSTER'], [null, '', 'Noa Maria', 'Beispiel'], [null, '', 'Tim', 'von Exemple']
    ])
  })

  it('a numbered list without dates, number first or last; the header orders the names', () => {
    const r = parseRosterContent(['Nr Nachname Vorname', '7 Muster Anna', '12. Beispiel Lea', 'Exemple Noa 3'].join('\n'))
    expect(pick(r)).toEqual([[7, '', 'Anna', 'Muster'], [12, '', 'Lea', 'Beispiel'], [3, '', 'Noa', 'Exemple']])
  })

  it('a list mixing formats: licence, number, date, marks, nothing; never a birth date kept for a dateless row', () => {
    const r = parseRosterContent([
      '123456 Anna Muster F 14.03.2004 X',
      '7 Lea Beispiel C',
      'Noa Exemple',
      '234567 Mia Vorbild',
      '9 Eva Probst 02.07.2007 L'
    ].join('\n'))
    // (the dated shirt row as the text pattern always read it, last name first; the other lines after it)
    expect(pick(r)).toEqual([
      [9, '', 'Probst', 'Eva'],
      [null, '123456', 'Anna', 'Muster'], [7, '', 'Lea', 'Beispiel'], [null, '', 'Noa', 'Exemple'], [null, '234567', 'Mia', 'Vorbild']
    ])
    expect(r.players[1]).toMatchObject({ isLfp: true })
    expect(r.players[2]).toMatchObject({ isCaptain: true, dob: '' })
  })

  it('noise stays out: titles, labels, officials, dates, times, years, club lines, sentences', () => {
    const noise = [
      'Saison 2026', 'Runde 3 Volley Musterdorf 01.09.2026', 'Spiel Beginn 19:30', 'Halle Nord',
      'Coach: Hans Vorbild', 'Coach Hans Vorbild', 'Trainerin Eva Probst', 'VBC Musterdorf H1', 'Volley Musterdorf',
      'Einsatzliste Damen', 'Lista di formazione', 'Seite 1 von 2', 'Anna Muster 01.09.2026', '7 Anna Muster 1999',
      'Vorname Nachname Geburtsdatum', 'Muster', 'Generiert am: 01.12.2026', 'Bitte bis Freitag zurück senden'
    ]
    expect(playersFromLines(noise)).toEqual([])
  })

  it('complete rows read as before: the columns\' and patterns\' players first, no line twice', () => {
    const items = [
      ...at(760, [[40, 'SV-Nr'], [100, 'Vorname'], [200, 'Name'], [330, 'G'], [360, 'Geburtsdatum'], [450, 'LFP']]),
      ...at(740, [[40, '123456'], [100, 'Sofia'], [200, 'Garcia'], [237, 'Lopez'], [330, 'F'], [360, '14.03.2008'], [452, 'X']]),
      ...at(720, [[40, '234567'], [100, 'Anna'], [200, 'Muster'], [330, 'F'], [360, '02.07.2007']]),
      // a line in no column: added after
      ...at(700, [[60, 'Lea Beispiel']])
    ]
    const r = parseRosterContent(text(items), items)
    expect(r.players.map((p) => [p.licence || '', p.firstName, p.lastName, p.dob, p.isLfp])).toEqual([
      ['123456', 'Sofia', 'Garcia Lopez', '14/03/2008', true],
      ['234567', 'Anna', 'Muster', '02/07/2007', false],
      ['', 'Lea', 'Beispiel', '', false]
    ])
  })
})
