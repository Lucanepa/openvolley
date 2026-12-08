import { describe, it, expect } from 'vitest'
import { easterSunday, holidayFor } from '../holidays'

const on = (y, m, d) => holidayFor(new Date(y, m - 1, d))

describe('holidayFor', () => {
  it('Christmas 1.–25. Dec, greeting only on the 25th, off on the 26th', () => {
    expect(on(2026, 12, 1)).toEqual({ theme: 'xmas', greeting: null })
    expect(on(2026, 12, 25)).toEqual({ theme: 'xmas', greeting: 'xmas' })
    expect(on(2026, 12, 26).theme).toBe(null)
  })
  it('New Year 31.12 + 1.1, 1 August, Halloween', () => {
    expect(on(2026, 12, 31)).toEqual({ theme: 'nye', greeting: 'nye' })
    expect(on(2027, 1, 1)).toEqual({ theme: 'nye', greeting: 'newYear' })
    expect(on(2027, 1, 2).theme).toBe(null)
    expect(on(2027, 8, 1).theme).toBe('aug1')
    expect(on(2027, 10, 31).theme).toBe('halloween')
  })
  it('Easter Good Friday to Easter Monday, greeting on Sunday', () => {
    expect(easterSunday(2027)).toEqual(new Date(2027, 2, 28))
    expect(on(2027, 3, 25).theme).toBe(null)
    expect(on(2027, 3, 26)).toEqual({ theme: 'easter', greeting: null })
    expect(on(2027, 3, 28)).toEqual({ theme: 'easter', greeting: 'easter' })
    expect(on(2027, 3, 29).theme).toBe('easter')
    expect(on(2027, 3, 30).theme).toBe(null)
  })
})
