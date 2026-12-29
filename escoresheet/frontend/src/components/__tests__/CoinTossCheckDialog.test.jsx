// The coin toss's check (owner 08.12.2026): a scorer put the teams on the
// wrong sides at the coin toss and saw it only at the first serve. "Confirm
// coin toss result" now asks first, with Team A and Team B, the side each is
// on (Team A left, as the page shows them) and who serves first. Cancel
// leaves the page as it was; Confirm confirms the toss as before.
// On the real page over the app's real Dexie database (fake IndexedDB).
// Made-up names.
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { render, fireEvent, waitFor, cleanup, screen, within } from '@testing-library/react'

vi.mock('../../utils/preMatchChecks', () => ({
  runConnectionChecks: async () => [],
  checksOutcome: () => 'offline',
  readOfflineMode: () => true
}))
vi.mock('../../utils/scoresheetUploader', () => ({ uploadScoresheetAsync: () => {} }))
vi.mock('../../utils/logger', () => ({ uploadBackupToCloud: () => {}, uploadLogsToCloud: () => {} }))

import '../../i18n'
import i18n from '../../i18n'
import { AlertProvider } from '../../contexts/AlertContext'
import { ScaleProvider } from '../../contexts/ScaleContext'
import { UiHost, getConfirmSnapshot, settleConfirm } from '../../ui'
import { db } from '../../db/db'
import CoinToss from '../CoinToss'

