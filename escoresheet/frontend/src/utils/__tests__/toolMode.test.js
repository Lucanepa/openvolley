import { describe, it, expect, beforeEach } from 'vitest'
import { getToolMode, setToolMode, toolModeLocked, impliedToolMode, toolModeForCountry, toolModeFromIp, ipToolModeToApply } from '../toolMode'

describe('toolMode', () => {
  beforeEach(() => localStorage.clear())
  it('is unset until chosen, then remembered', () => {
    expect(getToolMode()).toBeNull()
    setToolMode('global')
    expect(getToolMode()).toBe('global')
    setToolMode('nonsense')
    expect(getToolMode()).toBe('global')
  })
  it('locks while a match is on the device', () => {
    expect(toolModeLocked(null, undefined)).toBe(false)
    expect(toolModeLocked(null, { id: 1 })).toBe(true)
  })
  it('a device that never chose takes the tool of its match', () => {
    expect(impliedToolMode({ global: true, test: true })).toBe('global')
    expect(impliedToolMode({ gameNumber: '1' })).toBe('swiss')
    expect(impliedToolMode({ test: true })).toBeNull()
    expect(impliedToolMode(null)).toBeNull()
  })
})

describe('toolMode from IP', () => {
  const reply = (body, ok = true) => async () => ({ ok, json: async () => body })
  it('maps countries', () => {
    expect(toolModeForCountry('CH')).toBe('swiss')
    expect(toolModeForCountry('LI')).toBe('swiss')
    expect(toolModeForCountry('DE')).toBe('global')
    expect(toolModeForCountry(null)).toBeNull()
  })
  it('reads /api/geo and gives up quietly', async () => {
    expect(await toolModeFromIp('/api/geo', reply({ data: { country: 'CH' } }))).toBe('swiss')
    expect(await toolModeFromIp('/api/geo', reply({ data: { country: 'IT' } }))).toBe('global')
    expect(await toolModeFromIp('/api/geo', reply({ data: { country: null } }))).toBeNull()
    expect(await toolModeFromIp('/api/geo', reply({}, false))).toBeNull()
    expect(await toolModeFromIp('/api/geo', async () => { throw new Error('offline') })).toBeNull()
    expect(await toolModeFromIp(null)).toBeNull()
  })
  it('the IP sets the tool at every start unless a match holds it', () => {
    expect(ipToolModeToApply('global', 'swiss', false)).toBe('global')
    expect(ipToolModeToApply('global', 'swiss', true)).toBeNull()
    expect(ipToolModeToApply('global', null, true)).toBe('global')
    expect(ipToolModeToApply('swiss', 'swiss', false)).toBeNull()
    expect(ipToolModeToApply(null, 'swiss', false)).toBeNull()
  })
})
