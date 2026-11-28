// Home's "Prepare for offline" (owner 28.11.2026): the entry with its line,
// and the dialog that runs it: progress, Cancel, the checklist ("Ready for
// offline" or what is missing), and offline what today's run left. The run
// itself is lib/prepareOffline.js (its own tests). Made-up data.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act, cleanup, within } from '@testing-library/react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    // the key, with what it was given: "offlinePrep.lineReady|time=14:05"
    t: (key, opts) => {
      if (typeof opts === 'string') return opts
      const args = opts && typeof opts === 'object' ? Object.entries(opts).filter(([k]) => k !== 'defaultValue').map(([k, v]) => `${k}=${v}`).join(',') : ''
      return args ? `${key}|${args}` : key
    },
    i18n: { language: 'en' }
  })
}))

import PrepareOfflineModal, { PrepareOfflineEntry, missingOf, prepSummary } from '../PrepareOffline'
import { OFFLINE_PREP_KEY, writeOfflinePrep, zurichToday } from '../../lib/offlinePrep'
import { accessFromRoles } from '../../lib/access'

const scorer = accessFromRoles(['scorer'])
const t = (key, opts) => (opts ? `${key}|${Object.entries(opts).map(([k, v]) => `${k}=${v}`).join(',')}` : key)
// 13:05 UTC = 14:05 in Zürich (winter time)
const AT = `${zurichToday()}T13:05:00.000Z`
const READY = {
  games: { state: 'ok', count: 3, clubs: 1 },
  rosters: { state: 'ok', have: 6, expected: 6, sent: 5, uploads: 1, filled: 0, missing: [], newUploads: 0 },
  savedTeams: { state: 'ok', count: 4, fetchedAt: AT },
  clubLists: { state: 'ok', clubs: 1, people: 85 },
  app: { state: 'ok' },
  photo: { state: 'ok' }
}
const MISSING = {
  ...READY,
  rosters: { state: 'missing', have: 5, expected: 6, sent: 5, uploads: 0, filled: 0, missing: [{ game: '940003', side: 'away', team: 'VC Nirgendwo H2' }], newUploads: 0 }
}
const record = (items, over = {}) => ({ userId: 'u1', day: zurichToday(), at: AT, games: ['940001', '940003'], items, ready: !missingOf(items).length, ...over })

let onLine
const setOnline = (v) => {
  onLine?.mockRestore()
  onLine = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(v)
}

beforeEach(() => {
  localStorage.clear()
  setOnline(true)
})
afterEach(() => {
  cleanup()
  onLine?.mockRestore()
  onLine = null
})

describe('the checklist\'s words', () => {
  it('sums up what the device holds: "3 games, 6 rosters, 4 saved teams, photo reading ready"', () => {
    expect(prepSummary(READY, t)).toBe('offlinePrep.summary.games|count=3, offlinePrep.summary.rosters|count=6, offlinePrep.summary.savedTeams|count=4, offlinePrep.summary.photo')
    // a native app: the photo reading is part of it, so ready too
    expect(prepSummary({ ...READY, photo: { state: 'na', reason: 'native' } }, t)).toContain('offlinePrep.summary.photo')
    expect(prepSummary({ ...READY, photo: { state: 'failed', reason: 'failed' } }, t)).not.toContain('offlinePrep.summary.photo')
  })

  it('lists what is missing: each roster not on the device, each item not done', () => {
    expect(missingOf(READY)).toEqual([])
    expect(missingOf({ ...READY, savedTeams: { state: 'na' }, photo: { state: 'na', reason: 'native' } })).toEqual([])
    expect(missingOf(MISSING)).toEqual([{ id: 'rosters', roster: { game: '940003', side: 'away', team: 'VC Nirgendwo H2' } }])
    expect(missingOf({ ...READY, app: { state: 'failed', reason: 'noWorker' } })).toEqual([{ id: 'app' }])
  })
})

