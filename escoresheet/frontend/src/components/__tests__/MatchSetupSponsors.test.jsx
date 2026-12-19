/**
 * Sponsors on clothing in Match setup (owner 2026-11-15): one box per team
 * while the option is on (or the match is already marked); the first tick
 * marks the match, Save stores the answers. (Harness from MatchSetup.global.test.jsx.)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent, within } from '@testing-library/react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback) => String(typeof fallback === 'string' ? fallback : key),
    i18n: { language: 'en', changeLanguage: () => Promise.resolve() }
  })
}))
vi.mock('../../contexts/AlertContext', () => ({ useAlert: () => ({ showAlert: vi.fn(), showConfirm: vi.fn() }) }))
const auth = vi.hoisted(() => ({ user: null }))
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: auth.user, profile: null, getCachedProfile: () => null }) }))

// useLiveQuery: run the query once per deps change (no Dexie observation)
vi.mock('dexie-react-hooks', async () => {
  const React = await import('react')
  return {
    useLiveQuery: (fn, deps = []) => {
      const [value, setValue] = React.useState(undefined)
      React.useEffect(() => {
        let alive = true
        Promise.resolve(fn()).then((v) => { if (alive) setValue(v) })
        return () => { alive = false }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, deps)
      return value
    }
  }
})

// In-memory Dexie stand-in: get/update/add on rows, empty collections otherwise
const store = vi.hoisted(() => ({ tables: {}, nextId: 1 }))
vi.mock('../../db/db', () => {
  const rowsOf = (name) => (store.tables[name] ||= new Map())
  const collection = (rows) => {
    const c = {
      equals: () => c, above: () => c, below: () => c, anyOf: () => c, between: () => c,
      filter: () => c, and: () => c, reverse: () => c, limit: () => c, offset: () => c,
      toArray: async () => rows, sortBy: async () => rows, first: async () => rows[0],
      last: async () => rows[rows.length - 1], count: async () => rows.length,
      modify: async () => 0, delete: async () => 0, each: async () => {}, primaryKeys: async () => []
    }
    return c
  }
  const table = (name) => ({
    get: async (id) => rowsOf(name).get(id),
    add: async (row) => { const id = row?.id ?? store.nextId++; rowsOf(name).set(id, { ...row, id }); return id },
    put: async (row) => { const id = row?.id ?? store.nextId++; rowsOf(name).set(id, { ...row, id }); return id },
    bulkAdd: async (rows) => { for (const r of rows) await table(name).add(r) },
    update: async (id, changes) => { const r = rowsOf(name).get(id); if (!r) return 0; rowsOf(name).set(id, { ...r, ...changes }); return 1 },
    delete: async (id) => { rowsOf(name).delete(id) },
    toArray: async () => [...rowsOf(name).values()],
    count: async () => rowsOf(name).size,
    // players: by team (the roster editor reads them), club_players by account; empty otherwise
    where: (field) => name === 'players' || name === 'club_players'
      ? { equals: (v) => collection([...rowsOf(name).values()].filter((r) => r[field] === v)) }
      : collection([]),
    orderBy: () => collection([]),
    filter: () => collection([]),
    clear: async () => rowsOf(name).clear(),
    hook: () => {} // useSyncQueue installs a 'creating' hook on sync_queue at module load
  })
  const db = new Proxy({}, {
    get: (_, prop) => {
      if (prop === 'transaction') return async (...args) => args[args.length - 1]()
      if (typeof prop !== 'string' || prop === 'then') return undefined
      return table(prop)
    }
  })
  return { db, default: db }
})

vi.mock('../../lib/apiClient', () => {
  const chain = () => {
    const b = new Proxy({}, {
      get: (_, prop) => {
        if (prop === 'then') return (resolve) => Promise.resolve({ data: null, error: null }).then(resolve)
        return () => b
      }
    })
    return b
  }
  return {
    apiFrom: () => chain(),
    apiStorage: { from: () => chain() },
    // useSyncQueue (via utils/syncToast) installs its auth listeners at module load
    AUTH_TOKEN_CHANGE_EVENT: 'ov-test-auth-token-change',
    AUTH_TOKEN_STORAGE_KEY: 'api_auth_token',
    apiMatchRestore: () => chain(),
    apiMatchClaim: () => chain()
  }
})
vi.mock('../../utils/logger', () => ({ uploadBackupToCloud: vi.fn(), uploadLogsToCloud: vi.fn() }))
vi.mock('../../utils/parseRosterPdf', () => ({ parseRosterPdf: vi.fn() })) // pdf.js worker import

import MatchSetup from '../MatchSetup'
import { ScaleProvider } from '../../contexts/ScaleContext'

// As in main.jsx
const Setup = (props) => <ScaleProvider><MatchSetup onStart={() => {}} onReturn={() => {}} {...props} /></ScaleProvider>

const queued = () => [...(store.tables.sync_queue?.values() || [])]
const pinJobs = () => queued().filter((j) => j.resource === 'match' && j.action === 'update' && j.payload?.connection_pins)

beforeEach(() => {
  store.tables = {}
  store.nextId = 100
  auth.user = null
  globalThis.ResizeObserver ||= class { observe() {} unobserve() {} disconnect() {} }
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const PINS = { refereePin: '111111', homeTeamPin: '222222', awayTeamPin: '333333', homeTeamUploadPin: '444444', awayTeamUploadPin: '555555' }

const globalMatch = (extra = {}) => {
  store.tables.matches = new Map([[1, {
    id: 1, status: 'setup', test: true, global: true, globalKey: 'AbCdEfGhIjKlMnOpQrStUv', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
    homeTeamId: 11, awayTeamId: 12, homeName: 'Home V', awayName: 'Away V', homeShortName: 'HOM', awayShortName: 'AWA',
    scheduledAt: '2026-10-29T18:00:00.000Z', league: 'U16', hall: 'Court 1', city: 'Munich',
    bench_home: [{ role: 'Coach', firstName: 'Chris', lastName: 'Muster', dob: '' }], ...PINS, ...extra
  }]])
  store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
  store.tables.players = new Map([[1, { id: 1, teamId: 11, number: 4, firstName: 'Anna', lastName: 'Roth', dob: '9b', libero: '', isCaptain: false }]])
}

const openInfo = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'common.edit' }))
  await screen.findAllByLabelText('common.homeTeam matchSetup.teamName')
}

describe('Match setup: sponsors on clothing', () => {
  beforeEach(() => { localStorage.removeItem('sponsorsOnClothing'); localStorage.removeItem('ov:sponsorRegions') })
  afterEach(() => { localStorage.removeItem('sponsorsOnClothing'); localStorage.removeItem('ov:sponsorRegions') })

  it('option off (the default): no box', async () => {
    globalMatch()
    render(<Setup matchId={1} />)
    await openInfo()
    expect(screen.queryByTestId('sponsors-home')).toBeNull()
    expect(screen.queryByTestId('sponsors-away')).toBeNull()
  })

  it('option on: a box per team; a tick marks the match and Save stores it', async () => {
    localStorage.setItem('sponsorsOnClothing', 'true')
    // every required field, so Save is enabled
    globalMatch({ game_n: 4711, bestOf: 5 })
    render(<Setup matchId={1} />)
    await openInfo()
    const home = await screen.findByTestId('sponsors-home')
    const away = screen.getByTestId('sponsors-away')
    expect(home).not.toBeChecked()
    expect(away).not.toBeChecked()
    fireEvent.click(home)
    expect(home).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'matchSetup.save' }))
    await waitFor(() => expect(store.tables.matches.get(1)).toMatchObject({ homeSponsors: true, awaySponsors: false, sponsorsMarked: true }))
  })

  // owner 09.12.2026: "boxes shown, scorer ticks" in every SVRI game
  it('option off, a game of the SVRI schedule: both boxes shown unticked, Save leaves the match unmarked', async () => {
    globalMatch({ game_n: 4711, bestOf: 5, region: 'SVRI' })
    render(<Setup matchId={1} />)
    await openInfo()
    expect(await screen.findByTestId('sponsors-home')).not.toBeChecked()
    expect(screen.getByTestId('sponsors-away')).not.toBeChecked()
    fireEvent.click(screen.getByTestId('sponsors-away'))
    fireEvent.click(screen.getByTestId('sponsors-away'))
    fireEvent.click(screen.getByRole('button', { name: 'matchSetup.save' }))
    await waitFor(() => expect(store.tables.matches.get(1)).toMatchObject({ homeSponsors: false, awaySponsors: false, sponsorsMarked: false, region: 'SVRI' }))
  })

  it('option off, a game of another region: no box', async () => {
    globalMatch({ region: 'SVRZ' })
    render(<Setup matchId={1} />)
    await openInfo()
    expect(screen.queryByTestId('sponsors-home')).toBeNull()
  })

  it('option off on this device, a marked match: its boxes are shown with its answers (the match decides)', async () => {
    globalMatch({ homeSponsors: false, awaySponsors: true, sponsorsMarked: true })
    render(<Setup matchId={1} />)
    await openInfo()
    expect(await screen.findByTestId('sponsors-away')).toBeChecked()
    expect(screen.getByTestId('sponsors-home')).not.toBeChecked()
  })

  // owner 19.12.2026: "the switch is really bad UI": card boxes as at the match end
  it('the boxes are card checkboxes named after the teams, under one heading, inside the kit', async () => {
    localStorage.setItem('sponsorsOnClothing', 'true')
    globalMatch()
    render(<Setup matchId={1} />)
    await openInfo()
    const home = await screen.findByTestId('sponsors-home')
    expect(home).toHaveAttribute('type', 'checkbox')
    expect(home.closest('.ov-kit')).not.toBeNull()
    const block = screen.getByTestId('setup-sponsors')
    expect(within(block).getAllByRole('checkbox')).toHaveLength(2)
    expect(within(block).getByRole('checkbox', { name: 'Away V options.sponsorsOnClothing' })).toBe(screen.getByTestId('sponsors-away'))
    expect(within(block).getByText('options.sponsorsOnClothing')).toBeInTheDocument()
  })

  // db/069: the region's answer in the manager, kept on the match
  it('the match\'s own answer: Yes shows the boxes with the option off, No hides them with the option on', async () => {
    globalMatch({ region: 'SVRZ', sponsorsAsked: true })
    const first = render(<Setup matchId={1} />)
    await openInfo()
    expect(await screen.findByTestId('sponsors-home')).not.toBeChecked()
    first.unmount()
    localStorage.setItem('sponsorsOnClothing', 'true')
    globalMatch({ region: 'SVRI', sponsorsAsked: false })
    render(<Setup matchId={1} />)
    await openInfo()
    expect(screen.queryByTestId('sponsors-home')).toBeNull()
  })

  const scheduleGame = (region) => ({ gameN: '930001', date: '2026-10-29', time: '18:00', home: 'VBC Musterdorf H1', away: 'VBC Other H1', league: '2L', hall: 'Halle Musterdorf', city: 'Zürich', bestOf: 5, region })

  it('a schedule game takes its region\'s answer from the list kept on the device (into the setup draft)', async () => {
    localStorage.setItem('ov:sponsorRegions', JSON.stringify({ yes: ['SVRZ'] }))
    store.tables.matches = new Map([[1, { id: 1, status: 'scheduled', ...PINS }]])
    render(<Setup matchId={1} initialOfficialGame={scheduleGame('SVRZ')} onInitialOfficialGameUsed={() => {}} />)
    await waitFor(() => expect(screen.getByLabelText('matchSetup.gameNumber')).toHaveValue('930001'))
    expect(await screen.findByTestId('sponsors-home')).not.toBeChecked()
    await waitFor(() => expect([...(store.tables.match_setup?.values() || [])].some((r) => r.data?.sponsorsAsked === true && r.data?.region === 'SVRZ')).toBe(true))
  })

  it('Save keeps the match\'s answer', async () => {
    globalMatch({ game_n: 4711, bestOf: 5, region: 'SVRZ', sponsorsAsked: true })
    render(<Setup matchId={1} />)
    await openInfo()
    fireEvent.click(await screen.findByTestId('sponsors-away'))
    fireEvent.click(screen.getByRole('button', { name: 'matchSetup.save' }))
    await waitFor(() => expect(store.tables.matches.get(1)).toMatchObject({ awaySponsors: true, sponsorsMarked: true, sponsorsAsked: true, region: 'SVRZ' }))
  })

  it('a schedule game of a region saying No: no box, even with the option on', async () => {
    localStorage.setItem('ov:sponsorRegions', JSON.stringify({ yes: ['SVRZ'] }))
    localStorage.setItem('sponsorsOnClothing', 'true')
    store.tables.matches = new Map([[1, { id: 1, status: 'scheduled', ...PINS }]])
    render(<Setup matchId={1} initialOfficialGame={scheduleGame('SVRI')} onInitialOfficialGameUsed={() => {}} />)
    await waitFor(() => expect(screen.getByLabelText('matchSetup.gameNumber')).toHaveValue('930001'))
    expect(screen.queryByTestId('sponsors-home')).toBeNull()
  })

  it('a schedule game with no list on the device (never online): the rules before, SVRI shows the boxes', async () => {
    store.tables.matches = new Map([[1, { id: 1, status: 'scheduled', ...PINS }]])
    render(<Setup matchId={1} initialOfficialGame={scheduleGame('SVRI')} onInitialOfficialGameUsed={() => {}} />)
    await waitFor(() => expect(screen.getByLabelText('matchSetup.gameNumber')).toHaveValue('930001'))
    expect(await screen.findByTestId('sponsors-home')).not.toBeChecked()
  })
})
