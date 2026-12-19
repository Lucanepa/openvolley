// The Einsatzliste PDF import in the real roster editor (MatchSetup), the
// parse faked: a PDF with no player rows, and a normal list.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent, within } from '@testing-library/react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback) => String(typeof fallback === 'string' ? fallback : key),
    i18n: { language: 'en', changeLanguage: () => Promise.resolve() }
  })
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
const pdf = vi.hoisted(() => ({ result: null }))
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '/w.mjs' }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '/wl.mjs' }))
// the parse is faked; its error texts and codes are the real ones
vi.mock('../../utils/parseRosterPdf', async (importOriginal) => ({ ...(await importOriginal()), parseRosterPdf: vi.fn(async () => pdf.result) }))

import MatchSetup from '../../components/MatchSetup'
import { ScaleProvider } from '../../contexts/ScaleContext'
import { getConfirmSnapshot, settleConfirm } from '../../ui/uiStore.js'

const Setup = (props) => <ScaleProvider><MatchSetup onStart={() => {}} onReturn={() => {}} {...props} /></ScaleProvider>
const PINS = { refereePin: '111111', homeTeamPin: '222222', awayTeamPin: '333333', homeTeamUploadPin: '444444', awayTeamUploadPin: '555555' }
function seed () {
  store.tables.matches = new Map([[1, {
    id: 1, status: 'setup', test: true, seed_key: null, matchInfoConfirmedAt: '2026-11-27T10:00:00Z',
    homeTeamId: 11, awayTeamId: 12, game_n: null, ...PINS,
    bench_home: [{ role: 'Coach', firstName: 'Old', lastName: 'Coach', dob: '' }]
  }]])
  store.tables.teams = new Map([[11, { id: 11, name: 'Home V' }], [12, { id: 12, name: 'Away V' }]])
  store.tables.players = new Map([
    [201, { id: 201, teamId: 11, number: 10, lastName: 'Vorher', firstName: 'Vera', dob: '', libero: 'libero1', isCaptain: false }],
    [202, { id: 202, teamId: 11, number: 11, lastName: 'Bisher', firstName: 'Ben', dob: '', libero: '', isCaptain: true }]
  ])
}
const lastNames = () => [...document.querySelectorAll('.roster-grid:not(.roster-add) input.cell-last')].map((i) => i.value)
const benchLast = () => [...document.querySelectorAll('.bench-grid .bench-grid-row:not(.grid-header) input.cell-last')].map((i) => i.value)
async function importPdf () {
  render(<Setup matchId={1} />)
  fireEvent.click((await screen.findAllByRole('button', { name: 'matchSetup.editRoster' }))[0])
  await screen.findByTestId('roster-import-home')
  await waitFor(() => expect(lastNames()).toEqual(['Vorher', 'Bisher']))
  expect(benchLast()).toContain('Coach')
  fireEvent.click(screen.getByRole('radio', { name: 'matchSetup.rosterImport.pdf' }))
  const input = document.querySelector('input[type="file"][accept=".pdf"]')
  fireEvent.change(input, { target: { files: [new File(['%PDF'], 'list.pdf', { type: 'application/pdf' })] } })
  fireEvent.click(await screen.findByRole('button', { name: 'matchSetup.importPdf' }))
}

beforeEach(() => {
  store.tables = {}
  store.nextId = 1000
  auth.user = null
  auth.access = undefined
  localStorage.removeItem('ov.rosterImportMode')
  globalThis.ResizeObserver ||= class { observe() {} unobserve() {} disconnect() {} }
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('PDF import in the roster editor', () => {
  it('a PDF with no player rows (a scan, the wrong file) is refused: roster and bench stay', async () => {
    seed()
    pdf.result = { players: [], coach: null, ac1: null, ac2: null }
    await importPdf()
    await waitFor(() => expect(screen.getByText('rosterPdf.noPlayers')).toBeTruthy())
    expect(lastNames()).toEqual(['Vorher', 'Bisher'])
    expect(benchLast()).toContain('Coach')
    expect(screen.queryByText('matchSetup.modals.successfullyImported')).toBeNull()
  })

  it('a 2-player Einsatzliste still replaces the roster', async () => {
    seed()
    pdf.result = { players: [
      { number: null, licence: '123456', firstName: 'Marco', lastName: 'Muster', dob: '14/03/2004', isLfp: false },
      { number: null, licence: '234567', firstName: 'Luca', lastName: 'Beispiel', dob: '02/07/1999', isLfp: false }
    ], coach: null, ac1: null, ac2: null }
    await importPdf()
    await waitFor(() => expect(lastNames()).toEqual(['Muster', 'Beispiel']))
  })
})
