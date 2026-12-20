import { describe, it, expect } from 'vitest'
import { parseHandoffHash, takeHandoffFromLocation } from '../managerHandoff'

const TOKEN = 'a'.repeat(43)

describe('the Manager handover hash (utils/managerHandoff.js)', () => {
  it('reads a 43-character token, with or without the #', () => {
    expect(parseHandoffHash(`#handoff=${TOKEN}`)).toBe(TOKEN)
    expect(parseHandoffHash(`handoff=${TOKEN}`)).toBe(TOKEN)
  })

  it('refuses a malformed, short or foreign fragment', () => {
    expect(parseHandoffHash(`#handoff=${'a'.repeat(42)}`)).toBeNull()
    expect(parseHandoffHash(`#handoff=${'a'.repeat(44)}`)).toBeNull()
    expect(parseHandoffHash(`#handoff=${'a'.repeat(42)}!`)).toBeNull()
    expect(parseHandoffHash('#reset?token=x')).toBeNull()
    expect(parseHandoffHash('#profile')).toBeNull()
    expect(parseHandoffHash('')).toBeNull()
  })

  it('takes the token out of the address bar, keeping path and query', () => {
    const win = {
      location: { hash: `#handoff=${TOKEN}`, pathname: '/', search: '?x=1' },
      history: { replaceState: (_s, _t, url) => { win.replaced = url } }
    }
    expect(takeHandoffFromLocation(win)).toBe(TOKEN)
    expect(win.replaced).toBe('/?x=1')
  })

  it('drops a malformed handover fragment too, and returns null', () => {
    const win = {
      location: { hash: '#handoff=short', pathname: '/', search: '' },
      history: { replaceState: (_s, _t, url) => { win.replaced = url } }
    }
    expect(takeHandoffFromLocation(win)).toBeNull()
    expect(win.replaced).toBe('/')
  })

  it('leaves an ordinary tab fragment alone', () => {
    const win = { location: { hash: '#accounts', pathname: '/', search: '' }, history: { replaceState: () => { throw new Error('must not touch') } } }
    expect(takeHandoffFromLocation(win)).toBeNull()
  })
})
