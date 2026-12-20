import { useState } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

// db/020: club managers. The My club tab (contact address, members) and the
// admin's managers / contact fields

const tr = vi.hoisted(() => vi.fn((key, opts) => (typeof opts === 'string' ? opts : key)))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: tr, i18n: { language: 'en' } })
}))

const api = vi.hoisted(() => ({
  club: { get: vi.fn(), setContact: vi.fn(), members: vi.fn(), removeMember: vi.fn(), teams: vi.fn(), removeTeamManager: vi.fn(), licences: vi.fn(), putLicences: vi.fn(), requests: vi.fn(), decideRequests: vi.fn(), apiTokens: vi.fn(), createApiToken: vi.fn(), revokeApiToken: vi.fn() },
  clubs: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), vmTeams: vi.fn(), setRule: vi.fn(), setManagers: vi.fn(), managerCandidates: vi.fn() },
  admin: {}
}))
vi.mock('../../lib/accountApi', async (orig) => ({ ...(await orig()), clubApi: api.club, clubsApi: api.clubs, admin: api.admin }))
const ui = vi.hoisted(() => ({ confirm: vi.fn(async () => true), toasts: [] }))
vi.mock('../../ui', async (orig) => {
  const real = await orig()
  return {
    ...real,
    confirmDialog: (...a) => ui.confirm(...a),
    toast: { ...real.toast, success: (m) => ui.toasts.push(['ok', m]), error: (m) => ui.toasts.push(['error', m]) }
  }
})

import MyClubPanel from '../manage/MyClubPanel'
import ClubsPanel from '../manage/ClubsPanel'
import { manageTabsFor } from '../manage/ManageConsole'
import { accessFromRoles } from '../../lib/access'
import { MANAGER_BRANDS } from '../../managerBrand'

const VBCM = { id: 'c1', name: 'VBC Musterdorf' }
const okRes = (data, status = 200) => ({ data, error: null, status })

beforeEach(() => {
  vi.clearAllMocks()
  ui.toasts = []
  ui.confirm.mockResolvedValue(true)
  api.club.apiTokens.mockResolvedValue({ data: { tokens: [] }, error: null, status: 200 })
  api.club.get.mockResolvedValue(okRes({ club: { ...VBCM, teams: ['VBC Musterdorf H1'], contact_email: 'info@vbc-musterdorf.ch', managers: [], scorers: 1 } }))
  // db/023: the club's teams and their team managers
  api.club.teams.mockResolvedValue(okRes({ teams: [{ id: 'team-h1', name: 'VBC Musterdorf H1', managers: [], open_links: 0 }] }))
  api.club.members.mockResolvedValue(okRes({ members: [
    { id: 'u1', email: 'ada@example.ch', name: 'Ada Scorer', roles: ['scorer'], manager: false, joined_at: '2026-10-20T10:00:00Z' },
    { id: 'u2', email: 'new@example.ch', name: null, roles: [], manager: false, joined_at: '2026-10-28T10:00:00Z' }
  ] }))
  // db/025: the club's sign-up requests (none open)
  api.club.requests.mockResolvedValue(okRes({ requests: [] }))
  // db/024: the club's licence lists (none yet)
  api.club.licences.mockResolvedValue(okRes({ season: '2026/27', lists: { players: { count: 0 }, scorers: { count: 0 }, coaches: { count: 0 } }, people: [] }))
})

describe('the My club tab', () => {
  it('is there for a club manager whatever its roles, next to an admin\'s tabs, never in OpenBeach\'s console', () => {
    const manager = { ...accessFromRoles([]), managedClubs: [VBCM] }
    expect(manageTabsFor(manager)).toEqual(['myclub', 'profile'])
    expect(manageTabsFor({ ...accessFromRoles(['admin']), managedClubs: [VBCM] })).toContain('myclub')
    expect(manageTabsFor(accessFromRoles(['admin']))).not.toContain('myclub')
    expect(manageTabsFor({ ...accessFromRoles(['beach:competition_manager']), managedClubs: [VBCM] }, MANAGER_BRANDS.beach)).not.toContain('myclub')
  })
})

// the console owns the route (a page per part under My club); a test opens the part it is about
function Routed({ start = '', ...props }) {
  const [route, setRoute] = useState(start)
  return <MyClubPanel {...props} route={route} onRoute={(path) => setRoute(path)} />
}

