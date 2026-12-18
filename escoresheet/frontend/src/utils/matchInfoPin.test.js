import { describe, it, expect } from 'vitest'
import { localDateTimeParts, matchInfoText } from './matchInfoText'

describe('the PIN notice file', () => {
  it('adds the game PIN only when given (the mail to the account never carries it)', () => {
    expect(matchInfoText({ gameN: '5' })).not.toMatch(/Game PIN/)
    // audit L3: the file says it holds the PIN
    expect(matchInfoText({ gameN: '5', pin: 'ab12' })).toMatch(/\nGame PIN: ab12\nThis file contains the game PIN\. Keep it like the PIN itself\.\n$/)
  })

  it('reads the local day and clock of a stored match time', () => {
    const at = new Date(2027, 0, 3, 9, 5).toISOString()
    expect(localDateTimeParts(at)).toEqual({ date: '2027-01-03', time: '09:05' })
    expect(localDateTimeParts(null)).toEqual({ date: '', time: '' })
  })
})
