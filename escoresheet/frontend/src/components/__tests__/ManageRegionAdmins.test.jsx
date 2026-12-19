import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

// db/067 (owner 2026-12-08): regional competition admins. An admin appoints
// one on the account page (Regions); a regional admin's list says what it may
// do there: the scorer role and the club links, nothing else.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, opts) => (typeof opts === 'string' ? opts : key), i18n: { language: 'en' } })
}))

const api = vi.hoisted(() => ({
  admin: { listAccounts: vi.fn(), setRoles: vi.fn(), setRegions: vi.fn(), setAccountClubs: vi.fn(), listMatches: vi.fn(), decideRequests: vi.fn() },
  clubs: { list: vi.fn() }
}))
vi.mock('../../lib/accountApi', async (orig) => ({ ...(await orig()), admin: api.admin, clubsApi: api.clubs }))
const ui = vi.hoisted(() => ({ toasts: [] }))
vi.mock('../../ui', async (orig) => {
  const real = await orig()
  return { ...real, toast: { ...real.toast, success: (m) => ui.toasts.push(['ok', m]), error: (m) => ui.toasts.push(['error', m]) } }
})

import AccountsPanel from '../manage/AccountsPanel'
import ClosedMatchesPanel from '../manage/ClosedMatchesPanel'

const SAM = { id: 'u-sc', email: 'sam@club.ch', first_name: 'Sam', last_name: 'Scorer', roles: ['scorer'], pending: false, clubs: [], admin_regions: ['SVRBESO'] }
const ASKER = {
  id: 'u-ask', email: 'ask@club.ch', first_name: 'Ask', last_name: 'Er', roles: [], pending: true, clubs: [],
  requests: [{ id: 'r1', kind: 'scorer', club_id: 'c1', club_name: 'Volley Solothurn' }]
}
const list = (accounts, extra) => ({ data: { accounts, ...extra }, error: null, status: 200 })
const REGION_LIST = { can_delete: false, can_edit: false, can_edit_licence: false, can_deactivate: false, can_decide_requests: false, can_regions: false, roles_grantable: ['scorer'] }

beforeEach(() => {
  vi.clearAllMocks()
  ui.toasts = []
  api.clubs.list.mockResolvedValue({ data: { clubs: [] }, error: null, status: 200 })
})

describe('AccountsPanel: regional admins', () => {
  it('an admin sees the account\'s regions and sets them', async () => {
    api.admin.listAccounts.mockResolvedValue(list([SAM], { can_delete: true, can_edit: true, can_regions: true, can_decide_requests: true }))
    api.admin.setRegions.mockResolvedValue({ data: { id: 'u-sc', regions: ['SVRBESO', 'SVRZ'] }, error: null, status: 200 })
    render(<AccountsPanel selfId="u-self" app="indoor" route="u-sc" onRoute={vi.fn()} />)
    expect(await screen.findByText('Bern/Solothurn (SVRBESO)')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('edit-regions'))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByTestId('account-region-SVRBESO')).toBeChecked()
    fireEvent.click(within(dialog).getByTestId('account-region-SVRZ'))
    fireEvent.click(within(dialog).getByTestId('save-account-regions'))
    await waitFor(() => expect(api.admin.setRegions).toHaveBeenCalledWith('u-sc', ['SVRBESO', 'SVRZ']))
  })

  it('a regional admin: no Regions, no name editing, no deleting, no request decisions; the scorer role only', async () => {
    api.admin.listAccounts.mockResolvedValue(list([SAM, ASKER], REGION_LIST))
    const { unmount } = render(<AccountsPanel selfId="u-self" app="indoor" route="u-sc" onRoute={vi.fn()} />)
    await screen.findByTestId('edit-roles')
    for (const id of ['edit-regions', 'edit-details', 'delete-account', 'deactivate-account']) expect(screen.queryByTestId(id)).toBeNull()
    fireEvent.click(screen.getByTestId('edit-roles'))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getAllByRole('checkbox').map((b) => b.closest('label')?.textContent)).toEqual(['access.roles.scorer'])
    unmount()

    render(<AccountsPanel selfId="u-self" app="indoor" route="u-ask" onRoute={vi.fn()} />)
    await screen.findByTestId('edit-roles')
    expect(screen.queryByTestId('approve-as-requested')).toBeNull()
    expect(screen.queryByTestId('review-request')).toBeNull()
    expect(screen.queryByTestId('reject-account')).toBeNull()
  })
})

