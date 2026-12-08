import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

// owner 2026-12-08: "sweep whole manager and check that every list etc has a
// selector/filter/dropdown", "and also add search functions all above there"

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k, o) => (typeof o === 'string' ? o : k), i18n: { language: 'en' } }) }))

const api = vi.hoisted(() => ({
  admin: { listOfficialGames: vi.fn(), listMatches: vi.fn(), listAccounts: vi.fn(), listInvites: vi.fn() },
  clubs: { list: vi.fn() }
}))
vi.mock('../../lib/accountApi', async (orig) => ({ ...(await orig()), admin: { ...(await orig()).admin, ...api.admin }, clubsApi: api.clubs }))

import OfficialGamesPanel from '../manage/OfficialGamesPanel'
import ClosedMatchesPanel from '../manage/ClosedMatchesPanel'
import AccountsPanel from '../manage/AccountsPanel'
import InvitesPanel from '../manage/InvitesPanel'

const ok = (data) => ({ data, error: null, status: 200 })

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  api.admin.listOfficialGames.mockResolvedValue(ok({ games: [] }))
  api.admin.listMatches.mockResolvedValue(ok({ matches: [] }))
  api.admin.listAccounts.mockResolvedValue(ok({ accounts: [] }))
  api.clubs.list.mockResolvedValue(ok({ clubs: [] }))
})

describe('the lists the server filters send the region picked (kept on the device)', () => {
  it('Games', async () => {
    render(<OfficialGamesPanel />)
    fireEvent.change(await screen.findByTestId('games-region'), { target: { value: 'SVRBESO' } })
    await waitFor(() => expect(api.admin.listOfficialGames).toHaveBeenLastCalledWith(expect.objectContaining({ region: 'SVRBESO' })))
  })
  it('Matches', async () => {
    localStorage.setItem('ov.listRegion', 'SVRZ')
    render(<ClosedMatchesPanel />)
    expect(await screen.findByTestId('matches-region')).toHaveValue('SVRZ')
    await waitFor(() => expect(api.admin.listMatches).toHaveBeenLastCalledWith(expect.objectContaining({ region: 'SVRZ' })))
  })
  it('Accounts (OpenVolley only)', async () => {
    const { unmount } = render(<AccountsPanel selfId="me" app="indoor" />)
    fireEvent.change(await screen.findByTestId('accounts-region'), { target: { value: 'SVRV' } })
    await waitFor(() => expect(api.admin.listAccounts).toHaveBeenCalledWith(expect.objectContaining({ region: 'SVRV' })))
    unmount()
    render(<AccountsPanel selfId="me" app="beach" />)
    await waitFor(() => expect(api.admin.listAccounts).toHaveBeenCalled())
    expect(screen.queryByTestId('accounts-region')).toBeNull()
  })
})

describe('lists the server cuts: a per-page choice and "Show N more"', () => {
  it('Matches asks for one page, then for the next with Show more', async () => {
    localStorage.setItem('ov.pageSize', '5')
    const rows = (n) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, external_id: `x${i}`, status: 'final', home_name: `Home ${i}`, away_name: 'Away', closed_at: '2026-12-05T15:00:00Z', sport: 'indoor' }))
    api.admin.listMatches.mockImplementation(async ({ limit }) => ok({ matches: rows(Math.min(limit, 7)) }))
    render(<ClosedMatchesPanel />)
    await waitFor(() => expect(api.admin.listMatches).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 5 })))
    fireEvent.click(await screen.findByTestId('matches-page-more'))
    await waitFor(() => expect(api.admin.listMatches).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 10 })))
    // 7 came back for 10: nothing more
    await waitFor(() => expect(screen.queryByTestId('matches-page-more')).toBeNull())
  })
})

describe('Official games', () => {
  it('says when the window holds more games than the answer (owner 2026-12-08: "1000 or no more than 1000?")', async () => {
    const g = (n) => ({ game_number: String(n), datetime: '2026-12-10T18:00:00', team_home: 'A', team_away: 'B', league: '3L', claim: null })
    api.admin.listOfficialGames.mockResolvedValue(ok({ games: [g(1), g(2)], total: 6000 }))
    render(<OfficialGamesPanel />)
    expect(await screen.findByTestId('games-cut')).toHaveTextContent('manage.games.cut')
  })
})

describe('the invite codes list', () => {
  it('a region drop-down (the code\'s club) and a search', async () => {
    api.admin.listInvites.mockResolvedValue(ok({ invites: [
      { id: 'i1', code_hint: 'AB', label: 'Scorers 2026', club: 'KSC Wiedikon', club_region: 'SVRZ', role: 'scorer', sport: 'indoor', uses: 0, state: 'active' },
      { id: 'i2', code_hint: 'CD', label: 'Referees', club: 'Volley Solothurn', club_region: 'SVRBESO', role: 'referee', sport: 'indoor', uses: 0, state: 'active' }
    ] }))
    render(<InvitesPanel app="indoor" />)
    fireEvent.change(await screen.findByTestId('invites-filter-region'), { target: { value: 'SVRBESO' } })
    expect(screen.queryByText('Scorers 2026')).toBeNull()
    expect(screen.getByText('Referees')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('invites-filter-region'), { target: { value: '' } })
    fireEvent.change(screen.getByTestId('invites-filter-search'), { target: { value: 'wiedikon' } })
    expect(screen.getByText('Scorers 2026')).toBeInTheDocument()
    expect(screen.queryByText('Referees')).toBeNull()
  })
})
