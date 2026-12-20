import { describe, it, expect } from 'vitest'
import { manageTabsFor } from '../ManageConsole'

describe('the Manager tabs of an account', () => {
  it('an account without any manage role sees only its profile', () => {
    expect(manageTabsFor({ roles: [], known: true })).toEqual(['profile'])
    expect(manageTabsFor({ roles: ['referee'], known: true, isPending: false })).toEqual(['profile'])
  })

  it('the profile is the last tab, so an admin keeps the same landing tab', () => {
    const tabs = manageTabsFor({ roles: ['admin'], isAdmin: true, known: true })
    expect(tabs[0]).not.toBe('profile')
    expect(tabs[tabs.length - 1]).toBe('profile')
  })

  it('no access at all: no tabs (the page is still loading)', () => {
    expect(manageTabsFor(null)).toEqual([])
  })
})
