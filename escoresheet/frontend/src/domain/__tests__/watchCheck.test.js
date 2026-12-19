import { describe, expect, it } from 'vitest'
import s401089 from '../../../public/watch/401089.json'
import { sheetToMatchData } from '../swissSheetMatch.js'
import { compareWithSheet } from '../watchCheck.js'
import { setTimeline } from '../swissSheet.js'

const clone = (x) => JSON.parse(JSON.stringify(x))
const stepsBefore = (setIndex) => s401089.sets.filter(s => s.index < setIndex).reduce((n, s) => n + setTimeline(s401089, s).steps.length, 0)

describe('the check against the official scoresheet', () => {
  it('finds nothing in the translated match itself', () => {
    expect(compareWithSheet(s401089, sheetToMatchData(s401089))).toBeNull()
  })

  it('names a missed time-out by its step', () => {
    const data = clone(sheetToMatchData(s401089))
    const i = data.events.findIndex(e => e.type === 'timeout' && e.setIndex === 2)
    data.events.splice(i, 1)
    const r = compareWithSheet(s401089, data)
    expect(r).toMatchObject({ set: 2, kind: 'missing', expected: { kind: 'timeout' } })
    const ref = setTimeline(s401089, s401089.sets[1]).steps
    expect(ref[r.step - stepsBefore(2) - 1].kind).toBe('timeout')
  })

  it('names a point given to the wrong team', () => {
    const data = clone(sheetToMatchData(s401089))
    const p = data.events.find(e => e.type === 'point' && e.setIndex === 1)
    p.payload.team = p.payload.team === 'home' ? 'away' : 'home'
    expect(compareWithSheet(s401089, data)).toMatchObject({ set: 1, step: 1, kind: 'point' })
  })

  it('names a wrong starting line-up', () => {
    const data = clone(sheetToMatchData(s401089))
    const l = data.events.find(e => e.type === 'lineup' && e.setIndex === 3 && e.payload.isInitial)
    ;[l.payload.lineup.I, l.payload.lineup.II] = [l.payload.lineup.II, l.payload.lineup.I]
    expect(compareWithSheet(s401089, data)).toMatchObject({ set: 3, kind: 'lineup' })
  })

  it('an extra substitution is said too, and a set never started', () => {
    const data = clone(sheetToMatchData(s401089))
    const sub = data.events.find(e => e.type === 'substitution' && e.setIndex === 1)
    data.events.push({ ...sub, seq: sub.seq + 0.05, payload: { ...sub.payload, playerIn: 99 } })
    expect(compareWithSheet(s401089, data)).toMatchObject({ set: 1, kind: 'extra', got: { kind: 'sub', in: 99 } })
    const short = clone(sheetToMatchData(s401089))
    short.events = short.events.filter(e => e.setIndex !== 5)
    expect(compareWithSheet(s401089, short)).toMatchObject({ set: 5, kind: 'set' })
  })
})

describe('the practice Einsatzliste', () => {
  it('reads back through the Einsatzliste import as shirt numbers and "Player …"', async () => {
    const { practiceRoster, numberWord } = await import('../watchCheck.js')
    const { parseRosterText } = await import('../../utils/parseRosterPdf')
    expect([1, 13, 20, 21, 99].map(numberWord)).toEqual(['One', 'Thirteen', 'Twenty', 'Twentyone', 'Ninetynine'])
    const rows = practiceRoster(s401089, 'A')
    const text = 'Einsatzliste ' + rows.map(r => `${r.no}. ${r.lastName} ${r.firstName} ${r.dob} ${r.libero ? 'L' : r.captain ? 'C' : ''}`).join(' ')
    const read = parseRosterText(text).players
    expect(read.map(p => p.number)).toEqual(rows.map(r => r.no))
    expect(read.every(p => p.lastName === 'Player')).toBe(true)
    expect(rows.find(r => r.libero).no).toBe(20)
    // a date the roster editor does not flag as a placeholder
    const { isJanuaryFirstDob } = await import('../januaryFirstDob.js')
    expect(read.every(p => p.dob && !isJanuaryFirstDob(p.dob))).toBe(true)
  })
})

describe('the check in the Real match view', () => {
  it('reads the picked file and names the step that differs', async () => {
    const { render, screen, fireEvent } = await import('@testing-library/react')
    const { createElement } = await import('react')
    const { default: WatchMatch } = await import('../../WatchMatch.jsx')
    globalThis.fetch = async () => ({ ok: true, json: async () => s401089 })
    const { container } = render(createElement(WatchMatch, { lang: 'en' }))
    await screen.findByText('Check your match')
    const data = clone(sheetToMatchData(s401089))
    data.events = data.events.filter(e => !(e.type === 'timeout' && e.setIndex === 1))
    const input = container.querySelector('input[type=file]')
    fireEvent.change(input, { target: { files: [new File([JSON.stringify(data)], 'm.json', { type: 'application/json' })] } })
    expect(await screen.findByText(/^Step \d+ \(set 1\):$/)).toBeTruthy()
    expect(screen.getByText(/the sheet has Time-out/)).toBeTruthy()
  })
})
