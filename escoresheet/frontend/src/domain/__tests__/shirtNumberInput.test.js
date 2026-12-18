import { describe, it, expect } from 'vitest'
import { typedShirtNumber, shirtNumberProblem, thinRosterCount } from '../roster'
import { validateSavedRoster } from '../savedTeams'

describe('typed shirt numbers are kept as typed, never rewritten', () => {
  it('whole digits become a number', () => {
    expect(typedShirtNumber('7')).toBe(7)
    expect(typedShirtNumber('')).toBeNull()
  })
  it('anything else stays as typed so the field can say why', () => {
    expect(typedShirtNumber('1.5')).toBe('1.5')
    expect(typedShirtNumber('-1')).toBe('-1')
    expect(typedShirtNumber('abc')).toBe('abc')
    expect(typedShirtNumber('0')).toBe(0)
    expect(typedShirtNumber('100')).toBe(100)
  })
  it('explains the refusal in a reason key', () => {
    expect(shirtNumberProblem('1.5')).toBe('notWhole')
    expect(shirtNumberProblem('-1')).toBe('notWhole')
    expect(shirtNumberProblem('abc')).toBe('notWhole')
    expect(shirtNumberProblem(0)).toBe('range')
    expect(shirtNumberProblem(100)).toBe('range')
    expect(shirtNumberProblem(1)).toBeNull()
    expect(shirtNumberProblem(99)).toBeNull()
    expect(shirtNumberProblem(null)).toBeNull()
  })
})

describe('thinRosterCount', () => {
  it('0 for an empty roster, the numbered count below 6, null when enough', () => {
    expect(thinRosterCount([])).toBe(0)
    expect(thinRosterCount([{ number: 1 }, { number: 2 }])).toBe(2)
    expect(thinRosterCount([1, 2, 3, 4, 5, 6].map(n => ({ number: n })))).toBeNull()
    // liberos do not count toward the six
    expect(thinRosterCount([1, 2, 3, 4, 5].map(n => ({ number: n })).concat([{ number: 9, libero: 'libero1' }]))).toBe(5)
  })
})

describe('a saved roster names a refused shirt number (A5-F7)', () => {
  const player = (number) => ({ number, last_name: 'Alpha', first_name: 'A', active: true })
  const keys = (players) => validateSavedRoster({ players, staff: [] }, { sport: 'indoor' }).map(e => e.key)
  it('1.5, 0, 100 and a duplicate are errors; a plain number is not', () => {
    expect(keys([player('1.5')])).toContain('matchSetup.validation.numberNotWhole')
    expect(keys([player(0)])).toContain('matchSetup.validation.numberRange')
    expect(keys([player(100)])).toContain('matchSetup.validation.numberRange')
    expect(keys([player(7), player(7)])).toContain('savedTeams.errors.duplicateNumber')
    expect(keys([player(7), player('8')])).toEqual([])
  })
})
