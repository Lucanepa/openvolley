import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { render, screen, act, cleanup } from '@testing-library/react'
import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import en from '../../i18n/locales/en.json'
import StartupConnectivityModal from '../StartupConnectivityModal'
import UpdateBanner from '../UpdateBanner'
import { checkVersionAtStart, resetStartVersionForTests } from '../../hooks/useServiceWorker'

// The start-up check's "Version" row (owner 09.12.2026): what the check for a
// newer build at start found and did (useServiceWorker checkVersionAtStart).

const ALL_CONNECTED = { api: 'connected', server: 'connected', websocket: 'connected', scoreboard: 'connected', match: 'no_match', db: 'connected', supabase: 'connected' }
const props = { open: true, connectionStatuses: ALL_CONNECTED, onDismiss: () => {}, onGoOffline: () => {} }
const row = () => screen.getByRole('dialog').querySelector('[data-service="version"]')
const heading = () => screen.getByRole('heading').textContent

beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } } })
})

afterEach(() => {
  cleanup()
  resetStartVersionForTests()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('StartupConnectivityModal: the Version row', () => {
  it.each([
    [{ status: 'checking', version: '26.12.3' }, 'Checking'],
    [{ status: 'current', version: '26.12.3' }, 'Up to date · 26.12.3'],
    [{ status: 'updating', version: '26.12.4' }, 'New version 26.12.4: updating…'],
    [{ status: 'updating', version: null }, 'Updating OpenVolley…'],
    [{ status: 'later', version: '26.12.4' }, 'New version 26.12.4: after the match'],
    [{ status: 'available', version: '26.12.4' }, 'New version 26.12.4 available'],
    [{ status: 'restart', version: '26.12.8' }, 'Restart to finish the update to 26.12.8'],
    [{ status: 'offline', version: null }, 'Could not check (offline)'],
    [{ status: 'error', version: null }, 'Could not check'],
    [{ status: 'app', version: '26.12.3' }, '26.12.3']
  ])('%o reads "%s"', (version, text) => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    render(<StartupConnectivityModal {...props} version={version} />)
    expect(row()).toHaveTextContent('Version')
    expect(row()).toHaveTextContent(text)
  })

  it('checking holds the heading and the countdown; up to date lets them go', () => {
    vi.useFakeTimers()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    const onDismiss = vi.fn()
    const { rerender } = render(<StartupConnectivityModal {...props} onDismiss={onDismiss} version={{ status: 'checking', version: '26.12.3' }} />)
    expect(heading()).toBe('Connecting...')
    act(() => { vi.advanceTimersByTime(6000) })
    expect(onDismiss).not.toHaveBeenCalled()
    rerender(<StartupConnectivityModal {...props} onDismiss={onDismiss} version={{ status: 'current', version: '26.12.3' }} />)
    expect(heading()).toBe('All services connected!')
    act(() => { vi.advanceTimersByTime(6000) })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('updating: the check stays open for the reload (no countdown), Dismiss still there', () => {
    vi.useFakeTimers()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    const onDismiss = vi.fn()
    render(<StartupConnectivityModal {...props} onDismiss={onDismiss} version={{ status: 'updating', version: '26.12.4' }} />)
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(10000) })
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('could not check: nothing blocks, the countdown runs', () => {
    vi.useFakeTimers()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    const onDismiss = vi.fn()
    render(<StartupConnectivityModal {...props} onDismiss={onDismiss} version={{ status: 'error', version: null }} />)
    act(() => { vi.advanceTimersByTime(6000) })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it("the check is marked as the check (its taps do not stop the update)", () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    render(<StartupConnectivityModal {...props} version={{ status: 'updating', version: '26.12.4' }} />)
    expect(screen.getByRole('button', { name: 'Dismiss' }).closest('[data-startup-check]')).not.toBeNull()
  })
})

describe('the Home banner while the check at start is on it', () => {
  const originalSW = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')
  afterEach(() => {
    if (originalSW) Object.defineProperty(navigator, 'serviceWorker', originalSW)
    else delete navigator.serviceWorker
    vi.unstubAllGlobals()
  })

  it('stays away while the check runs, and offers the update once the check left it (a match was open)', async () => {
    let finishCheck
    const reg = { waiting: { state: 'installed' }, installing: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), update: () => new Promise((r) => { finishCheck = r }) }
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {}, getRegistration: vi.fn(async () => reg), addEventListener: vi.fn() } })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ version: '26.12.4' }) })))
    const run = checkVersionAtStart({ isBusy: () => true })
    render(<UpdateBanner showClearDataOption />)
    // the waiting worker is known at once; the banner waits for the check
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(screen.queryByText('Update available!')).toBeNull()
    await act(async () => { finishCheck(); await run })
    expect(await screen.findByText('Update available!')).toBeInTheDocument()
  })
})