describe('Home\'s entry', () => {
  it('online, nothing prepared today: the button, no line', () => {
    const onOpen = vi.fn()
    render(<PrepareOfflineEntry userId="u1" onOpen={onOpen} />)
    const button = screen.getByTestId('offline-prep-open')
    expect(button).toHaveTextContent('offlinePrep.button')
    expect(button).not.toBeDisabled()
    expect(button).toHaveAttribute('data-help-id', 'home-prepare-offline')
    expect(screen.queryByTestId('offline-prep-line')).toBeNull()
    fireEvent.click(button)
    expect(onOpen).toHaveBeenCalled()
  })

  it('offline with nothing prepared: disabled, with the reason', () => {
    setOnline(false)
    render(<PrepareOfflineEntry userId="u1" onOpen={() => {}} />)
    expect(screen.getByTestId('offline-prep-open')).toBeDisabled()
    expect(screen.getByTestId('offline-prep-line')).toHaveTextContent('offlinePrep.needsConnection')
  })

  it('after a run today: "Ready for offline · prepared at 14:05", or what is missing; offline it still opens the checklist', () => {
    writeOfflinePrep(record(READY))
    const { unmount } = render(<PrepareOfflineEntry userId="u1" onOpen={() => {}} />)
    expect(screen.getByTestId('offline-prep-line')).toHaveTextContent('offlinePrep.lineReady|time=14:05')
    unmount()
    writeOfflinePrep(record(MISSING))
    setOnline(false)
    render(<PrepareOfflineEntry userId="u1" onOpen={() => {}} />)
    expect(screen.getByTestId('offline-prep-line')).toHaveTextContent('offlinePrep.lineMissing|time=14:05,count=1')
    expect(screen.getByTestId('offline-prep-open')).not.toBeDisabled()
  })

  it('another account\'s run, or yesterday\'s, is not shown', () => {
    writeOfflinePrep(record(READY, { userId: 'u2' }))
    const { unmount } = render(<PrepareOfflineEntry userId="u1" onOpen={() => {}} />)
    expect(screen.queryByTestId('offline-prep-line')).toBeNull()
    unmount()
    writeOfflinePrep(record(READY, { day: '2020-01-01' }))
    render(<PrepareOfflineEntry userId="u1" onOpen={() => {}} />)
    expect(screen.queryByTestId('offline-prep-line')).toBeNull()
    expect(localStorage.getItem(OFFLINE_PREP_KEY)).toBeNull()
  })
})

