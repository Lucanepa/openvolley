import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import en from '../../i18n/locales/en.json'

const lookup = (key) => key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), en)
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, opts) => String(lookup(key) ?? key).replace(/\{\{(\w+)\}\}/g, (_, k) => opts?.[k] ?? '') })
}))
vi.mock('../../utils/backendConfig', () => ({ getCloudApiUrl: (p) => `https://backend.test${p}` }))

import GlobalLiveList from '../GlobalLiveList'

afterEach(cleanup)

const court = (over = {}) => ({
  id: 'c1', home: { name: 'Bergtal IS', color: '#1d4ed8' }, away: { name: 'Seeblick IS', color: '#dc2626' },
  setsWon: { home: 1, away: 0 }, points: { home: 12, away: 9 }, sets: [], currentSet: 2, serving: 'home',
  status: 'live', ended: false, timeout: false, interval: false, hall: 'Hall 1', updatedAt: '2027-11-05T09:30:00Z', ...over
})
const answer = (data) => vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ data, error: null }) }))

describe('GlobalLiveList (cloud livescore)', () => {
  it('lists the opted-in live screens with their courts, each linking to its page', async () => {
    const fetchImpl = answer({ updatedAt: 'x', events: [{ view: 'v0123456789abcdef0123', updatedAt: 'x', courts: [court(), court({ id: 'c2', hall: 'Hall 2' })] }] })
    render(<GlobalLiveList fetchImpl={fetchImpl} pollMs={60000} />)
    await waitFor(() => expect(screen.getAllByTestId('global-live-court-row')).toHaveLength(2))
    expect(fetchImpl.mock.calls[0][0]).toBe('https://backend.test/api/global/live')
    expect(screen.getByText('Global matches')).toBeTruthy()
    expect(screen.getByRole('link').getAttribute('href')).toBe('?v=v0123456789abcdef0123')
    expect(screen.getAllByText('Bergtal IS')).toHaveLength(2)
  })
  // Retest R1 18.12.2026: the livescore header counts these courts too
  it('reports how many courts are still live', async () => {
    const onCourts = vi.fn()
    const fetchImpl = answer({ updatedAt: 'x', events: [{ view: 'v0123456789abcdef0123', updatedAt: 'x', courts: [court(), court({ id: 'c2', ended: true, status: 'ended' })] }, { view: 'vabcdefabcdefabcdef012', updatedAt: 'x', courts: [court({ id: 'c3' })] }] })
    render(<GlobalLiveList fetchImpl={fetchImpl} pollMs={60000} onCourts={onCourts} />)
    await waitFor(() => expect(onCourts).toHaveBeenCalledWith(2))
  })

  it('a best-of-3 decider (stored as set 5) is Set 3 (audit LOG-20)', async () => {
    const fetchImpl = answer({ updatedAt: 'x', events: [{ view: 'v0123456789abcdef0123', updatedAt: 'x', courts: [court({ currentSet: 5, bestOf: 3 }), court({ id: 'c2', currentSet: 5, bestOf: 5 })] }] })
    render(<GlobalLiveList fetchImpl={fetchImpl} pollMs={60000} />)
    await waitFor(() => expect(screen.getAllByTestId('global-live-court-row')).toHaveLength(2))
    expect(screen.getByText('Set 3')).toBeTruthy()
    expect(screen.getByText('Set 5')).toBeTruthy()
  })
  it('shows nothing while no event is listed, or when the backend fails', async () => {
    const fetchImpl = answer({ updatedAt: null, events: [] })
    const { container } = render(<GlobalLiveList fetchImpl={fetchImpl} pollMs={60000} />)
    await waitFor(() => expect(fetchImpl).toHaveBeenCalled())
    expect(container.innerHTML).toBe('')
    cleanup()
    const broken = vi.fn(async () => { throw new Error('offline') })
    const r = render(<GlobalLiveList fetchImpl={broken} pollMs={60000} />)
    await waitFor(() => expect(broken).toHaveBeenCalled())
    expect(r.container.innerHTML).toBe('')
  })
})

describe('GlobalLiveList polling (18.12: 55 requests per second per visitor)', () => {
  it('without a fetchImpl it asks once per poll, not after every render', async () => {
    const real = globalThis.fetch
    const spy = answer({ updatedAt: 'x', events: [{ view: 'v0123456789abcdef0123', updatedAt: 'x', courts: [court()] }] })
    globalThis.fetch = spy
    try {
      render(<GlobalLiveList pollMs={60000} />)
      await waitFor(() => expect(screen.getAllByTestId('global-live-court-row')).toHaveLength(1))
      await new Promise((r) => setTimeout(r, 200))
      expect(spy).toHaveBeenCalledTimes(1)
    } finally {
      globalThis.fetch = real
    }
  })
})
