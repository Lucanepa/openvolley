import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

// The referee names the match by its NUMBER, then its PIN (owner 18.12.2026,
// D1/D2: a lookup that names no match is off; a guest match is in no list).
// 2026-11 audit (fe-secondary-apps-1) still holds: a PIN is never checked
// against every match, so another hall's match never opens.

const SEED = 'match_1791223004296_f0und1'

const sync = vi.hoisted(() => ({
  getMatchData: vi.fn(),
  validatePin: vi.fn(),
  validatePinSupabase: vi.fn(),
  listAvailableMatches: vi.fn(),
  listAvailableMatchesSupabase: vi.fn(),
  getRelayServerStatus: vi.fn(),
  setRelayDevice: vi.fn()
}))

vi.mock('../utils/serverDataSync', async (importOriginal) => ({ ...(await importOriginal()), ...sync }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key), i18n: { language: 'en' } })
}))
vi.mock('../components/Referee', () => ({
  default: ({ matchId }) => <div data-testid="dashboard">{String(matchId)}</div>
}))
vi.mock('../components/UpdateBanner', () => ({ default: () => null }))
vi.mock('../components/DashboardHeader', () => ({ default: () => null }))
vi.mock('../components/ServerConnectionScreen', () => ({ default: () => <div>server screen</div> }))
vi.mock('../db/db', () => ({ db: { matches: { count: vi.fn().mockResolvedValue(0) } } }))
vi.mock('../utils/backendConfig', async (importOriginal) => ({ ...(await importOriginal()), isServedFromLocalServer: () => true }))

import RefereeApp from '../RefereeApp'

describe('referee entry: match number, then PIN', () => {
  beforeEach(() => {
    cleanup()
    localStorage.clear(); sessionStorage.clear()
    for (const fn of Object.values(sync)) fn.mockReset()
    // neither list answers: the number + PIN form shows
    sync.listAvailableMatchesSupabase.mockResolvedValue({ success: false, matches: [] })
    sync.listAvailableMatches.mockResolvedValue({ success: false, matches: [] })
    sync.getRelayServerStatus.mockResolvedValue({ running: true })
    sync.validatePinSupabase.mockResolvedValue({ success: false, error: 'Invalid PIN code', status: 404 })
    sync.validatePin.mockResolvedValue({ success: true, match: { id: SEED, gameNumber: 801, homeTeam: 'Home VC', awayTeam: 'Away VC', refereeConnectionEnabled: true, status: 'live' } })
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    localStorage.clear(); sessionStorage.clear()
  })

  const type = async (number, pin) => {
    const n = await screen.findByLabelText('refereeDashboard.step1Number')
    fireEvent.change(n, { target: { value: number } })
    fireEvent.change(screen.getByLabelText('refereeDashboard.connectionPin'), { target: { value: pin } })
    fireEvent.click(screen.getByRole('button', { name: 'refereeDashboard.enter' }))
  }

  it('no number: asked for it, no PIN checked', async () => {
    render(<RefereeApp />)
    await type('', '786270')
    expect(await screen.findByText('refereeDashboard.errors.enterNumber')).toBeTruthy()
    expect(sync.validatePinSupabase).not.toHaveBeenCalled()
    expect(sync.validatePin).not.toHaveBeenCalled()
  })

  it('number + PIN opens the match; both checks are told the number', async () => {
    render(<RefereeApp />)
    await type('801', '786270')
    expect((await screen.findByTestId('dashboard')).textContent).toBe(SEED)
    expect(sync.validatePinSupabase).toHaveBeenCalledWith('786270', 'referee', { gameNumber: '801' })
    expect(sync.validatePin).toHaveBeenCalledWith('786270', 'referee', { gameNumber: '801' })
    expect(sessionStorage.getItem('refereeMatchId')).toBe(SEED)
  })

  it('a wrong PIN says where the referee PIN is; the same words for any wrong PIN', async () => {
    sync.validatePin.mockRejectedValue(Object.assign(new Error('No match'), { status: 404 }))
    render(<RefereeApp />)
    await type('801', '111111')
    expect(await screen.findByText('refereeDashboard.errors.wrongPinHint')).toBeTruthy()
    expect(screen.queryByTestId('dashboard')).toBeNull()
  })

  it('the right PIN before the scorer lets the tablet in: told so, and it tries again by itself (A2-F5)', async () => {
    sync.validatePin
      .mockRejectedValueOnce(Object.assign(new Error('not yet'), { status: 403, code: 'not-enabled' }))
    render(<RefereeApp />)
    await type('801', '786270')
    expect(await screen.findByText('refereeDashboard.errors.notEnabledYet')).toBeTruthy()
    expect(screen.queryByTestId('dashboard')).toBeNull()
    // the scorer switches it on: the next try (5 s later) opens the match
    expect((await screen.findByTestId('dashboard', {}, { timeout: 8000 })).textContent).toBe(SEED)
  }, 15000)

  it('a lock-out tells the real wait', async () => {
    sync.validatePin.mockRejectedValue(Object.assign(new Error('locked'), { status: 429, retryAfter: 598 }))
    render(<RefereeApp />)
    await type('801', '786270')
    expect(await screen.findByText('refereeDashboard.errors.lockedFor')).toBeTruthy()
  })
})
