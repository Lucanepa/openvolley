import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

// db/069 (owner 2026-12-19: "Zurich games no, Innerschweiz yes"): the
// Settings tab's Yes / No per region; admins every region, a regional admin
// its own (the server checks it again, backend tests/regionAdmins.e2e)

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, opts) => (typeof opts === 'string' ? opts : key), i18n: { language: 'en' } })
}))
const api = vi.hoisted(() => ({ settings: { get: vi.fn(), setFinalEmail: vi.fn(), sponsorRegions: vi.fn(), setSponsorRegion: vi.fn() } }))
vi.mock('../../lib/accountApi', async (orig) => ({ ...(await orig()), settingsApi: api.settings }))
const ui = vi.hoisted(() => ({ toasts: [] }))
vi.mock('../../ui', async (orig) => {
  const real = await orig()
  return { ...real, toast: { ...real.toast, success: (m) => ui.toasts.push(['ok', m]), error: (m) => ui.toasts.push(['error', m]) } }
})

import SettingsPanel from '../manage/SettingsPanel'
import { manageTabsFor } from '../manage/ManageConsole'
import { accessFromRoles } from '../../lib/access'
import { MANAGER_BRANDS } from '../../managerBrand'

const okRes = (data) => ({ data, error: null, status: 200 })

describe('Settings: Sponsors on clothing per region', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ui.toasts = []
  })

  it('a regional admin gets the Settings tab', () => {
    expect(manageTabsFor(accessFromRoles(['region_admin']), MANAGER_BRANDS.indoor)).toContain('settings')
    expect(manageTabsFor(accessFromRoles(['region_admin']), MANAGER_BRANDS.beach)).not.toContain('settings')
  })

  it('an admin: every region, SVRI yes by default; Yes on Zürich saves it', async () => {
    api.settings.sponsorRegions.mockResolvedValue(okRes({ yes: ['SVRI'], editable: null }))
    api.settings.setSponsorRegion.mockResolvedValue(okRes({ region: 'SVRZ', sponsors_on_clothing: true, yes: ['SVRI', 'SVRZ'] }))
    render(<SettingsPanel finalEmail={false} sponsorRegions />)
    const box = await screen.findByTestId('manage-sponsor-regions')
    expect(within(box).getAllByRole('radiogroup')).toHaveLength(14)
    expect(screen.getByTestId('sponsors-SVRI-yes')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('sponsors-SVRZ-no')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('manage.settings.sponsorsHint')).toBeInTheDocument()
    // the final mail is not this account's: not asked for
    expect(api.settings.get).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('sponsors-SVRZ-yes'))
    await waitFor(() => expect(api.settings.setSponsorRegion).toHaveBeenCalledWith('SVRZ', true))
    await waitFor(() => expect(screen.getByTestId('sponsors-SVRZ-yes')).toHaveAttribute('aria-checked', 'true'))
    expect(ui.toasts).toEqual([['ok', 'manage.settings.sponsorsSaved']])
    // the answer it already has: nothing sent
    fireEvent.click(screen.getByTestId('sponsors-SVRI-yes'))
    expect(api.settings.setSponsorRegion).toHaveBeenCalledTimes(1)
  })

  it('a regional admin: its own regions only; a refusal shows and changes nothing', async () => {
    api.settings.sponsorRegions.mockResolvedValue(okRes({ yes: ['SVRI'], editable: ['SVRBESO'] }))
    api.settings.setSponsorRegion.mockResolvedValue({ data: null, error: { code: 'OV_NOT_YOUR_REGION', message: 'This is not of your region' }, status: 403 })
    render(<SettingsPanel finalEmail={false} sponsorRegions />)
    const box = await screen.findByTestId('manage-sponsor-regions')
    expect(within(box).getAllByRole('radiogroup')).toHaveLength(1)
    expect(screen.queryByTestId('sponsors-SVRZ-yes')).toBeNull()
    fireEvent.click(screen.getByTestId('sponsors-SVRBESO-yes'))
    await waitFor(() => expect(ui.toasts[0]?.[0]).toBe('error'))
    expect(screen.getByTestId('sponsors-SVRBESO-no')).toHaveAttribute('aria-checked', 'true')
  })

  it('the choice shows before the server answers, and a refusal puts the old one back', async () => {
    api.settings.sponsorRegions.mockResolvedValue(okRes({ yes: ['SVRI'], editable: null }))
    let answer
    api.settings.setSponsorRegion.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    render(<SettingsPanel finalEmail={false} sponsorRegions />)
    await screen.findByTestId('manage-sponsor-regions')
    fireEvent.click(screen.getByTestId('sponsors-SVRZ-yes'))
    // still waiting for the server
    expect(screen.getByTestId('sponsors-SVRZ-yes')).toHaveAttribute('aria-checked', 'true')
    expect(ui.toasts).toEqual([])
    answer({ data: null, error: { code: 'OV_NOT_YOUR_REGION', message: 'This is not of your region' }, status: 403 })
    await waitFor(() => expect(screen.getByTestId('sponsors-SVRZ-no')).toHaveAttribute('aria-checked', 'true'))
    expect(ui.toasts[0]?.[0]).toBe('error')
    expect(screen.getByTestId('sponsors-SVRI-yes')).toHaveAttribute('aria-checked', 'true')
  })

  it('a competition manager (no region rights): the final mail only', async () => {
    api.settings.get.mockResolvedValue(okRes({ settings: { send_final_email: false, changed_at: null }, mail: true }))
    render(<SettingsPanel />)
    expect(await screen.findByTestId('final-email-switch')).toBeInTheDocument()
    expect(screen.queryByTestId('manage-sponsor-regions')).toBeNull()
    expect(api.settings.sponsorRegions).not.toHaveBeenCalled()
  })
})
