/**
 * Match setup, Match info page (owner 19.12.2026): the game PIN sits inside the
 * "Game details" card of Match info, with "Download PIN and match info" for a
 * guest and a signed-in scorer, and for a signed-in scorer with a confirmed
 * address one "Send match info to <account address>" button instead of the
 * free e-mail field (the server mails only that address, never the PIN).
 * Harness: MatchSetupPinNotice.test.jsx. Made-up data.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    // fills {{name}} from the options, so the buttons' words can be asserted
    t: (key, fallback, opts) => String(typeof fallback === 'string' ? fallback : key).replace(/\{\{(\w+)\}\}/g, (_, k) => opts?.[k] ?? ''),
    i18n: { language: 'en', changeLanguage: () => Promise.resolve() }
  })
}))
const alerts = vi.hoisted(() => ({ show: vi.fn() }))
vi.mock('../../contexts/AlertContext', () => ({ useAlert: () => ({ showAlert: alerts.show, showConfirm: vi.fn() }) }))
const saved = vi.hoisted(() => ({ download: vi.fn(async () => {}) }))
vi.mock('../../utils/matchInfoText', async (orig) => ({ ...(await orig()), downloadMatchInfo: (...a) => saved.download(...a) }))
const auth = vi.hoisted(() => ({ user: null }))
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: auth.user, profile: null, getCachedProfile: () => null }) }))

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

const store = vi.hoisted(() => ({ tables: {}, nextId: 1, updates: [] }))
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
    bulkDelete: async (ids) => { for (const id of ids) rowsOf(name).delete(id) },
    update: async (id, changes) => {
      store.updates.push([name, id, changes])
      const r = rowsOf(name).get(id); if (!r) return 0; rowsOf(name).set(id, { ...r, ...changes }); return 1
    },
    delete: async (id) => { rowsOf(name).delete(id) },
    toArray: async () => [...rowsOf(name).values()],
    count: async () => rowsOf(name).size,
    where: (field) => name === 'players'
      ? { equals: (v) => {
          const rows = [...rowsOf(name).values()].filter((r) => r[field] === v)
          return { ...collection(rows), delete: async () => { for (const r of rows) rowsOf(name).delete(r.id); return rows.length } }
        } }
      : collection([]),
    orderBy: () => collection([]),
    filter: () => collection([]),
    clear: async () => rowsOf(name).clear(),
    hook: () => {}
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
    AUTH_TOKEN_CHANGE_EVENT: 'ov-test-auth-token-change',
    AUTH_TOKEN_STORAGE_KEY: 'api_auth_token',
    apiMatchRestore: () => chain(),
    apiMatchClaim: () => chain(),
    // the session of the signed-in test only
    authorizationHeader: () => (auth.user ? { Authorization: 'Bearer tok' } : {})
  }
})
// the cloud backend of the app (send-pin; send-info is not sent here: no match is created)
vi.mock('../../utils/backendConfig', async (orig) => ({
  ...(await orig()),
  getCloudApiUrl: (path) => `https://backend.example${path}`
}))
vi.mock('../../utils/logger', () => ({ uploadBackupToCloud: vi.fn(), uploadLogsToCloud: vi.fn() }))
vi.mock('../../utils/parseRosterPdf', () => ({ parseRosterPdf: vi.fn() }))
vi.mock('../../db/rememberedPlayers', () => ({ rememberedRosters: async () => [] }))

// The schedule picker: a button that hands the test's game to Match setup
const schedule = vi.hoisted(() => ({ game: null }))
vi.mock('../LoadOfficialMatchModal', async (orig) => ({
  ...(await orig()),
  default: ({ open, onSelectMatch }) => (open ? <button type="button" onClick={() => onSelectMatch(schedule.game)}>pick-schedule-game</button> : null)
}))
const ui = vi.hoisted(() => ({ confirm: vi.fn(async () => true) }))
vi.mock('../../ui', async (orig) => ({ ...(await orig()), confirmDialog: (...a) => ui.confirm(...a) }))

import MatchSetup from '../MatchSetup'
import { ScaleProvider } from '../../contexts/ScaleContext'

const Setup = (props) => <ScaleProvider><MatchSetup onStart={() => {}} onReturn={() => {}} {...props} /></ScaleProvider>
const queued = () => [...(store.tables.sync_queue?.values() || [])]
const drafts = () => [...(store.tables.match_setup?.values() || [])]
const PINS = { refereePin: '111111', homeTeamPin: '222222', awayTeamPin: '333333', homeTeamUploadPin: '444444', awayTeamUploadPin: '555555' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const matchUpdates = (key) => store.updates.filter(([table, , changes]) => table === 'matches' && key in changes)

const players = (teamId, base, prefix) => Array.from({ length: 6 }, (_, i) => [base + i, {
  id: base + i, teamId, number: i + 1, lastName: `${prefix}${i + 1}`, firstName: 'P', isCaptain: i === 0, dob: '01.01.2000'
}])

function storeMatch (extra = {}) {
  store.tables.matches = new Map([[1, {
    id: 1, status: 'setup', seed_key: 'match_1_setup', matchInfoConfirmedAt: '2026-11-01T10:00:00Z', connectionPinsQueuedAt: '2026-11-01T10:00:00Z',
    refereeConnectionEnabled: false, homeTeamConnectionEnabled: false, awayTeamConnectionEnabled: false,
    homeTeamId: 11, awayTeamId: 12, homeName: 'Alpha VC', awayName: 'Beta VC', homeShortName: 'ALP', awayShortName: 'BET',
    scheduledAt: '2026-11-20T18:00:00.000Z', game_n: 991501, league: '3L', hall: 'Halle A', city: 'Musterdorf', bestOf: 5,
    gamePin: '654321',
    bench_home: [{ role: 'Coach', firstName: 'Cora', lastName: 'Coach' }],
    bench_away: [{ role: 'Coach', firstName: 'Cleo', lastName: 'Coach' }],
    officials: [
      { role: '1st referee', firstName: 'Rita', lastName: 'Ref', country: 'CHE', dob: '01.01.1990' },
      { role: 'scorer', firstName: 'Sina', lastName: 'Scorer', country: 'CHE', dob: '02.02.2000' }
    ],
    ...PINS, ...extra
  }]])
  store.tables.teams = new Map([[11, { id: 11, name: 'Alpha VC', color: '#c00000' }], [12, { id: 12, name: 'Beta VC', color: '#0000c0' }]])
  store.tables.players = new Map([...players(11, 200, 'Alpha'), ...players(12, 300, 'Beta')])
}

beforeEach(() => {
  store.tables = {}
  store.nextId = 1000
  store.updates = []
  schedule.game = null
  auth.user = null
  ui.confirm.mockReset()
  ui.confirm.mockImplementation(async () => true)
  globalThis.ResizeObserver ||= class { observe() {} unobserve() {} disconnect() {} }
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

async function clickCoinToss () {
  const coinToss = await screen.findByRole('button', { name: 'matchSetup.coinToss' })
  await waitFor(() => expect(coinToss).not.toBeDisabled())
  fireEvent.click(coinToss)
}

// A match not created yet: Create match on the main view opens the info
// page, its Create match creates it
async function createMatch () {
  fireEvent.click(await screen.findByRole('button', { name: 'matchSetup.createMatch' }))
  const create = await screen.findByRole('button', { name: 'matchSetup.createMatch' })
  await waitFor(() => expect(create).not.toBeDisabled())
  fireEvent.click(create)
}

const NEW = { matchInfoConfirmedAt: null, connectionPinsQueuedAt: null }

const openInfo = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'common.edit' }))
  return screen.findByTestId('game-pin-block')
}
const ACCOUNT = { id: 'u-1', email: 'sina@example.ch', email_confirmed_at: '2026-11-01T00:00:00Z' }
const sendInfoCalls = (fetchMock) => fetchMock.mock.calls.filter(([url]) => url === 'https://backend.example/api/match/send-info')

describe('game PIN inside Match info', () => {
  beforeEach(() => { saved.download.mockClear(); alerts.show.mockClear() })

  it('guest: the PIN is one row on the Match info page, one download button saves PIN and match info, no mail controls', async () => {
    storeMatch()
    render(<Setup matchId={1} />)
    const block = await openInfo()
    expect(screen.getByTestId('game-pin')).toHaveTextContent('654321')
    // one row on the Match info page, below the five columns (game number etc.), not a box of the team cards
    expect(block.parentElement).toHaveTextContent('matchSetup.gameNumber')
    expect(block.previousElementSibling).toHaveTextContent('matchSetup.gameDetails')
    expect(screen.getAllByRole('button', { name: /download/i })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Download match info' })).toBeNull()
    fireEvent.click(screen.getByTestId('game-pin-download'))
    await waitFor(() => expect(saved.download).toHaveBeenCalledTimes(1))
    expect(saved.download.mock.calls[0][0]).toMatchObject({ pin: '654321', gameN: '991501', home: 'Alpha VC', away: 'Beta VC' })
    // the line under it says the file holds the PIN
    expect(block).toHaveTextContent('pinNotice.downloadHint')
    expect(screen.queryByTestId('game-pin-send-info')).toBeNull()
    expect(block.querySelector('input')).toBeNull()
  })

  it('signed in: same download button; one account button with the address, posts send-info without a PIN; no e-mail field', async () => {
    auth.user = ACCOUNT
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({ status: 200, json: async () => ({ success: true }) }))
    storeMatch()
    render(<Setup matchId={1} />)
    const block = await openInfo()
    expect(screen.getByRole('button', { name: 'Download PIN and match info' })).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('game-pin-download'))
    await waitFor(() => expect(saved.download.mock.calls[0]?.[0]).toMatchObject({ pin: '654321' }))
    const send = screen.getByTestId('game-pin-send-info')
    expect(send).toHaveTextContent('Send match info to sina@example.ch')
    expect(block.querySelector('input')).toBeNull()
    expect(block).toHaveTextContent('matchSetup.sendMatchInfoHint')
    fireEvent.click(send)
    await waitFor(() => expect(sendInfoCalls(fetchMock)).toHaveLength(1))
    const [, init] = sendInfoCalls(fetchMock)[0]
    expect(JSON.parse(init.body)).toEqual({ externalId: 'match_1_setup', lang: 'en' })
    expect(init.headers.Authorization).toBe('Bearer tok')
    await waitFor(() => expect(alerts.show).toHaveBeenCalledWith('Sent to sina@example.ch.', 'success'))
  })

  it('a failed send says so', async () => {
    auth.user = ACCOUNT
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({ status: 503, json: async () => ({ success: false, error: 'no mailer' }) }))
    storeMatch()
    render(<Setup matchId={1} />)
    await openInfo()
    fireEvent.click(screen.getByTestId('game-pin-send-info'))
    await waitFor(() => expect(alerts.show).toHaveBeenCalledWith('no mailer', 'error'))
  })

  it('offline: no send button, the download stays (a local file)', async () => {
    auth.user = ACCOUNT
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    storeMatch()
    render(<Setup matchId={1} />)
    await openInfo()
    expect(screen.queryByTestId('game-pin-send-info')).toBeNull()
    expect(screen.getByTestId('game-pin-download')).toBeInTheDocument()
  })

  it('an unconfirmed account gets no send button', async () => {
    auth.user = { ...ACCOUNT, email_confirmed_at: null }
    storeMatch()
    render(<Setup matchId={1} />)
    await openInfo()
    expect(screen.queryByTestId('game-pin-send-info')).toBeNull()
  })

  it('a test match has no PIN block', async () => {
    storeMatch({ test: true, gamePin: null, seed_key: null })
    render(<Setup matchId={1} />)
    fireEvent.click(await screen.findByRole('button', { name: 'common.edit' }))
    await screen.findByLabelText('matchSetup.hall')
    expect(screen.queryByTestId('game-pin-block')).toBeNull()
  })
})
