import { describe, it, expect } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { fillSvrzMatchblatt, hasSvrzMatchblatt, matchblattFilename, matchblattValues, swissDate } from '../svrzMatchblatt'


describe('hasSvrzMatchblatt', () => {
  const game = { region: 'SVRZ', championshipType: 'regional', type1: 'championship', league: '3L A' }
  it('SVRZ regional championship and Züri Cup only', () => {
    expect(hasSvrzMatchblatt(game)).toBe(true)
    expect(hasSvrzMatchblatt({ ...game, type1: 'cup', league: 'Züri Cup' })).toBe(true)
    expect(hasSvrzMatchblatt({ ...game, type1: 'cup', league: 'Mobiliar Volley Cup' })).toBe(false)
    expect(hasSvrzMatchblatt({ ...game, championshipType: 'national', league: '1L C' })).toBe(false)
    expect(hasSvrzMatchblatt({ ...game, region: 'SVRA' })).toBe(false)
    expect(hasSvrzMatchblatt({ ...game, region: '' })).toBe(false)
    expect(hasSvrzMatchblatt(null)).toBe(false)
  })
})

describe('matchblattValues', () => {
  it('maps Match setup and schedule fields', () => {
    expect(swissDate('2027-01-16')).toBe('16.01.2027')
    expect(swissDate('5/1/2027')).toBe('05.01.2027')
    const v = matchblattValues({
      league: '3L A', date: '16/01/2027', time: '17:00:00', gameN: 312345, type1: 'cup', championshipType: 'regional', type2: 'women',
      home: 'A', away: 'B', hall: 'Halle', city: 'Zürich', homeRoster: [{ firstName: 'Lea', lastName: 'Muster', isCaptain: true }], ref1: 'R One'
    })
    expect(v).toMatchObject({ datum: '16.01.2027', zeit: '17:00', spielNr: '312345', cup: true, national: false, gender: 'women', halleOrt: 'Halle, Zürich', captainHeim: 'Lea Muster', captainGast: '', sr1: 'R One' })
    expect(matchblattFilename(v)).toBe('Matchblatt_E-Scoring_312345.pdf')
  })
})

describe('fillSvrzMatchblatt', () => {
  it('fills the bundled form: fields, ticks the circles, keeps the rest empty and editable', async () => {
    const values = matchblattValues({
      league: '3L A', date: '2027-01-16', time: '17:00', gameN: '312345', type1: 'championship', championshipType: 'regional', type2: 'men',
      home: 'VBC Ä', away: 'VBC B', hall: 'H', city: 'C', scorer: 'Zoë Ćorić', ref1: 'Łukasz X'
    })
    const form = (await PDFDocument.load(await fillSvrzMatchblatt(values))).getForm()
    const text = (n) => form.getTextField(n).getText() ?? ''
    expect(text('liga')).toBe('3L A')
    expect(text('datum')).toBe('16.01.2027')
    expect(text('mannschaft_heim')).toBe('VBC Ä')
    expect(text('heim')).toBe('VBC Ä')
    expect(text('schreiber')).toBe('Zoë Coric') // ć is not in the form's font
    expect(text('sr1')).toBe('Lukasz X')
    expect(text('satz1_heim')).toBe('')
    expect(text('bemerkungen_1')).toBe('')
    const on = (n) => form.getCheckBox(n).isChecked()
    expect([on('meisterschaft'), on('cup'), on('national'), on('regional'), on('frauen'), on('maenner')]).toEqual([true, false, false, true, false, true])
  })
  it('keeps the form size for a short value and shrinks a long one to fit its box', async () => {
    const values = matchblattValues({ ref1: 'Ann Lee', ref2: 'Maximiliane Vonderwaldhausen-Testowy' })
    const form = (await PDFDocument.load(await fillSvrzMatchblatt(values))).getForm()
    const size = (n) => Number(/([\d.]+)\s+Tf/.exec(form.getTextField(n).acroField.getDefaultAppearance())[1])
    expect(size('sr1')).toBe(10)
    expect(size('sr2')).toBeLessThan(10)
    expect(size('sr2')).toBeGreaterThanOrEqual(6)
  })
})
