// Home's "Prepare for offline" (owner 28.11.2026): the entry with its line,
// and the dialog that runs it: progress, Cancel, the checklist ("Ready for
// offline" = the tools a new match needs; today's games, rosters and saved
// teams only as "Also prepared", never counted), and offline what today's run
// left. The run itself is lib/prepareOffline.js (its own tests). Made-up data.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act, cleanup, within } from '@testing-library/react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    // the key, with what it was given: "offlinePrep.preparedAt|time=14:05"
    t: (key, opts) => {
      if (typeof opts === 'string') return opts
      const args = opts && typeof opts === 'object' ? Object.entries(opts).filter(([k]) => k !== 'defaultValue').map(([k, v]) => `${k}=${v}`).join(',') : ''
      return args ? `${key}|${args}` : key
    },
    i18n: { language: 'en' }
  })
}))

import PrepareOfflineModal, { PrepareOfflineEntry, extrasSummary, missingOf } from '../PrepareOffline'
import { OFFLINE_PREP_KEY, writeOfflinePrep, zurichToday } from '../../lib/offlinePrep'
import { accessFromRoles } from '../../lib/access'

const scorer = accessFromRoles(['scorer'])
const t = (key, opts) => (opts ? `${key}|${Object.entries(opts).map(([k, v]) => `${k}=${v}`).join(',')}` : key)
// 13:05 UTC = 14:05 in Zürich (winter time)
const AT = `${zurichToday()}T13:05:00.000Z`
const READY = {
  app: { state: 'ok', files: 5 },
  scoresheet: { state: 'ok' },
  pdfImport: { state: 'ok' },
  photo: { state: 'ok' },
  games: { state: 'ok', count: 3, clubs: 1 },
  rosters: { state: 'ok', have: 6, expected: 6, sent: 5, uploads: 1, filled: 0, missing: [], newUploads: 0 },
  savedTeams: { state: 'ok', count: 4, fetchedAt: AT },
  clubLists: { state: 'ok', clubs: 1, people: 85 }
}
// a roster not sent yet: information only, still ready
const NOT_SENT = {
  ...READY,
  rosters: { state: 'ok', have: 5, expected: 6, sent: 5, uploads: 0, filled: 0, missing: [{ game: '940003', side: 'away', team: 'VC Nirgendwo H2' }], newUploads: 0 }
}
// the scoresheet's worker not installed: one thing missing
const MISSING = { ...NOT_SENT, scoresheet: { state: 'failed', reason: 'notReady' } }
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
  it('the extras in one line: "3 games, 6 rosters, 4 saved teams" (what the device holds)', () => {
    expect(extrasSummary(READY, t)).toBe('offlinePrep.summary.games|count=3, offlinePrep.summary.rosters|count=6, offlinePrep.summary.savedTeams|count=4')
    expect(extrasSummary(NOT_SENT, t)).toContain('offlinePrep.summary.rosters|count=5')
    // not refreshed: the device's copy still counts; no game today: no rosters part
    expect(extrasSummary({ ...READY, savedTeams: { state: 'failed', reason: 'offline', count: 4 } }, t)).toContain('offlinePrep.summary.savedTeams|count=4')
    expect(extrasSummary({ ...READY, games: { state: 'ok', count: 0 }, rosters: { state: 'ok', have: 0, expected: 0, missing: [] } }, t)).toBe('offlinePrep.summary.games|count=0, offlinePrep.summary.savedTeams|count=4')
    // an account without saved teams, a run stopped before them
    expect(extrasSummary({ ...READY, savedTeams: { state: 'na' }, rosters: { state: 'cancelled' } }, t)).toBe('offlinePrep.summary.games|count=3')
  })

  it('what is missing: the tools only, never a roster or another extra', () => {
    expect(missingOf(READY)).toEqual([])
    expect(missingOf(NOT_SENT)).toEqual([])
    expect(missingOf({ ...READY, games: { state: 'failed', reason: 'offline' }, savedTeams: { state: 'failed', reason: 'offline' }, clubLists: { state: 'failed' } })).toEqual([])
    expect(missingOf({ ...READY, photo: { state: 'na', reason: 'native' }, app: { state: 'na', reason: 'native' } })).toEqual([])
    expect(missingOf(MISSING)).toEqual([{ id: 'scoresheet' }])
    expect(missingOf({ ...READY, app: { state: 'failed', reason: 'noWorker' }, pdfImport: { state: 'cancelled' } })).toEqual([{ id: 'app' }, { id: 'pdfImport' }])
    expect(missingOf({})).toHaveLength(4)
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

  it('after a run today: "Ready for offline" with its date and time, or what is missing, in the button\'s place; the arrow prepares again, offline it opens the checklist', () => {
    writeOfflinePrep(record(READY))
    const onOpen = vi.fn()
    const { unmount } = render(<PrepareOfflineEntry userId="u1" onOpen={onOpen} />)
    expect(screen.getByTestId('offline-prep-line')).toHaveTextContent(/^offlinePrep\.ready\d\d\.\d\d\.\d{4} 14:05$/)
    expect(screen.queryByText('offlinePrep.button')).toBeNull()
    const again = screen.getByRole('button', { name: 'offlinePrep.again' })
    expect(again).toHaveAttribute('data-help-id', 'home-prepare-offline')
    fireEvent.click(again)
    expect(onOpen).toHaveBeenCalled()
    unmount()
    // a roster not sent yet: still ready
    writeOfflinePrep(record(NOT_SENT))
    const second = render(<PrepareOfflineEntry userId="u1" onOpen={() => {}} />)
    expect(screen.getByTestId('offline-prep-line')).toHaveTextContent('offlinePrep.ready')
    second.unmount()
    writeOfflinePrep(record(MISSING))
    setOnline(false)
    render(<PrepareOfflineEntry userId="u1" onOpen={() => {}} />)
    expect(screen.getByTestId('offline-prep-line')).toHaveTextContent('offlinePrep.notReady|count=1')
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

  it('online it runs at once: progress, then "Ready for offline" with a ✓ per tool, the extras in one line', async () => {
    const ctl = controlledRun()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={ctl.run} />)
    expect(ctl.run).toHaveBeenCalledTimes(1)
    expect(ctl.opts).toMatchObject({ userId: 'u1', access: scorer })
    expect(screen.getByTestId('offline-prep')).toHaveAttribute('data-phase', 'running')
    act(() => {
      ctl.opts.onProgress({ item: 'app' })
      ctl.opts.onProgress({ item: 'app', result: READY.app })
      ctl.opts.onProgress({ item: 'scoresheet' })
    })
    expect(screen.getByTestId('offline-prep-app')).toHaveAttribute('data-state', 'ok')
    expect(screen.getByTestId('offline-prep-scoresheet')).toHaveAttribute('data-state', 'running')
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '1')
    expect(screen.getByTestId('offline-prep-cancel')).toBeInTheDocument()
    // the extras still to come: one line saying they are updated too
    expect(screen.getByTestId('offline-prep-also')).toHaveTextContent('offlinePrep.alsoPreparing')
    act(() => ctl.opts.onProgress({ item: 'photo', files: { done: 3, total: 7 } }))
    expect(screen.getByTestId('offline-prep-photo')).toHaveTextContent('offlinePrep.detail.files|done=3,total=7')

    await act(async () => ctl.finish(READY))
    expect(screen.getByTestId('offline-prep')).toHaveAttribute('data-phase', 'done')
    const verdict = screen.getByTestId('offline-prep-ready')
    expect(verdict).toHaveTextContent('offlinePrep.ready')
    expect(verdict).toHaveTextContent('offlinePrep.readyDetail · offlinePrep.preparedAt|time=14:05')
    // the tools, each with its ✓ and words
    const list = screen.getByTestId('offline-prep-list')
    for (const id of ['app', 'scoresheet', 'pdfImport', 'photo']) {
      expect(within(list).getByTestId(`offline-prep-${id}`)).toHaveAttribute('data-state', 'ok')
    }
    expect(screen.getByTestId('offline-prep-scoresheet')).toHaveTextContent('offlinePrep.detail.scoresheetReady')
    expect(screen.getByTestId('offline-prep-pdfImport')).toHaveTextContent('offlinePrep.detail.pdfReady')
    // the extras: one line, their list closed
    expect(within(list).queryByTestId('offline-prep-games')).toBeNull()
    expect(screen.getByTestId('offline-prep-also')).toHaveTextContent('offlinePrep.alsoPrepared|list=offlinePrep.summary.games|count=3, offlinePrep.summary.rosters|count=6, offlinePrep.summary.savedTeams|count=4')
    expect(screen.queryByTestId('offline-prep-extras-list')).toBeNull()
    const toggle = screen.getByTestId('offline-prep-extras-toggle')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const extras = screen.getByTestId('offline-prep-extras-list')
    for (const id of ['games', 'rosters', 'savedTeams', 'clubLists']) {
      expect(within(extras).getByTestId(`offline-prep-${id}`)).toHaveAttribute('data-state', 'ok')
    }
    expect(screen.getByTestId('offline-prep-rosters')).toHaveTextContent('offlinePrep.detail.rosters|have=6,expected=6')
    expect(screen.getByTestId('offline-prep-clubLists')).toHaveTextContent('offlinePrep.detail.people|count=85')
    expect(screen.queryByTestId('offline-prep-cancel')).toBeNull()
  })

  it('a roster not sent yet: still "Ready for offline"; named neutrally in the extras\' list only', async () => {
    const ctl = controlledRun()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={ctl.run} />)
    await act(async () => ctl.finish(NOT_SENT))
    const verdict = screen.getByTestId('offline-prep-ready')
    // no hint about rosters on the verdict
    expect(verdict).not.toHaveTextContent('offlinePrep.missing')
    expect(screen.queryByTestId('offline-prep-not-ready')).toBeNull()
    expect(screen.queryByTestId('offline-prep-not-sent')).toBeNull()
    fireEvent.click(screen.getByTestId('offline-prep-extras-toggle'))
    const rosters = screen.getByTestId('offline-prep-rosters')
    // neutral: no "!" (amber) and no "✗" (red)
    expect(rosters).toHaveAttribute('data-state', 'ok')
    expect(rosters.innerHTML).not.toMatch(/amber|red-/)
    expect(within(screen.getByTestId('offline-prep-not-sent')).getByText('offlinePrep.missing.away|game=940003,team=VC Nirgendwo H2')).toBeInTheDocument()
    expect(rosters).toHaveTextContent('offlinePrep.state.updated')
  })

  it('extras not updated (server not reached): neutral, never counted', async () => {
    const ctl = controlledRun()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={ctl.run} />)
    await act(async () => ctl.finish({ ...READY, games: { state: 'failed', reason: 'offline', count: 3, fromCopy: true }, savedTeams: { state: 'failed', reason: 'offline', count: 4 } }))
    expect(screen.getByTestId('offline-prep-ready')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('offline-prep-extras-toggle'))
    const saved = screen.getByTestId('offline-prep-savedTeams')
    expect(saved).toHaveAttribute('data-state', 'failed')
    expect(saved).toHaveTextContent('offlinePrep.detail.offline · offlinePrep.summary.savedTeams|count=4')
    expect(saved).toHaveTextContent('offlinePrep.state.notUpdated')
    expect(screen.getByTestId('offline-prep-extras').innerHTML).not.toMatch(/amber|red-/)
  })

  it('a tool not on the device: "1 thing missing", ✗ with its reason, "prepare again" as the advice', async () => {
    const ctl = controlledRun()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={ctl.run} />)
    await act(async () => ctl.finish(MISSING))
    const verdict = screen.getByTestId('offline-prep-not-ready')
    // the scoresheet only: the roster not sent is not counted
    expect(verdict).toHaveTextContent('offlinePrep.notReady|count=1')
    expect(verdict).toHaveTextContent('offlinePrep.againHint')
    expect(screen.getByTestId('offline-prep-scoresheet')).toHaveAttribute('data-state', 'failed')
    expect(screen.getByTestId('offline-prep-scoresheet')).toHaveTextContent('offlinePrep.detail.toolFailed')
    // "Prepare again" runs it once more
    fireEvent.click(screen.getByTestId('offline-prep-again'))
    expect(ctl.run).toHaveBeenCalledTimes(2)
  })

  it('tools that failed: each counted with its reason', async () => {
    const ctl = controlledRun()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={ctl.run} />)
    await act(async () => ctl.finish({ ...READY, app: { state: 'failed', reason: 'noWorker' }, photo: { state: 'failed', reason: 'failed' }, savedTeams: { state: 'failed', reason: 'offline', count: 4 } }))
    expect(screen.getByTestId('offline-prep-not-ready')).toHaveTextContent('offlinePrep.notReady|count=2')
    expect(screen.getByTestId('offline-prep-app')).toHaveAttribute('data-state', 'failed')
    expect(screen.getByTestId('offline-prep-app')).toHaveTextContent('offlinePrep.detail.noWorker')
    expect(screen.getByTestId('offline-prep-photo')).toHaveTextContent('offlinePrep.detail.photoFailed')
  })

  it('in a bundled app: the tools are part of it', async () => {
    const ctl = controlledRun()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={ctl.run} />)
    const native = { state: 'na', reason: 'native' }
    await act(async () => ctl.finish({ ...READY, app: native, scoresheet: native, pdfImport: native, photo: native }))
    expect(screen.getByTestId('offline-prep-ready')).toBeInTheDocument()
    for (const id of ['app', 'scoresheet', 'pdfImport', 'photo']) expect(screen.getByTestId(`offline-prep-${id}`)).toHaveTextContent('offlinePrep.detail.native')
  })

  it('Cancel stops the run: its signal aborts, the dialog says so', async () => {
    const ctl = controlledRun()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={ctl.run} />)
    act(() => {
      ctl.opts.onProgress({ item: 'app', result: READY.app })
      ctl.opts.onProgress({ item: 'scoresheet' })
    })
    fireEvent.click(screen.getByTestId('offline-prep-cancel'))
    expect(ctl.opts.signal.aborted).toBe(true)
    await waitFor(() => expect(screen.getByTestId('offline-prep')).toHaveAttribute('data-phase', 'cancelled'))
    expect(screen.getByText('offlinePrep.cancelled')).toBeInTheDocument()
    // what came before is still listed, the item under way stopped
    expect(screen.getByTestId('offline-prep-app')).toHaveAttribute('data-state', 'ok')
    expect(screen.getByTestId('offline-prep-scoresheet')).toHaveAttribute('data-state', 'cancelled')
    expect(screen.getByTestId('offline-prep-also')).toHaveTextContent('offlinePrep.alsoNotUpdated')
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
    expect(screen.getByTestId('offline-prep-not-ready')).toHaveTextContent('offlinePrep.notReady|count=1')
    expect(screen.getByTestId('offline-prep-scoresheet')).toHaveAttribute('data-state', 'failed')
    expect(screen.getByTestId('offline-prep-again')).toBeDisabled()
  })

  it('offline with nothing prepared: says it needs a connection', () => {
    setOnline(false)
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={vi.fn()} />)
    expect(screen.getByText('offlinePrep.needsConnection')).toBeInTheDocument()
    expect(screen.queryByTestId('offline-prep-list')).toBeNull()
  })
})