// owner 2026-12-19: the Regions button is on the list cards too, admin only
describe('AccountsPanel list: Regions button', () => {
  it('an admin gets it on a card; it opens the dialog and a save reloads the list', async () => {
    api.admin.listAccounts.mockResolvedValue(list([SAM], { can_regions: true }))
    api.admin.setRegions.mockResolvedValue({ data: { id: 'u-sc', regions: ['SVRBESO'] }, error: null, status: 200 })
    render(<AccountsPanel selfId="u-self" app="indoor" route="" onRoute={vi.fn()} />)
    fireEvent.click(await screen.findByTestId('edit-regions'))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByTestId('account-region-SVRBESO')).toBeChecked()
    const calls = api.admin.listAccounts.mock.calls.length
    fireEvent.click(within(dialog).getByTestId('save-account-regions'))
    await waitFor(() => expect(api.admin.listAccounts.mock.calls.length).toBeGreaterThan(calls))
  })

  it('a regional admin gets none', async () => {
    api.admin.listAccounts.mockResolvedValue(list([SAM], REGION_LIST))
    render(<AccountsPanel selfId="u-self" app="indoor" route="" onRoute={vi.fn()} />)
    await screen.findByText('manage.accounts.editRoles')
    expect(screen.queryByTestId('edit-regions')).toBeNull()
  })
})

// owner 2026-12-08: "a bit tidier? can't see what it is club manager for"
describe('AccountsPanel: the row says what the account manages', () => {
  it('"Club manager · <club>" once, no bare role chip, the managed club not again among its clubs; its regions', async () => {
    const gerd = {
      id: 'u-g', email: 'g@club.ch', first_name: 'G', last_name: 'M', roles: ['scorer', 'referee', 'club_manager', 'region_admin'], pending: false,
      clubs: [{ id: 'c1', name: 'Volley Solothurn' }, { id: 'c2', name: 'VBC Lyss' }], managed_clubs: [{ id: 'c1', name: 'Volley Solothurn' }], managed_teams: [], admin_regions: ['SVRBESO']
    }
    api.admin.listAccounts.mockResolvedValue(list([gerd], { can_delete: true, can_edit: true, can_regions: true }))
    render(<AccountsPanel selfId="u-self" app="indoor" filter="all" />)
    const row = await screen.findByTestId('account-u-g')
    const chips = within(row).getAllByText(/./, { selector: 'span' }).map((x) => x.textContent)
    expect(chips).toContain('access.roles.scorer')
    expect(chips).not.toContain('access.roles.club_manager')
    expect(chips).not.toContain('access.roles.region_admin')
    expect(chips.filter((x) => x === 'manage.requests.managesClub')).toHaveLength(1)
    expect(chips).toContain('manage.accounts.regionAdminOf')
    expect(chips).toContain('VBC Lyss')
    expect(chips).not.toContain('Volley Solothurn')
  })
})

describe('ClosedMatchesPanel: a regional admin', () => {
  it('reopens, and sees no game PIN, final mail or history', async () => {
    const m = { id: 'm1', external_id: 'x1', game_n: 970001, status: 'final', closed_at: '2026-12-05T15:00:00Z', home_name: 'Volley Solothurn', away_name: 'VBC Lyss', sport: 'indoor', editors: 0 }
    api.admin.listMatches.mockResolvedValue({ data: { matches: [m] }, error: null, status: 200 })
    render(<ClosedMatchesPanel limited route="m1" onRoute={vi.fn()} />)
    const page = await screen.findByTestId('match-page')
    expect(within(page).getByTestId('match-reopen')).toBeInTheDocument()
    expect(within(page).queryByText('manage.matches.closures.title')).toBeNull()
    expect(within(page).queryByText('manage.matches.corrections')).toBeNull()
  })
})
