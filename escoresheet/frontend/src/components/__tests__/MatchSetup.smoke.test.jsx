/**
 * Smoke render of Match Setup: a new (empty) match and a created
 * (matchInfoConfirmedAt) match mount without throwing (a use-before-declare
 * crash once showed only "Something went wrong" in the browser), and the
 * once-per-match connection-PIN sync is queued only when it is needed.
 * The roster editor keeps a row in its place while its number is typed.
 * Choose players in the roster editor writes nothing before its Save.
 * A roster of more than 14 players is not ready for the coin toss.
 * "Add from club" (db/024, the device's copy): a bench official from anyone
 * of the club's lists, of either gender. An Einsatzliste and "Add from club"
 * take the shirt numbers of the side's saved team (owner 2026-11-19).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent, within } from '@testing-library/react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback) => String(typeof fallback === 'string' ? fallback : key),
    i18n: { language: 'en', changeLanguage: () => Promise.resolve() }
  })
}))
// confirmDialog resolves with what the test answers (UiHost is not mounted here)
const confirmAnswer = vi.hoisted(() => ({ ok: true, calls: [] }))
vi.mock('../../ui/uiStore.js', async (importOriginal) => ({
  ...(await importOriginal()),
  confirmDialog: vi.fn(async (opts) => { confirmAnswer.calls.push(opts); return confirmAnswer.ok })
}))
vi.mock('../../contexts/AlertContext', () => ({ useAlert: () => ({ showAlert: vi.fn(), showConfirm: vi.fn() }) }))
const auth = vi.hoisted(() => ({ user: null, access: undefined }))
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: auth.user, profile: null, getCachedProfile: () => null, access: auth.access }) }))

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
  auth.access = undefined
  globalThis.ResizeObserver ||= class { observe() {} unobserve() {} disconnect() {} }
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const PINS = { refereePin: '111111', homeTeamPin: '222222', awayTeamPin: '333333', homeTeamUploadPin: '444444', awayTeamUploadPin: '555555' }

describe('MatchSetup smoke render', () => {
  it('renders a new, empty match', async () => {
    store.tables.matches = new Map([[1, { id: 1, status: 'setup', seed_key: 'match_1_new', ...PINS }]])
    render(<Setup matchId={1} />)
    expect(await screen.findAllByText('matchSetup.date')).not.toHaveLength(0) // the match info card rendered
    expect(screen.queryByText(/Something went wrong/i)).toBeNull()
    expect(pinJobs()).toHaveLength(0) // not created yet: nothing on the server to update
  })

  // City, hall and league (the competition) showed CSS-capitalized text
  // while the match stored it as typed ("zürich" shown "Zürich"), and Title
  // Case placeholders ("Enter City"). Values are shown as typed (parity with
  // OpenBeach 872eb48).
  // A5-F9: a game number is digits only ('-5e3' was saved); the refusal is
  // named under the field and under the disabled Create button, in words
  it('a game number with letters or signs is named under the field, and Create match says what is missing', async () => {
    store.tables.matches = new Map([[1, { id: 1, status: 'setup', seed_key: 'match_1_gamen', ...PINS }]])
    render(<Setup matchId={1} />)
    fireEvent.click(await screen.findByRole('button', { name: 'matchSetup.createMatch' }))
    const gameN = await screen.findByLabelText('matchSetup.gameNumber')
    fireEvent.change(gameN, { target: { value: '-5e3' } })
    expect(gameN.value).toBe('-5e3')
    expect((await screen.findAllByText('matchSetup.validation.gameNumberDigits')).length).toBeGreaterThan(0)
    fireEvent.click(await screen.findByTestId('missing-confirmMatchInfo'))
    expect(screen.getByText(/matchSetup\.gameNumber: /)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'matchSetup.createMatch' }).hasAttribute('disabled')).toBe(true)
    // a team name longer than the limit is not typed through (A5-F8)
    const home = await screen.findByLabelText('common.homeTeam matchSetup.teamName')
    expect(home.maxLength).toBe(40)
    expect(await screen.findByLabelText('matchSetup.hall')).toHaveProperty('maxLength', 60)
  })

  it('city, hall and league are shown as typed (no CSS capitalize)', async () => {
    store.tables.matches = new Map([[1, { id: 1, status: 'setup', seed_key: 'match_1_new', ...PINS }]])
    render(<Setup matchId={1} />)
    // the match info form (opened from the info card)
    fireEvent.click(await screen.findByRole('button', { name: 'matchSetup.createMatch' }))
    for (const label of ['matchSetup.city', 'matchSetup.hall', 'matchSetup.league']) {
      const input = await screen.findByLabelText(label)
      expect(input.className).not.toMatch(/capitalize/)
      // nor on a wrapper of the field
      expect(input.closest('.capitalize')).toBeNull()
    }
  })

  it('renders a created match and queues its connection PINs once', async () => {
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', seed_key: 'match_1_conf', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeName: 'Home V', awayName: 'Away V', game_n: 991404, ...PINS
    }]])
    const first = render(<Setup matchId={1} />)
    await waitFor(() => expect(pinJobs()).toHaveLength(1))
    expect(pinJobs()[0].payload.id).toBe('match_1_conf')
    await waitFor(() => expect(store.tables.matches.get(1).connectionPinsQueuedAt).toBeTruthy())
    first.unmount()

    // Opened again: the PINs are already queued, no second server write
    render(<Setup matchId={1} />)
    await new Promise((r) => setTimeout(r, 50))
    expect(pinJobs()).toHaveLength(1)
    expect(screen.queryByText(/Something went wrong/i)).toBeNull()
  })

  // Official game on the home screen: the game picked from today's list fills
  // the new match's setup once its stored fields are in, and is used once
  it('a game picked on the home screen fills the new match\'s info page', async () => {
    store.tables.matches = new Map([[1, { id: 1, status: 'scheduled', ...PINS }]])
    const used = vi.fn()
    const game = { gameN: '930001', date: '2026-10-29', time: '18:00', home: 'VBC Musterdorf H1', away: 'VBC Other H1', league: '2L', hall: 'Halle Musterdorf', city: 'Zürich', bestOf: 5 }
    render(<Setup matchId={1} initialOfficialGame={game} onInitialOfficialGameUsed={used} />)
    // the info page opens first (its Back snapshot), then the game fills it
    await waitFor(() => expect(screen.getByLabelText('matchSetup.gameNumber')).toHaveValue('930001'))
    expect(screen.getByLabelText('matchSetup.hall')).toHaveValue('Halle Musterdorf')
    await waitFor(() => expect(used).toHaveBeenCalledTimes(1))
  })

  it('never over a created match', async () => {
    store.tables.matches = new Map([[1, { id: 1, status: 'setup', seed_key: 'match_1_conf', matchInfoConfirmedAt: '2026-10-06T10:00:00Z', homeName: 'Home V', awayName: 'Away V', game_n: 991404, ...PINS }]])
    const used = vi.fn()
    render(<Setup matchId={1} initialOfficialGame={{ gameN: '930001', home: 'X', away: 'Y' }} onInitialOfficialGameUsed={used} />)
    await waitFor(() => expect(used).toHaveBeenCalledTimes(1))
    expect(screen.queryByLabelText('matchSetup.gameNumber')).toBeNull() // the info page did not open
  })

  // Home's "As test": the schedule game fills the test match made for it; a
  // test match is pre-confirmed and local only, so no other picked game does
  it('a game picked as test fills the test match, a plain pick never does', async () => {
    store.tables.matches = new Map([[1, { id: 1, status: 'scheduled', test: true, seedKey: 'test-match-default-0123456789ab', matchInfoConfirmedAt: '2026-10-06T10:00:00Z', ...PINS }]])
    const used = vi.fn()
    const game = { gameN: '930001', date: '2026-10-29', time: '18:00', home: 'VBC Musterdorf H1', away: 'VBC Other H1', league: '2L', hall: 'Halle Musterdorf', city: 'Zürich', bestOf: 5 }
    const plain = render(<Setup matchId={1} initialOfficialGame={game} onInitialOfficialGameUsed={used} />)
    await waitFor(() => expect(used).toHaveBeenCalledTimes(1))
    expect(screen.queryByLabelText('matchSetup.gameNumber')).toBeNull()
    plain.unmount()

    render(<Setup matchId={1} initialOfficialGame={{ ...game, asTest: true }} onInitialOfficialGameUsed={used} />)
    await waitFor(() => expect(screen.getByLabelText('matchSetup.gameNumber')).toHaveValue('930001'))
    expect(screen.getByLabelText('matchSetup.hall')).toHaveValue('Halle Musterdorf')
  })

  // The final scoresheet by email (db/021): a referee's optional address is
  // saved with the match's officials (never public: officials are read by the
  // match's scorers only)
  it('a referee\'s address typed in the setup is saved with the officials', async () => {
    auth.user = { id: 'u1' } // a guest has no referee e-mail field (no final mail): the scorer is signed in here
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', seed_key: 'match_1_ref', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeTeamId: 11, awayTeamId: 12, homeName: 'Home V', awayName: 'Away V', homeShortName: 'HOM', awayShortName: 'AWA',
      scheduledAt: '2026-10-29T18:00:00.000Z', game_n: 991407, league: '3L', hall: 'Halle A', city: 'Zürich',
      officials: [
        { role: '1st referee', firstName: 'Rita', lastName: 'Ref', country: 'CHE', dob: '01.01.1990' },
        { role: 'scorer', firstName: 'Sara', lastName: 'Schreiber', country: 'CHE', dob: '123456' } // Save needs the scorer's licence
      ], ...PINS
    }]])
    store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
    render(<Setup matchId={1} />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'common.edit' }))[0])
    fireEvent.change(await screen.findByLabelText('matchSetup.referee1 matchSetup.refereeEmail'), { target: { value: ' Rita.Ref@Example.ch ' } })
    fireEvent.click(await screen.findByRole('button', { name: 'matchSetup.save' }))
    await waitFor(() => expect(store.tables.matches.get(1).officials.find((o) => o.role === '1st referee')?.email).toBe('rita.ref@example.ch'))
    const insert = queued().find((j) => j.resource === 'match' && j.action === 'insert')
    expect(insert.payload.officials.find((o) => o.role === '1st referee').email).toBe('rita.ref@example.ch')
  })

  // A Swiss match carries the licence beside each name, or a date of birth
  // typed with its dots (owner 2026-11-19): one field per official, a text
  // field (the iPad's numeric keypad has no "."), the licence kept as typed,
  // the date tidied; the scorer's value lifts the note and unblocks Save /
  // Create match (owner 23.11.2026: mandatory, blocking)
  it('a Swiss official\'s value is a licence or a date of birth; without the scorer\'s, Save / Create match stays disabled', async () => {
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', seed_key: 'match_1_lic', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeTeamId: 11, awayTeamId: 12, homeName: 'Home V', awayName: 'Away V', homeShortName: 'HOM', awayShortName: 'AWA',
      scheduledAt: '2026-10-29T18:00:00.000Z', game_n: 991408, league: '3L', hall: 'Halle A', city: 'Zürich',
      officials: [
        { role: '1st referee', firstName: 'Rita', lastName: 'Ref', country: 'CHE', dob: '01.01.1900' },
        { role: 'scorer', firstName: 'Sara', lastName: 'Schreiber', country: 'CHE', dob: '01.01.1900' }
      ], ...PINS
    }]])
    store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
    render(<Setup matchId={1} />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'common.edit' }))[0])
    const scorer = await screen.findByTestId('scorer-id')
    // one field, no separate licence input; text, not the numeric keypad
    expect(screen.queryByTestId('scorer-licence')).toBeNull()
    expect(scorer).toHaveAttribute('inputMode', 'text')
    expect(scorer).toHaveValue('') // the 01.01.1900 placeholder shows empty
    expect(screen.getByText('matchSetup.dobRequiredForCoinToss')).toBeTruthy()
    // mandatory: no Save / Create match without it (owner 23.11.2026)
    expect(screen.getByRole('button', { name: 'matchSetup.save' })).toBeDisabled()
    fireEvent.change(scorer, { target: { value: '123456' } })
    await waitFor(() => expect(screen.queryByText('matchSetup.dobRequiredForCoinToss')).toBeNull())
    expect(screen.getByRole('button', { name: 'matchSetup.save' })).not.toBeDisabled()
    const ref1 = screen.getByTestId('ref1-id')
    fireEvent.change(ref1, { target: { value: '14.3.2008' } })
    fireEvent.blur(ref1)
    await waitFor(() => expect(ref1).toHaveValue('14.03.2008'))
    fireEvent.click(await screen.findByRole('button', { name: 'matchSetup.save' }))
    await waitFor(() => expect(store.tables.matches.get(1).officials.find((o) => o.role === 'scorer')?.dob).toBe('123456'))
    expect(store.tables.matches.get(1).officials.find((o) => o.role === '1st referee').dob).toBe('14.03.2008')
    const insert = queued().find((j) => j.resource === 'match' && j.action === 'insert')
    // the server gets the licence as it is, a date as ISO
    expect(insert.payload.officials.find((o) => o.role === 'scorer').dob).toBe('123456')
    expect(insert.payload.officials.find((o) => o.role === '1st referee').dob).toBe('2008-03-14')
  })

  // An older match kept the scorer's licence in a field of its own: it shows
  // in the value field and still identifies the scorer
  it('an older match\'s scorer licence field shows in the value and identifies the scorer', async () => {
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', seed_key: 'match_1_old', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeTeamId: 11, awayTeamId: 12, homeName: 'Home V', awayName: 'Away V', homeShortName: 'HOM', awayShortName: 'AWA',
      scheduledAt: '2026-10-29T18:00:00.000Z', game_n: 991409, league: '3L', hall: 'Halle A', city: 'Zürich',
      officials: [{ role: 'scorer', firstName: 'Sara', lastName: 'Schreiber', country: 'CHE', dob: '', licence: '7654' }], ...PINS
    }]])
    store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
    render(<Setup matchId={1} />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'common.edit' }))[0])
    await waitFor(() => expect(screen.getByTestId('scorer-id')).toHaveValue('7654'))
    expect(screen.queryByText('matchSetup.dobRequiredForCoinToss')).toBeNull()
  })

  // A test match never reaches the cloud: saving its edited info once queued a
  // cloud insert marked test: false (and a cloud backup) under a new seed_key
  it('saving a test match\'s edited info queues nothing for the cloud', async () => {
    const { uploadBackupToCloud } = await import('../../utils/logger')
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', test: true, matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeTeamId: 11, awayTeamId: 12, homeName: 'Home V', awayName: 'Away V', homeShortName: 'HOM', awayShortName: 'AWA',
      scheduledAt: '2026-10-29T18:00:00.000Z', game_n: 991406, league: '3L', hall: 'Halle A', city: 'Zürich',
      officials: [{ role: 'scorer', firstName: 'Sara', lastName: 'Schreiber', country: 'CHE', dob: '123456' }], ...PINS // Save needs the scorer's licence
    }]])
    store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
    render(<Setup matchId={1} />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'common.edit' }))[0])
    fireEvent.change(await screen.findByLabelText('matchSetup.hall'), { target: { value: 'Halle B' } })
    fireEvent.click(await screen.findByRole('button', { name: 'matchSetup.save' }))
    await waitFor(() => expect(store.tables.matches.get(1).hall).toBe('Halle B'))
    expect(queued().filter((j) => j.resource === 'match' && j.action === 'insert')).toEqual([])
    expect(store.tables.matches.get(1).seed_key).toBeFalsy()
    await new Promise((r) => setTimeout(r, 20))
    expect(uploadBackupToCloud).not.toHaveBeenCalled()
  })

  // The colour picker's Custom tile: a hex picked there is saved on the team
  // and the match, and the team's shirt and number are drawn with it; a
  // saved colour that is none of the twelve presets selects the Custom tile.
  describe('custom team colour', () => {
    const created = (homeColor, awayColor = '#3b82f6') => {
      store.tables.matches = new Map([[1, {
        id: 1, status: 'setup', seed_key: 'match_1_col', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
        homeTeamId: 11, awayTeamId: 12, game_n: 991405, ...PINS
      }]])
      store.tables.teams = new Map([
        [11, { id: 11, name: 'Home V', color: homeColor }],
        [12, { id: 12, name: 'Away V', color: awayColor }]
      ])
    }
    const shirtsOf = (colour) => [...document.querySelectorAll('.shirt')].filter((el) => el.dataset.color === colour)
    const rgb = (hex) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`

    it('picking a custom hex saves it and the card shirt and number render with it', async () => {
      const { readableTextOn } = await import('../../utils/teamColours')
      created('#dc2626')
      render(<Setup matchId={1} />)
      // the stored team is loaded: a shirt in the default red shows before that
      await screen.findAllByText('Home V')
      await waitFor(() => expect(shirtsOf('#dc2626').length).toBeGreaterThan(0))
      fireEvent.click(shirtsOf('#dc2626')[0])
      const dialog = await screen.findByRole('dialog')
      fireEvent.click(dialog.querySelector('[data-custom-tile]'))
      fireEvent.change(screen.getByLabelText('matchSetup.customColourHex'), { target: { value: '#0E7490' } })
      fireEvent.click(screen.getByRole('button', { name: 'matchSetup.applyColour' }))

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      await waitFor(() => expect(store.tables.teams.get(11).color).toBe('#0e7490'))
      expect(store.tables.matches.get(1).homeColor).toBe('#0e7490')
      const shirt = shirtsOf('#0e7490')[0]
      expect(shirt).toBeTruthy()
      expect(shirt.querySelector('[data-part="body"]').getAttribute('fill')).toBe('#0e7490')
      expect(shirt.querySelector('.number').style.color).toBe(rgb(readableTextOn('#0e7490')))
      expect(shirtsOf('#dc2626')).toHaveLength(0)
    })

    it('a saved colour that is none of the presets selects the Custom tile, showing it', async () => {
      created('#7b1e2b')
      render(<Setup matchId={1} />)
      await waitFor(() => expect(shirtsOf('#7b1e2b').length).toBeGreaterThan(0))
      fireEvent.click(shirtsOf('#7b1e2b')[0])
      const dialog = await screen.findByRole('dialog')
      const custom = dialog.querySelector('[data-custom-tile]')
      expect(custom.getAttribute('aria-pressed')).toBe('true')
      expect(custom.getAttribute('aria-label')).toBe('matchSetup.customColour #7b1e2b')
      expect(custom.querySelector('.shirt').dataset.color).toBe('#7b1e2b')
      expect(dialog.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1)
    })

    it('a new match opens the picker on the red / light blue presets, not on Custom', async () => {
      const { DEFAULT_HOME_COLOUR, DEFAULT_AWAY_COLOUR, presetColour } = await import('../../utils/teamColours')
      expect(presetColour(DEFAULT_HOME_COLOUR)).toBeTruthy()
      expect(presetColour(DEFAULT_AWAY_COLOUR)).toBeTruthy()
      store.tables.matches = new Map([[1, { id: 1, status: 'setup', seed_key: 'match_1_new', ...PINS }]])
      render(<Setup matchId={1} />)
      for (const colour of ['#dc2626', '#3b82f6']) {
        await waitFor(() => expect(shirtsOf(colour).length).toBeGreaterThan(0))
        fireEvent.click(shirtsOf(colour)[0])
        const dialog = await screen.findByRole('dialog')
        expect(dialog.querySelector('[data-custom-tile]').getAttribute('aria-pressed'), colour).toBe('false')
        expect(within(dialog).getByRole('button', { name: `Select colour ${colour}` }).getAttribute('aria-pressed'), colour).toBe('true')
        fireEvent.keyDown(document, { key: 'Escape' })
        cleanup()
        render(<Setup matchId={1} />)
      }
      expect(shirtsOf('#ef4444')).toHaveLength(0)
    })

    it('two close team colours get the gentle note on the setup cards', async () => {
      created('#dc2626', '#e2001a')
      render(<Setup matchId={1} />)
      await waitFor(() => expect(shirtsOf('#e2001a').length).toBeGreaterThan(0))
      expect((await screen.findAllByText('matchSetup.closeToOtherTeamColour')).length).toBeGreaterThan(0)
    })
  })

  // Typing "1" then "5" in a row's number moved the row (demo recording,
  // 2026-10-21): it is sorted once focus leaves the list, so the Tab to its
  // last name stays on that player
  it('the roster editor keeps a row in place while its number is typed, and sorts when focus leaves the list', async () => {
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', seed_key: 'match_1_roster', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeTeamId: 11, awayTeamId: 12, game_n: 991406, ...PINS
    }]])
    store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
    store.tables.players = new Map([
      [201, { id: 201, teamId: 11, number: 2, lastName: 'Alpha', firstName: 'A' }],
      [202, { id: 202, teamId: 11, number: 5, lastName: 'Bravo', firstName: 'B' }],
      [203, { id: 203, teamId: 11, number: 8, lastName: 'Charlie', firstName: 'C' }],
      [204, { id: 204, teamId: 11, number: 11, lastName: 'Delta', firstName: 'D' }],
      [205, { id: 205, teamId: 11, number: 14, lastName: 'Echo', firstName: 'E' }]
    ])
    render(<Setup matchId={1} />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'matchSetup.editRoster' }))[0])
    const grid = await waitFor(() => {
      const g = document.querySelector('.roster-grid:not(.roster-add)')
      expect(g.querySelectorAll('input.cell-last')).toHaveLength(5)
      return g
    })
    const numbers = () => [...grid.querySelectorAll('input[aria-label="Player number"]')]
    const lastNames = () => [...grid.querySelectorAll('input.cell-last')].map((i) => i.value)
    expect(lastNames()).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'])

    const charlie = numbers()[2]
    charlie.focus()
    fireEvent.focusIn(charlie)
    fireEvent.change(charlie, { target: { value: '1' } })
    expect(lastNames()).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'])
    fireEvent.change(charlie, { target: { value: '15' } })
    expect(numbers()[2]).toBe(charlie)
    expect(charlie.value).toBe('15')
    // On to its last name (focus stays in the list): still Charlie's row
    const charlieLast = grid.querySelectorAll('input.cell-last')[2]
    fireEvent.focusOut(charlie, { relatedTarget: charlieLast })
    charlieLast.focus()
    expect(lastNames()).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'])
    expect(document.activeElement.value).toBe('Charlie')

    // Focus leaves the list: sorted by number
    fireEvent.focusOut(charlieLast, { relatedTarget: null })
    await waitFor(() => expect(lastNames()).toEqual(['Alpha', 'Bravo', 'Delta', 'Echo', 'Charlie']))
    expect(numbers().map((i) => i.value)).toEqual(['2', '5', '11', '14', '15'])
  })

  // Stress test 2026-10-25: '1.5' typed with a tablet keypad's '.' (meant as
  // 15) passed the editor and its Confirm; the cloud then refused every rally
  // that player served (events.serve_player is an integer column)
  it('a shirt number is kept as typed, named in words when refused, and Confirm refuses it', async () => {
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', seed_key: 'match_1_decimal', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeTeamId: 11, awayTeamId: 12, game_n: 991407, ...PINS
    }]])
    store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
    // (a number stored by an earlier version, a saved team or an import)
    store.tables.players = new Map([
      [201, { id: 201, teamId: 11, number: 2, lastName: 'Alpha', firstName: 'A' }],
      [202, { id: 202, teamId: 11, number: 7.5, lastName: 'Bravo', firstName: 'B' }],
      [203, { id: 203, teamId: 11, number: 8, lastName: 'Charlie', firstName: 'C' }]
    ])
    render(<Setup matchId={1} />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'matchSetup.editRoster' }))[0])
    const grid = await waitFor(() => {
      const g = document.querySelector('.roster-grid:not(.roster-add)')
      expect(g.querySelectorAll('input.cell-last')).toHaveLength(3)
      return g
    })
    const numbers = () => [...grid.querySelectorAll('input[aria-label="Player number"]')]

    // typed through a touch keyboard or pasted: kept as typed, and the row says why
    fireEvent.change(numbers()[0], { target: { value: '1.5' } })
    expect(numbers()[0].value).toBe('1.5')
    expect((await screen.findAllByText('matchSetup.validation.numberNotWhole')).length).toBeGreaterThan(0)
    fireEvent.change(numbers()[0], { target: { value: '0' } })
    expect(numbers()[0].value).toBe('0')
    expect((await screen.findAllByText('matchSetup.validation.numberRange')).length).toBeGreaterThan(0)
    // a number another player of the roster has: named as a duplicate
    fireEvent.change(numbers()[0], { target: { value: '8' } })
    expect(numbers()[0].value).toBe('8')
    expect((await screen.findAllByText('matchSetup.validation.numberDuplicate')).length).toBeGreaterThan(0)
    fireEvent.change(numbers()[0], { target: { value: '2.3' } })
    const addRow = document.querySelector('.roster-grid.roster-add') || document
    const addNumber = addRow.querySelector('input[aria-label="Player number"]')
    if (addNumber && !numbers().includes(addNumber)) {
      fireEvent.change(addNumber, { target: { value: '2.3' } })
      expect(addNumber.value).toBe('2.3')
    }
    // Bravo's stored 7.5 is still refused on Confirm
    fireEvent.change(numbers()[0], { target: { value: '3' } })

    fireEvent.click(screen.getByRole('button', { name: 'common.confirm' }))
    expect(await screen.findByText(/matchSetup.validation.fixIssues/)).toBeTruthy()
    expect(store.tables.players.get(201).number).toBe(2)
  })

  // Kader löschen wiped the roster at once, and Bestätigen saved the empty
  // roster without a word (A5-F6): the delete asks first, the save warns
  it('Kader löschen asks first, and Confirm warns before saving an empty roster', async () => {
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', seed_key: 'match_1_clear', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeTeamId: 11, awayTeamId: 12, game_n: 991408, ...PINS
    }]])
    store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
    store.tables.players = new Map([
      [201, { id: 201, teamId: 11, number: 1, lastName: 'Alpha', firstName: 'A' }],
      [202, { id: 202, teamId: 11, number: 2, lastName: 'Bravo', firstName: 'B' }],
      [203, { id: 203, teamId: 11, number: 3, lastName: 'Charlie', firstName: 'C' }]
    ])
    render(<Setup matchId={1} />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'matchSetup.editRoster' }))[0])
    const grid = await waitFor(() => {
      const g = document.querySelector('.roster-grid:not(.roster-add)')
      expect(g.querySelectorAll('input.cell-last')).toHaveLength(3)
      return g
    })
    // declined: the players stay
    confirmAnswer.ok = false
    confirmAnswer.calls = []
    fireEvent.click(document.querySelector('[data-testid="delete-roster-home"]'))
    await waitFor(() => expect(confirmAnswer.calls).toHaveLength(1))
    expect(confirmAnswer.calls[0].tone).toBe('danger')
    expect(confirmAnswer.calls[0].title).toBe('roster.confirmDeleteRoster')
    expect(grid.querySelectorAll('input.cell-last')).toHaveLength(3)
    // accepted: the roster is cleared, and Confirm warns that it is empty
    confirmAnswer.ok = true
    fireEvent.click(document.querySelector('[data-testid="delete-roster-home"]'))
    await waitFor(() => expect(document.querySelectorAll('.roster-grid:not(.roster-add) input.cell-last')).toHaveLength(0))
    confirmAnswer.ok = false
    confirmAnswer.calls = []
    fireEvent.click(screen.getByTestId('roster-confirm-home'))
    await waitFor(() => expect(confirmAnswer.calls).toHaveLength(1))
    expect(confirmAnswer.calls[0].title).toBe('roster.emptyRosterTitle')
    // declined: nothing is saved, the player rows are still gone only on screen
    expect(store.tables.players.get(201)).toBeTruthy()
  })

  // Retest R1 18.12.2026: Confirm on a roster that was empty already (nothing
  // changed) closed without a word; ten players without numbers were called
  // "no players"
  it('Confirm on an unchanged empty roster asks once (default: stay in the editor)', async () => {
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', seed_key: 'match_1_empty', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeTeamId: 11, awayTeamId: 12, game_n: 991409, ...PINS
    }]])
    store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
    store.tables.players = new Map([
      ...Array.from({ length: 10 }, (_, i) => [300 + i, { id: 300 + i, teamId: 12, number: null, lastName: `Away${i}`, firstName: 'X' }])
    ])
    render(<Setup matchId={1} />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'matchSetup.editRoster' }))[0])
    await screen.findByTestId('roster-confirm-home')
    confirmAnswer.ok = false
    confirmAnswer.calls = []
    fireEvent.click(screen.getByTestId('roster-confirm-home'))
    await waitFor(() => expect(confirmAnswer.calls).toHaveLength(1))
    expect(confirmAnswer.calls[0].title).toBe('roster.emptyRosterTitle')
    // declined: still in the editor
    expect(screen.getByTestId('roster-confirm-home')).toBeTruthy()
  })

  // Retest R1 18.12.2026 (A5-F7): a duplicate #7 in the editor made React log
  // "two children with the same key"
  it('the roster editor renders a duplicate number without a duplicate key', async () => {
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', seed_key: 'match_1_dup', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeTeamId: 11, awayTeamId: 12, game_n: 991410, ...PINS
    }]])
    store.tables.teams = new Map([[11, { id: 11, name: 'Home V', benchOfficials: [{ role: 'Coach', firstName: 'C', lastName: 'Coach' }] }], [12, { id: 12, name: 'Away V' }]])
    store.tables.players = new Map([
      [401, { id: 401, teamId: 11, number: 7, lastName: 'Sieben', firstName: 'A' }],
      [402, { id: 402, teamId: 11, number: 7, lastName: 'Doppelt', firstName: 'B' }]
    ])
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<Setup matchId={1} />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'matchSetup.editRoster' }))[0])
    await waitFor(() => expect(document.querySelectorAll('.roster-grid:not(.roster-add) input.cell-last')).toHaveLength(2))
    expect(errors.mock.calls.filter(c => String(c[0]).includes('same key'))).toEqual([])
    errors.mockRestore()
  })

  // Edit roster > Choose players > Use 3 of 5, then Back: the card showed 5
  // again, but the stored players were already the 3 (a reload, Continue
  // match and the coin toss read them)
  it('Choose players in the roster editor stores nothing before Save, so Back discards it', async () => {
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', seed_key: 'match_1_pool', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeTeamId: 11, awayTeamId: 12, game_n: 991407, ...PINS
    }]])
    store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
    const players = [
      [201, { id: 201, teamId: 11, number: 2, lastName: 'Alpha', firstName: 'A' }],
      [202, { id: 202, teamId: 11, number: 5, lastName: 'Bravo', firstName: 'B' }],
      [203, { id: 203, teamId: 11, number: 8, lastName: 'Charlie', firstName: 'C' }],
      [204, { id: 204, teamId: 11, number: 11, lastName: 'Delta', firstName: 'D' }],
      [205, { id: 205, teamId: 11, number: 14, lastName: 'Echo', firstName: 'E' }]
    ]
    store.tables.players = new Map(players)
    render(<Setup matchId={1} />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'matchSetup.editRoster' }))[0])
    await waitFor(() => expect(document.querySelectorAll('.roster-grid:not(.roster-add) input.cell-last')).toHaveLength(5))
    fireEvent.click(screen.getByTestId('choose-players-home'))
    const rows = await screen.findAllByTestId('player-pool-row')
    expect(rows).toHaveLength(5)
    // untick two
    fireEvent.click(rows[3])
    fireEvent.click(rows[4])
    fireEvent.click(screen.getByTestId('player-pool-apply'))
    await waitFor(() => expect(document.querySelectorAll('.roster-grid:not(.roster-add) input.cell-last')).toHaveLength(3))
    await new Promise((r) => setTimeout(r, 50))
    // nothing stored yet: the stored players are still the five
    expect([...store.tables.players.values()].map((p) => p.lastName)).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'])
  })

  // Choose players with 18 ticked only warned, and 18 players reached the
  // coin toss and the match (FIVB 4.1.1: at most 14)
  it.each([[14, 'scoreboard.complete'], [15, 'scoreboard.incomplete']])('a roster of %i players: the home card is %s', async (count, badge) => {
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', seed_key: 'match_1_max', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeTeamId: 11, awayTeamId: 12, game_n: 991408, ...PINS,
      bench_home: [{ role: 'Coach', firstName: 'Carla', lastName: 'Coach' }]
    }]])
    store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
    store.tables.players = new Map(Array.from({ length: count }, (_, i) => [300 + i, {
      id: 300 + i, teamId: 11, number: i + 1, lastName: `P${i + 1}`, firstName: 'X',
      isCaptain: i === 0, libero: i === count - 1 ? 'libero1' : i === count - 2 ? 'libero2' : ''
    }]))
    render(<Setup matchId={1} />)
    await screen.findAllByText('Home V')
    await waitFor(() => {
      // the team card's heading (the match info card names the team too)
      const heading = [...document.querySelectorAll('h1')].find((h) => h.textContent.includes('HOME V'))
      expect(heading.parentElement.querySelector('[aria-label^="scoreboard."]').getAttribute('aria-label')).toBe(badge)
    })
  })
  // db/024: the club's people on the device; a bench official may be anyone
  // of the club's lists (here a coach of the women's list on a men's game)
  it('Add from club fills a bench official\'s role from anyone of the club\'s lists', async () => {
    auth.user = { id: 'u1' }
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', seed_key: 'match_1_club', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeTeamId: 11, awayTeamId: 12, game_n: 991409, ...PINS,
      bench_home: [{ role: 'Coach', firstName: 'Carla', lastName: 'Coach', dob: '' }]
    }]])
    store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
    store.tables.club_players = new Map([['c1', {
      clubId: 'c1', clubName: 'VBC Home', teamNames: ['Home V'], teamGenders: { 'Home V': 'm' }, userId: 'u1', fetchedAt: '2026-11-09T10:00:00Z',
      players: [{ sv_number: '100003', last_name: 'Probe', first_name: 'Marco', dob: '2001-11-02', gender: 'm' }],
      people: [
        { sv_number: '100003', last_name: 'Probe', first_name: 'Marco', dob: '2001-11-02', gender: 'm', lists: ['players'] },
        { sv_number: '200001', last_name: 'Trainer', first_name: 'Tina', dob: '1980-03-04', gender: 'f', lists: ['coaches'] }
      ]
    }]])
    render(<Setup matchId={1} />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'matchSetup.editRoster' }))[0])
    fireEvent.click(await screen.findByTestId('bench-from-club-home'))
    const picker = await screen.findByTestId('club-picker')
    expect(picker.dataset.mode).toBe('officials')
    const rows = within(picker).getAllByTestId('club-picker-row')
    expect(rows.map((r) => r.textContent.includes('Trainer Tina'))).toEqual([false, true])
    // the first role nobody holds
    expect(within(picker).getByTestId('club-picker-role').value).toBe('Assistant Coach 1')
    fireEvent.click(within(rows[1]).getByRole('radio'))
    fireEvent.click(screen.getByTestId('club-picker-add'))
    await waitFor(() => expect([...document.querySelectorAll('.bench-grid input.cell-last')].map((i) => i.value)).toEqual(['Coach', 'Trainer']))
    expect([...document.querySelectorAll('.bench-grid input.cell-first')].map((i) => i.value)).toEqual(['Carla', 'Tina'])
    // the players' picker: the players list, no gender note
    fireEvent.click(screen.getByTestId('add-from-club-home'))
    const players = await screen.findByTestId('club-picker')
    expect(players.dataset.mode).toBe('players')
    expect(within(players).getAllByTestId('club-picker-row')).toHaveLength(1)
    expect(players.textContent).not.toMatch(/clubPlayers\.only/)
  })

  // Shields (owner 2026-11-10): green, someone of the club's uploaded lists
  // (by name and date of birth); gray, typed by hand or kept by hand; the
  // gray shield links the row to someone uploaded
  it('shows a shield on each roster and bench row; the gray one links the row', async () => {
    auth.user = { id: 'u1' }
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', seed_key: 'match_1_shields', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeTeamId: 11, awayTeamId: 12, game_n: 991410, ...PINS,
      bench_home: [{ role: 'Coach', firstName: 'Tina', lastName: 'Trainr', dob: '' }]
    }]])
    store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
    store.tables.players = new Map([
      [401, { id: 401, teamId: 11, number: 1, lastName: 'Probe', firstName: 'Marco', dob: '02.11.2001', libero: '' }],
      [402, { id: 402, teamId: 11, number: 2, lastName: 'Hand', firstName: 'Hans', dob: '', libero: '' }],
      [403, { id: 403, teamId: 11, number: 3, lastName: 'Neu', firstName: 'Nina', dob: '', libero: '' }]
    ])
    store.tables.club_players = new Map([['c1', {
      clubId: 'c1', clubName: 'VBC Home', teamNames: ['Home V'], teamGenders: { 'Home V': 'm' }, userId: 'u1', fetchedAt: '2026-11-10T10:00:00Z',
      players: [
        { sv_number: '100003', last_name: 'Probe', first_name: 'Marco', dob: '2001-11-02', gender: 'm', manual: false },
        { sv_number: '400001', last_name: 'Hand', first_name: 'Hans', dob: null, gender: 'm', manual: true }
      ],
      people: [
        { sv_number: '100003', last_name: 'Probe', first_name: 'Marco', dob: '2001-11-02', gender: 'm', manual: false, lists: ['players'] },
        { sv_number: '400001', last_name: 'Hand', first_name: 'Hans', dob: null, gender: 'm', manual: true, lists: ['players'] },
        { sv_number: '200001', last_name: 'Trainer', first_name: 'Tina', dob: '1980-03-04', gender: 'f', manual: false, lists: ['coaches'] }
      ]
    }]])
    render(<Setup matchId={1} />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'matchSetup.editRoster' }))[0])
    const shields = (sel) => [...document.querySelectorAll(`${sel} [data-testid="club-shield"]`)].map((x) => x.dataset.shield)
    await waitFor(() => expect(shields('.roster-grid')).toEqual(['club', 'manual', 'hand']))
    expect(shields('.bench-grid')).toEqual(['hand'])
    // the coach typed "Trainr": linked to Tina of the coaches list
    fireEvent.click(document.querySelector('.bench-grid [data-testid="club-shield"]'))
    const picker = await screen.findByTestId('club-picker')
    expect(picker.dataset.mode).toBe('link')
    // "Trainr" finds nobody: the search starts empty, with everyone uploaded
    expect(within(picker).getByTestId('club-picker-search').value).toBe('')
    expect(within(picker).getAllByTestId('club-picker-row').map((r) => r.textContent)).toEqual([expect.stringContaining('Probe Marco'), expect.stringContaining('Trainer Tina')])
    fireEvent.change(within(picker).getByTestId('club-picker-search'), { target: { value: 'Tina' } })
    fireEvent.click(within(within(picker).getAllByTestId('club-picker-row')[0]).getByRole('radio'))
    fireEvent.click(screen.getByTestId('club-picker-add'))
    await waitFor(() => expect([...document.querySelectorAll('.bench-grid input.cell-last')].map((i) => i.value)).toEqual(['Trainer']))
    expect(shields('.bench-grid')).toEqual(['club'])
    // the link brings the club person's licence, never a date of birth
    expect(document.querySelector('.bench-grid .cell-dob input').value).toBe('200001')
  })

  // Owner 2026-11-19: "delete test roster from official games (anything but
  // test and easy)"
  it.each([[true, true], [false, false]])('a match with test: %s offers "Load test roster": %s', async (test, shown) => {
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', test, seed_key: test ? null : 'match_1_testroster', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeTeamId: 11, awayTeamId: 12, game_n: 991411, ...PINS
    }]])
    store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
    render(<Setup matchId={1} />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'matchSetup.editRoster' }))[0])
    await screen.findByText('roster.deleteRoster')
    expect(!!screen.queryByTestId('load-test-roster-home')).toBe(shown)
  })

  // Owner 2026-11-19: "for switzerland: import only the licence number from
  // the einsatzliste": a typed value in the roster is a licence or a date
  it('a Swiss roster row takes a licence or a date of birth in its value field', async () => {
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', seed_key: 'match_1_value', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeTeamId: 11, awayTeamId: 12, game_n: 991412, ...PINS
    }]])
    store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
    store.tables.players = new Map([
      [501, { id: 501, teamId: 11, number: 1, lastName: 'Licenz', firstName: 'Lea', dob: '', libero: '' }],
      [502, { id: 502, teamId: 11, number: 2, lastName: 'Datum', firstName: 'Dana', dob: '', libero: '' }]
    ])
    render(<Setup matchId={1} />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'matchSetup.editRoster' }))[0])
    await waitFor(() => expect(document.querySelectorAll('.roster-grid:not(.roster-add) .cell-dob input')).toHaveLength(2))
    const [a, b] = document.querySelectorAll('.roster-grid:not(.roster-add) .cell-dob input')
    expect(a).toHaveAttribute('inputMode', 'text')
    fireEvent.change(a, { target: { value: '123456' } })
    fireEvent.change(b, { target: { value: '14.03.2008' } })
    fireEvent.blur(b)
    await waitFor(() => expect(b).toHaveValue('14.03.2008'))
    expect(a).toHaveValue('123456')
  })

  // Owner 2026-11-19: the server keeps each official match's numbers in the
  // team's saved team; the device's copy fills them into an Einsatzliste
  // (none on the list) and into "Add from club", never a number taken
  it('an Einsatzliste and Add from club take the numbers of the side\'s saved team', async () => {
    auth.user = { id: 'u1' }
    auth.access = { canReadTeams: true, canScore: true }
    store.tables.matches = new Map([[1, {
      id: 1, status: 'setup', seed_key: 'match_1_numbers', matchInfoConfirmedAt: '2026-10-06T10:00:00Z',
      homeTeamId: 11, awayTeamId: 12, game_n: 991410, ...PINS
    }]])
    store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
    // the saved team on the device, fresh (no download)
    store.tables.saved_teams_meta = new Map([['bundle', { key: 'bundle', userId: 'u1', version: '1', fetchedAt: new Date().toISOString(), competitions: [] }]])
    store.tables.saved_teams = new Map([['st1', {
      id: 'st1', name: 'Home V', svrzTeamName: 'Home V', nameKey: 'home v', svrzKey: 'home v',
      competition: { id: 'c1', season: '2026/27', archived: false, sport: 'indoor' },
      players: [
        { id: 'p1', number: 9, first_name: 'Marco', last_name: 'Probe', license_number: '100003', active: true },
        { id: 'p2', number: 4, first_name: 'Lea', last_name: 'Müller', license_number: null, active: true },
        { id: 'p3', number: 12, first_name: 'Ida', last_name: 'Taken', license_number: '100005', active: true }
      ],
      staff: []
    }]])
    store.tables.club_players = new Map([['c1', {
      clubId: 'c1', clubName: 'VBC Home', teamNames: ['Home V'], teamGenders: { 'Home V': 'm' }, userId: 'u1', fetchedAt: '2026-11-09T10:00:00Z',
      players: [{ sv_number: '100005', last_name: 'Taken', first_name: 'Ida', gender: null }],
      people: [{ sv_number: '100005', last_name: 'Taken', first_name: 'Ida', gender: null, lists: ['players'] }]
    }]])
    const { parseRosterPdf } = await import('../../utils/parseRosterPdf')
    parseRosterPdf.mockResolvedValue({
      players: [
        { firstName: 'Marco', lastName: 'Probe', licence: '100003', number: null },
        // by name (accents aside), no licence on the saved team
        { firstName: 'Lea', lastName: 'Muller', licence: '100004', number: null },
        { firstName: 'Neu', lastName: 'Unbekannt', licence: '100006', number: null },
        // the list's own number stays
        { firstName: 'Own', lastName: 'Number', licence: '100007', number: 12 }
      ],
      coach: null, ac1: null, ac2: null
    })
    render(<Setup matchId={1} />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'matchSetup.editRoster' }))[0])
    const input = await waitFor(() => {
      const el = document.querySelector('input[type="file"][accept=".pdf"]')
      expect(el).toBeTruthy()
      return el
    })
    // an official game opens Roster import on Remote: the PDF way
    fireEvent.click(screen.getByRole('radio', { name: 'matchSetup.rosterImport.pdf' }))
    fireEvent.change(input, { target: { files: [new File(['%PDF'], 'einsatzliste.pdf', { type: 'application/pdf' })] } })
    fireEvent.click(await screen.findByRole('button', { name: 'matchSetup.importPdf' }))
    const lastNames = () => [...document.querySelectorAll('.roster-grid:not(.roster-add) input.cell-last')].map((i) => i.value)
    const numbersOf = () => [...document.querySelectorAll('.roster-grid:not(.roster-add) input[aria-label="Player number"]')].map((i) => i.value)
    await waitFor(() => expect(lastNames()).toHaveLength(4))
    const byName = Object.fromEntries(lastNames().map((n, i) => [n, numbersOf()[i]]))
    expect(byName).toEqual({ Probe: '9', Muller: '4', Unbekannt: '', Number: '12' })
    // "Add from club": the saved team's 12 is taken in the roster: none
    fireEvent.click(screen.getByTestId('add-from-club-home'))
    const picker = await screen.findByTestId('club-picker')
    expect(picker.textContent).toContain('clubPlayers.shirtNumber')
    fireEvent.click(within(picker).getAllByRole('checkbox')[0])
    fireEvent.click(screen.getByTestId('club-picker-add'))
    await waitFor(() => expect(lastNames()).toContain('Taken'))
    const after = Object.fromEntries(lastNames().map((n, i) => [n, numbersOf()[i]]))
    expect(after.Taken).toBe('')
  })
})
