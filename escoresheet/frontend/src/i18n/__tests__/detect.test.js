import { describe, it, expect } from 'vitest'
import { pickLanguage, BASE_LANGS } from '../detect.js'

const all = [...BASE_LANGS, 'de-CH']
const pick = (languages, extra = {}) => pickLanguage({ languages, supported: all, ...extra })

describe('pickLanguage', () => {
  it('walks the browser list in order, first supported base language wins', () => {
    expect(pick(['de-CH', 'en'])).toBe('de')
    expect(pick(['fr'])).toBe('fr')
    expect(pick(['it-IT', 'de'])).toBe('it')
    expect(pick(['pt-BR', 'de-DE'])).toBe('de')
    expect(pick(['en-US', 'de'])).toBe('en')
  })
  it('falls back to English when nothing matches or the list is empty', () => {
    expect(pick(['pt-BR'])).toBe('en')
    expect(pick([])).toBe('en')
    expect(pickLanguage({})).toBe('en')
  })
  it('never picks the Swiss German dialect from the browser', () => {
    expect(pick(['de-CH'])).toBe('de')
    expect(pick(['gsw-CH', 'de-CH'])).toBe('de')
  })
  it('a saved choice wins, de-CH only when saved', () => {
    expect(pick(['fr'], { saved: 'it' })).toBe('it')
    expect(pick(['fr'], { saved: 'de-CH' })).toBe('de-CH')
    expect(pick(['fr'], { saved: 'xx' })).toBe('fr')
  })
  it('?lang= beats the saved choice, only for base languages', () => {
    expect(pick(['fr'], { saved: 'it', search: '?lang=de' })).toBe('de')
    expect(pick(['fr'], { search: '?x=1&lang=IT' })).toBe('it')
    expect(pick(['fr'], { search: '?lang=de-CH' })).toBe('fr')
    expect(pick(['fr'], { search: '?lang=zz' })).toBe('fr')
  })
})
