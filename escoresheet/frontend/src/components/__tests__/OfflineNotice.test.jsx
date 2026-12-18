/** The scoring screen's offline line (OfflineNotice): in flow, text, gone when connected. */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, act } from '@testing-library/react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key) => key })
}))
import OfflineNotice from '../OfflineNotice'

const setOnline = (value) => Object.defineProperty(navigator, 'onLine', { value, configurable: true })
afterEach(() => { cleanup(); setOnline(true) })

describe('OfflineNotice', () => {
  it('shows the text while the browser is offline and goes when it is back', () => {
    setOnline(false)
    render(<OfflineNotice connectionStatuses={{}} offlineMode={false} />)
    expect(screen.getByTestId('offline-notice').textContent).toContain('offlineNotice.text')
    act(() => { setOnline(true); window.dispatchEvent(new Event('online')) })
    expect(screen.queryByTestId('offline-notice')).toBeNull()
  })

  it('is not shown when the scorer chose Offline on purpose, or when connected', () => {
    setOnline(false)
    const { rerender } = render(<OfflineNotice connectionStatuses={{}} offlineMode />)
    expect(screen.queryByTestId('offline-notice')).toBeNull()
    act(() => { setOnline(true); window.dispatchEvent(new Event('online')) })
    rerender(<OfflineNotice connectionStatuses={{ server: 'connected', cloud: 'connected' }} offlineMode={false} />)
    expect(screen.queryByTestId('offline-notice')).toBeNull()
  })
})