let saved
beforeAll(async () => {
  saved = { fetch: globalThis.fetch, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.fetch = vi.fn(() => Promise.reject(new TypeError('offline (test)')))
  globalThis.IS_REACT_ACT_ENVIRONMENT = false
  globalThis.ResizeObserver ||= class { observe () {} unobserve () {} disconnect () {} }
  await i18n.changeLanguage('en')
})
beforeEach(async () => {
  cleanup()
  // a question the test before left open (the queue is the module's)
  for (let open; (open = getConfirmSnapshot());) settleConfirm(open.id, false)
  await Promise.all(db.tables.map(t => t.clear()))
})
afterAll(() => {
  cleanup()
  globalThis.fetch = saved.fetch
  globalThis.IS_REACT_ACT_ENVIRONMENT = saved.act
})

async function storeMatch (extra = {}) {
  const homeTeamId = await db.teams.add({ name: 'VBC Nord', shortName: 'NOR' })
  const awayTeamId = await db.teams.add({ name: 'VBC Süd', shortName: 'SUD' })
  const players = (teamId, last) => Array.from({ length: 7 }, (_, i) => ({
    teamId, number: i + 1, lastName: `${last}${i + 1}`, firstName: 'X', isCaptain: i === 0, dob: '15.06.2003'
  }))
  await db.players.bulkAdd([...players(homeTeamId, 'Nord'), ...players(awayTeamId, 'Sued')])
  return db.matches.add({
    status: 'scheduled', coinTossConfirmed: false, createdAt: new Date().toISOString(),
    homeTeamId, awayTeamId, hall: 'Halle Mitte', city: 'Zürich', league: '2L', scheduledAt: '2026-12-08T17:00:00.000Z',
    officials: [
      { role: '1st referee', firstName: 'Rita', lastName: 'Pfiff' },
      { role: 'scorer', firstName: 'Sam', lastName: 'Schreiber', dob: '12.04.1990' }
    ],
    bench_home: [{ role: 'Coach', firstName: 'Carla', lastName: 'Coach', dob: '01.01.1975' }],
    bench_away: [{ role: 'Coach', firstName: 'Dora', lastName: 'Trainer', dob: '03.05.1980' }],
    ...extra
  })
}

const Page = (props) => (
  <ScaleProvider><AlertProvider><CoinToss onConfirm={() => {}} onBack={() => {}} {...props} /><UiHost /></AlertProvider></ScaleProvider>
)
const loaded = () => waitFor(() => {
  expect(screen.getAllByText('VBC Nord').length).toBeGreaterThan(0)
  expect(screen.getAllByText('VBC Süd').length).toBeGreaterThan(0)
})
const confirmToss = async () => fireEvent.click(await screen.findByRole('button', { name: 'Confirm coin toss result' }))
const dialog = () => screen.findByRole('dialog', { name: 'Is the coin toss right?' })

// The away team won the toss and took the left (Team A), the home team serves
const AWAY_LEFT_HOME_SERVES = { coinTossDraft: { teamA: 'away', serveA: false } }

describe('coin toss: the check before it is confirmed', () => {
  it('shows Team A on the left, Team B on the right and who serves first', async () => {
    const id = await storeMatch(AWAY_LEFT_HOME_SERVES)
    render(<Page matchId={id} />)
    await loaded()
    await confirmToss()

    const d = await dialog()
    expect(within(d).getByTestId('coin-toss-check-left').textContent).toBe('LeftTeam AVBC Süd')
    expect(within(d).getByTestId('coin-toss-check-right').textContent).toBe('RightTeam BVBC Nord')
    expect(within(d).getByTestId('coin-toss-check-serve').textContent).toBe('First serve: Team B · VBC Nord')
    // the arrow points to that team's side
    expect(within(within(d).getByTestId('coin-toss-check-serve')).getByRole('img').getAttribute('aria-label')).toBe('Right')
    expect(within(d).getByText("Seen from the scorer's table.")).toBeTruthy()
    // Confirm is the primary button and has the focus; Cancel beside it
    expect(within(d).getByRole('button', { name: 'Confirm' })).toBe(document.activeElement)
    expect(within(d).getByRole('button', { name: 'Cancel' })).toBeTruthy()
    // nothing stored while it asks
    expect((await db.matches.get(id)).coinTossConfirmed).toBe(false)
  })

  it('follows Switch sides and Switch serve', async () => {
    const id = await storeMatch()
    render(<Page matchId={id} />)
    await loaded()
    fireEvent.click(await screen.findByRole('button', { name: 'Switch sides' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Switch serve' }))
    await confirmToss()

    const d = await dialog()
    expect(within(d).getByTestId('coin-toss-check-left').textContent).toContain('VBC Süd')
    expect(within(d).getByTestId('coin-toss-check-right').textContent).toContain('VBC Nord')
    expect(within(d).getByTestId('coin-toss-check-serve').textContent).toBe('First serve: Team B · VBC Nord')
  })

  it('Cancel (and Escape) leaves the coin toss page as it was', async () => {
    const id = await storeMatch(AWAY_LEFT_HOME_SERVES)
    const onConfirm = vi.fn()
    render(<Page matchId={id} onConfirm={onConfirm} />)
    await loaded()
    const before = await db.matches.get(id)

    await confirmToss()
    fireEvent.click(within(await dialog()).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await confirmToss()
    await dialog()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    expect(await db.matches.get(id)).toEqual(before)
    expect(await db.events.count()).toBe(0)
    expect(await db.sets.count()).toBe(0)
    expect(onConfirm).not.toHaveBeenCalled()
    // still the coin toss, its buttons as before
    expect(screen.getByRole('button', { name: 'Confirm coin toss result' }).disabled).toBe(false)
    expect(screen.getByRole('button', { name: 'Switch sides' }).disabled).toBe(false)
  })

  it('Confirm confirms the coin toss as shown', async () => {
    const id = await storeMatch(AWAY_LEFT_HOME_SERVES)
    const onConfirm = vi.fn()
    render(<Page matchId={id} onConfirm={onConfirm} />)
    await loaded()
    await confirmToss()
    fireEvent.click(within(await dialog()).getByRole('button', { name: 'Confirm' }))

    await waitFor(async () => expect((await db.matches.get(id)).coinTossConfirmed).toBe(true))
    expect(await db.matches.get(id)).toMatchObject({ coinTossTeamA: 'away', coinTossTeamB: 'home', coinTossServeA: false, coinTossServeB: true, firstServe: 'home' })
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith(id), { timeout: 10000 })
  })
})