describe('MyClubPanel', () => {
  it('saves the contact address', async () => {
    api.club.setContact.mockResolvedValue(okRes({ club: {} }))
    render(<MyClubPanel clubs={[VBCM]} />)
    const input = await screen.findByTestId('my-club-contact')
    expect(input).toHaveValue('info@vbc-musterdorf.ch')
    fireEvent.change(input, { target: { value: 'sekretariat@vbc-musterdorf.ch' } })
    fireEvent.click(screen.getByTestId('my-club-contact-save'))
    await waitFor(() => expect(api.club.setContact).toHaveBeenCalledWith('c1', 'sekretariat@vbc-musterdorf.ch'))
    expect(ui.toasts).toContainEqual(['ok', 'manage.myClub.contactSaved'])
  })

  it('lists the members; removing one asks first and takes the club link only', async () => {
    api.club.removeMember.mockResolvedValue(okRes({ removed: 'u1' }))
    render(<Routed start="c1/members" clubs={[VBCM]} />)
    const list = await screen.findByTestId('my-club-members')
    expect(within(list).getByText('Ada Scorer')).toBeInTheDocument()
    expect(within(list).getByText('manage.myClub.pending')).toBeInTheDocument() // no role yet
    fireEvent.click(within(list).getAllByRole('button', { name: 'manage.myClub.remove' })[0])
    await waitFor(() => expect(api.club.removeMember).toHaveBeenCalledWith('c1', 'u1'))
    expect(ui.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'manage.myClub.removeTitle', tone: 'danger' }))

    // declined: nothing is removed
    api.club.removeMember.mockClear()
    ui.confirm.mockResolvedValueOnce(false)
    fireEvent.click(within(list).getAllByRole('button', { name: 'manage.myClub.remove' })[0])
    await waitFor(() => expect(ui.confirm).toHaveBeenCalledTimes(2))
    expect(api.club.removeMember).not.toHaveBeenCalled()
  })

  it('an account that manages several clubs picks one', async () => {
    const other = { id: 'c2', name: 'VBC Other' }
    render(<Routed start="c1/members" clubs={[VBCM, other]} />)
    await waitFor(() => expect(api.club.members).toHaveBeenCalledWith('c1'))
    fireEvent.change(screen.getByTestId('my-club-pick'), { target: { value: 'c2' } })
    await waitFor(() => expect(api.club.members).toHaveBeenCalledWith('c2'))
  })
})

describe('ClubsPanel: managers and contact', () => {
  const BOSS = { user_id: 'u-boss', email: 'boss@vbc-musterdorf.ch', name: 'Bea Boss' }
  const setup = (managers = []) => {
    api.clubs.list.mockResolvedValue(okRes({ clubs: [{ ...VBCM, teams: [], scorers: 0, managers, contact_email: null }], rule: { enabled: false } }))
    api.clubs.vmTeams.mockResolvedValue(okRes({ teams: [] }))
    api.clubs.update.mockResolvedValue(okRes({ club: VBCM }))
    api.clubs.setManagers.mockResolvedValue(okRes({ club: VBCM }))
    api.clubs.managerCandidates.mockResolvedValue(okRes({ candidates: [
      { id: 'u-boss', email: 'boss@vbc-musterdorf.ch', name: 'Bea Boss', via: ['club_manager'] },
      { id: 'u-sc', email: 'sc@vbc-musterdorf.ch', name: 'Sven Scorer', via: ['scorer'] }
    ] }))
  }
  const openClub = async () => {
    render(<ClubsPanel />)
    await screen.findByText('VBC Musterdorf')
    fireEvent.click(screen.getByRole('button', { name: 'manage.clubs.edit' }))
    return screen.findByTestId('club-page')
  }

  it('an admin picks managers from the club\'s accounts only (no typed address) and sets its contact', async () => {
    setup([BOSS])
    const page = await openClub()
    // no free text field for managers any more
    expect(within(page).queryByRole('textbox', { name: /managers/ })).toBeNull()
    const pick = await within(page).findByTestId('club-manager-pick')
    // the boss is picked already: only the scorer is offered
    expect(within(pick).getAllByRole('option').map((o) => o.value)).toEqual(['', 'u-sc'])
    fireEvent.change(pick, { target: { value: 'u-sc' } })
    // the boss is first in the list
    fireEvent.click(within(page).getAllByRole('button', { name: 'manage.clubs.removeManager' })[0])
    fireEvent.change(within(page).getByTestId('club-contact'), { target: { value: 'info@vbc-musterdorf.ch' } })
    fireEvent.click(within(page).getByTestId('save-club'))
    await waitFor(() => expect(api.clubs.setManagers).toHaveBeenCalledWith('c1', ['u-sc']))
    expect(api.clubs.update).toHaveBeenCalledWith('c1', expect.objectContaining({ contact_email: 'info@vbc-musterdorf.ch' }))
  })

  it('a refused pick (not a member any more) is named', async () => {
    setup()
    api.clubs.setManagers.mockResolvedValue({ data: null, error: { code: 'OV_NOT_A_CLUB_MEMBER', status: 422 }, status: 422 })
    const page = await openClub()
    fireEvent.change(await within(page).findByTestId('club-manager-pick'), { target: { value: 'u-sc' } })
    fireEvent.click(within(page).getByTestId('save-club'))
    expect(await within(page).findByText('manage.clubs.notAMember')).toBeInTheDocument()
  })
})