describe('the guides and help videos (an extra; videos only when switched on)', () => {
  const GUIDES = { state: 'ok', guides: 5, videos: 0, bytes: 2.5 * 1024 * 1024, videosOn: false, videoBytes: 36.6e6 }
  const WITH_VIDEOS = { state: 'ok', guides: 5, videos: 17, bytes: 37.4 * 1024 * 1024, videosOn: true, videoBytes: 36.6e6 }
  const controlledRun = () => {
    const ctl = { calls: [] }
    ctl.run = vi.fn((opts) => {
      ctl.opts = opts
      ctl.calls.push(opts)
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

  it('"Also prepared: … 5 guides, 17 videos"; never counted as missing, a failure neutral', () => {
    expect(extrasSummary({ ...READY, helpFiles: GUIDES }, t)).toBe('offlinePrep.summary.games|count=3, offlinePrep.summary.rosters|count=6, offlinePrep.summary.savedTeams|count=4, offlinePrep.summary.guides|count=5')
    expect(extrasSummary({ ...READY, helpFiles: WITH_VIDEOS }, t)).toMatch(/offlinePrep\.summary\.guides\|count=5, offlinePrep\.summary\.videos\|count=17$/)
    // nothing on the device: not in the line
    expect(extrasSummary({ ...READY, helpFiles: { state: 'failed', reason: 'offline', guides: 0, videos: 0, bytes: 0 } }, t)).not.toContain('guides')
    for (const r of [{ state: 'failed', reason: 'offline' }, { state: 'failed', reason: 'quota' }, { state: 'na', reason: 'noStore' }, { state: 'cancelled' }]) {
      expect(missingOf({ ...READY, helpFiles: r })).toEqual([])
    }
  })

  it('the run gets the app\'s language; the row says what the device holds, with its size; files counted while they come', async () => {
    const ctl = controlledRun()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={ctl.run} />)
    expect(ctl.opts.lang).toBe('en')
    act(() => ctl.opts.onProgress({ item: 'helpFiles', files: { done: 2, total: 5 } }))
    fireEvent.click(screen.getByTestId('offline-prep-extras-toggle'))
    expect(screen.getByTestId('offline-prep-helpFiles')).toHaveTextContent('offlinePrep.detail.files|done=2,total=5')
    await act(async () => ctl.finish({ ...READY, helpFiles: GUIDES }))
    const row = screen.getByTestId('offline-prep-helpFiles')
    expect(row).toHaveAttribute('data-state', 'ok')
    expect(row).toHaveTextContent('offlinePrep.item.helpFiles')
    expect(row).toHaveTextContent('offlinePrep.summary.guides|count=5 · offlinePrep.size.mb|size=2.5')
    expect(screen.getByTestId('offline-prep-ready')).toBeInTheDocument()
  })

  it('not saved (no connection, no space, a file that did not come, a device that cannot keep them): neutral words, still ready', async () => {
    const ctl = controlledRun()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={ctl.run} />)
    await act(async () => ctl.finish({ ...READY, helpFiles: { state: 'failed', reason: 'quota', guides: 5, videos: 0, bytes: 2.5 * 1024 * 1024, videosOn: true } }))
    expect(screen.getByTestId('offline-prep-ready')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('offline-prep-extras-toggle'))
    const row = screen.getByTestId('offline-prep-helpFiles')
    expect(row).toHaveTextContent('offlinePrep.item.helpFilesVideos')
    expect(row).toHaveTextContent('offlinePrep.detail.quotaVideos · offlinePrep.summary.guides|count=5')
    expect(row).toHaveTextContent('offlinePrep.state.notUpdated')
    expect(screen.getByTestId('offline-prep-extras').innerHTML).not.toMatch(/amber|red-/)
    cleanup()
    const ctl2 = controlledRun()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={ctl2.run} />)
    await act(async () => ctl2.finish({ ...READY, helpFiles: { state: 'na', reason: 'noStore', guides: 0, videos: 0, bytes: 0 } }))
    fireEvent.click(screen.getByTestId('offline-prep-extras-toggle'))
    expect(screen.getByTestId('offline-prep-helpFiles')).toHaveTextContent('offlinePrep.detail.noStore')
  })

  it('the videos\' switch: off by default; on is remembered and runs again (the videos come with it); disabled while it runs', async () => {
    const ctl = controlledRun()
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={ctl.run} />)
    const sw = screen.getByTestId('offline-prep-videos-switch')
    expect(sw).toHaveAttribute('aria-checked', 'false')
    expect(sw).toBeDisabled()
    expect(screen.getByTestId('offline-prep-videos-hint')).toHaveTextContent('offlinePrep.videos.hint|size=offlinePrep.size.mb|size=35')
    await act(async () => ctl.finish({ ...READY, helpFiles: GUIDES }))
    expect(sw).not.toBeDisabled()
    fireEvent.click(sw)
    expect(localStorage.getItem('ov:offlineVideos')).toBe('1')
    expect(sw).toHaveAttribute('aria-checked', 'true')
    expect(ctl.run).toHaveBeenCalledTimes(2)
    await act(async () => ctl.finish({ ...READY, helpFiles: WITH_VIDEOS }))
    expect(screen.getByTestId('offline-prep-videos-hint')).toHaveTextContent('offlinePrep.videos.hintOn|count=17,size=offlinePrep.size.mb|size=37')
  })

  it('switched off: the videos are deleted at once, the row and today\'s record say what stays', async () => {
    localStorage.setItem('ov:offlineVideos', '1')
    const ctl = controlledRun()
    const removeVideos = vi.fn(async () => ({ guides: 5, videos: 0, bytes: 2.5 * 1024 * 1024 }))
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={ctl.run} removeVideos={removeVideos} />)
    await act(async () => ctl.finish({ ...READY, helpFiles: WITH_VIDEOS }))
    const sw = screen.getByTestId('offline-prep-videos-switch')
    expect(sw).toHaveAttribute('aria-checked', 'true')
    await act(async () => { fireEvent.click(sw) })
    expect(removeVideos).toHaveBeenCalled()
    expect(ctl.run).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('ov:offlineVideos')).toBeNull()
    await waitFor(() => expect(screen.getByTestId('offline-prep-also')).toHaveTextContent(/summary\.guides\|count=5$/))
    fireEvent.click(screen.getByTestId('offline-prep-extras-toggle'))
    expect(screen.getByTestId('offline-prep-helpFiles')).toHaveTextContent('offlinePrep.item.helpFiles')
    expect(JSON.parse(localStorage.getItem(OFFLINE_PREP_KEY)).items.helpFiles).toMatchObject({ guides: 5, videos: 0, videosOn: false })
  })

  it('offline: the switch cannot be turned on (nothing to download), but off still deletes', async () => {
    writeOfflinePrep(record({ ...READY, helpFiles: GUIDES }))
    setOnline(false)
    const { unmount } = render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={vi.fn()} />)
    expect(screen.getByTestId('offline-prep-videos-switch')).toBeDisabled()
    unmount()
    localStorage.setItem('ov:offlineVideos', '1')
    const removeVideos = vi.fn(async () => ({ guides: 5, videos: 0, bytes: 1 }))
    render(<PrepareOfflineModal open userId="u1" access={scorer} onClose={() => {}} run={vi.fn()} removeVideos={removeVideos} />)
    const sw = screen.getByTestId('offline-prep-videos-switch')
    expect(sw).not.toBeDisabled()
    await act(async () => { fireEvent.click(sw) })
    expect(removeVideos).toHaveBeenCalled()
  })
})