describe('the dialog', () => {
  // a run the test answers: progress first, then the record
  const controlledRun = () => {
    const ctl = {}
    ctl.run = vi.fn((opts) => {
      ctl.opts = opts
      return new Promise((resolve) => {
        ctl.finish = (items) => {
          const rec = record(items)
          writeOfflinePrep(rec)
          resolve({ cancelled: false, record: rec, results: items })
        }
        opts.signal.addEventListener('abort', () => resolve({ cancelled: true, record: null, results: {} }))
      })
    })
    return ctl
  }

  it('online it runs at once: progress, then "Ready for offline" and a ✓ per item', async () => {
    const ctl = controlledRun()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={ctl.run} />)
    expect(ctl.run).toHaveBeenCalledTimes(1)
    expect(ctl.opts).toMatchObject({ userId: 'u1', access: scorer })
    expect(screen.getByTestId('offline-prep')).toHaveAttribute('data-phase', 'running')
    act(() => {
      ctl.opts.onProgress({ item: 'games' })
      ctl.opts.onProgress({ item: 'games', result: READY.games })
      ctl.opts.onProgress({ item: 'rosters' })
    })
    expect(screen.getByTestId('offline-prep-games')).toHaveAttribute('data-state', 'ok')
    expect(screen.getByTestId('offline-prep-rosters')).toHaveAttribute('data-state', 'running')
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '1')
    expect(screen.getByTestId('offline-prep-cancel')).toBeInTheDocument()
    act(() => ctl.opts.onProgress({ item: 'photo', files: { done: 3, total: 7 } }))
    expect(screen.getByTestId('offline-prep-photo')).toHaveTextContent('offlinePrep.detail.files|done=3,total=7')

    await act(async () => ctl.finish(READY))
    expect(screen.getByTestId('offline-prep')).toHaveAttribute('data-phase', 'done')
    const verdict = screen.getByTestId('offline-prep-ready')
    expect(verdict).toHaveTextContent('offlinePrep.ready')
    expect(verdict).toHaveTextContent('offlinePrep.summary.games|count=3, offlinePrep.summary.rosters|count=6, offlinePrep.summary.savedTeams|count=4, offlinePrep.summary.photo')
    expect(verdict).toHaveTextContent('offlinePrep.preparedAt|time=14:05')
    for (const id of ['games', 'rosters', 'savedTeams', 'clubLists', 'app', 'photo']) {
      expect(screen.getByTestId(`offline-prep-${id}`)).toHaveAttribute('data-state', 'ok')
    }
    expect(screen.getByTestId('offline-prep-rosters')).toHaveTextContent('offlinePrep.detail.rosters|have=6,expected=6')
    expect(screen.getByTestId('offline-prep-clubLists')).toHaveTextContent('offlinePrep.detail.people|count=85')
    expect(screen.queryByTestId('offline-prep-cancel')).toBeNull()
  })

  it('something missing: says how many, names the roster not sent, and what to do', async () => {
    const ctl = controlledRun()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={ctl.run} />)
    await act(async () => ctl.finish(MISSING))
    const verdict = screen.getByTestId('offline-prep-not-ready')
    expect(verdict).toHaveTextContent('offlinePrep.notReady|count=1')
    expect(verdict).toHaveTextContent('offlinePrep.rostersHint')
    expect(screen.getByTestId('offline-prep-rosters')).toHaveAttribute('data-state', 'missing')
    expect(within(screen.getByTestId('offline-prep-missing-rosters')).getByText('offlinePrep.missing.away|game=940003,team=VC Nirgendwo H2')).toBeInTheDocument()
    // "Prepare again" runs it once more
    fireEvent.click(screen.getByTestId('offline-prep-again'))
    expect(ctl.run).toHaveBeenCalledTimes(2)
  })

  it('an item that failed: ✗ with the reason, and "prepare again" as the advice', async () => {
    const ctl = controlledRun()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={ctl.run} />)
    await act(async () => ctl.finish({ ...READY, app: { state: 'failed', reason: 'noWorker' }, savedTeams: { state: 'failed', reason: 'offline', count: 4 } }))
    expect(screen.getByTestId('offline-prep-not-ready')).toHaveTextContent('offlinePrep.notReady|count=2')
    expect(screen.getByTestId('offline-prep-not-ready')).toHaveTextContent('offlinePrep.againHint')
    expect(screen.getByTestId('offline-prep-app')).toHaveAttribute('data-state', 'failed')
    expect(screen.getByTestId('offline-prep-app')).toHaveTextContent('offlinePrep.detail.noWorker')
    expect(screen.getByTestId('offline-prep-savedTeams')).toHaveTextContent('offlinePrep.detail.offline · offlinePrep.summary.savedTeams|count=4')
  })

  it('Cancel stops the run: its signal aborts, the dialog says so', async () => {
    const ctl = controlledRun()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={ctl.run} />)
    act(() => ctl.opts.onProgress({ item: 'games', result: READY.games }))
    fireEvent.click(screen.getByTestId('offline-prep-cancel'))
    expect(ctl.opts.signal.aborted).toBe(true)
    await waitFor(() => expect(screen.getByTestId('offline-prep')).toHaveAttribute('data-phase', 'cancelled'))
    expect(screen.getByText('offlinePrep.cancelled')).toBeInTheDocument()
    // what came before is still listed
    expect(screen.getByTestId('offline-prep-games')).toHaveAttribute('data-state', 'ok')
  })

  it('closing while it runs stops it too', () => {
    const ctl = controlledRun()
    const onClose = vi.fn()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={onClose} run={ctl.run} />)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(ctl.opts.signal.aborted).toBe(true)
    expect(onClose).toHaveBeenCalled()
  })

  it('offline: no run; today\'s checklist with the time it was made, "Prepare again" disabled', () => {
    writeOfflinePrep(record(MISSING))
    setOnline(false)
    const run = vi.fn()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={run} />)
    expect(run).not.toHaveBeenCalled()
    expect(screen.getByText('offlinePrep.offlineWithCopy|time=14:05')).toBeInTheDocument()
    expect(screen.getByTestId('offline-prep-not-ready')).toBeInTheDocument()
    expect(screen.getByTestId('offline-prep-rosters')).toHaveAttribute('data-state', 'missing')
    expect(screen.getByTestId('offline-prep-again')).toBeDisabled()
  })

  it('offline with nothing prepared: says it needs a connection', () => {
    setOnline(false)
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={vi.fn()} />)
    expect(screen.getByText('offlinePrep.needsConnection')).toBeInTheDocument()
    expect(screen.queryByTestId('offline-prep-list')).toBeNull()
  })
})
