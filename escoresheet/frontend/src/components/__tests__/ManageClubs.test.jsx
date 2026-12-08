import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

// db/018: the manager's clubs (admins), an account's clubs and an invite's club

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, opts) => (typeof opts === 'string' ? opts : key), i18n: { language: 'en' } })
}))

const api = vi.hoisted(() => ({
  clubs: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), vmTeams: vi.fn(), svClubs: vi.fn(), setRule: vi.fn(), managerCandidates: vi.fn(), inviteManager: vi.fn() },
  admin: { listAccounts: vi.fn(), setRoles: vi.fn(), setAccountClubs: vi.fn(), listInvites: vi.fn(), createInvite: vi.fn(), releaseGame: vi.fn() }
}))
vi.mock('../../lib/accountApi', async (orig) => ({ ...(await orig()), clubsApi: api.clubs, admin: api.admin }))
const ui = vi.hoisted(() => ({ confirm: vi.fn(async () => true), toasts: [] }))
vi.mock('../../ui', async (orig) => {
  const real = await orig()
  return {
    ...real,
    confirmDialog: (...a) => ui.confirm(...a),
    toast: { ...real.toast, success: (m) => ui.toasts.push(['ok', m]), error: (m) => ui.toasts.push(['error', m]) }
  }
})

import ClubsPanel from '../manage/ClubsPanel'
import AccountsPanel from '../manage/AccountsPanel'
import InvitesPanel from '../manage/InvitesPanel'
import ClubManagersField from '../manage/ClubManagersField'

const VBCM = { id: 'c1', name: 'VBC Musterdorf', teams: ['VBC Musterdorf H1'], scorers: 2 }
const OTHER = { id: 'c2', name: 'VBC Other', teams: ['VBC Other H1'], scorers: 0 }

beforeEach(() => {
  vi.clearAllMocks()
  ui.toasts = []
  ui.confirm.mockResolvedValue(true)
  api.clubs.list.mockResolvedValue({ data: { clubs: [VBCM, OTHER], rule: { enabled: false } }, error: null, status: 200 })
  api.clubs.vmTeams.mockResolvedValue({
    data: { teams: [{ name: 'VBC Musterdorf D2', club_id: null, club_name: null }, { name: 'VBC Musterdorf H1', club_id: 'c1', club_name: 'VBC Musterdorf' }, { name: 'VBC Other H1', club_id: 'c2', club_name: 'VBC Other' }] },
    error: null, status: 200
  })
  // a club page opens its manager picker (db/029)
  api.clubs.managerCandidates.mockResolvedValue({ data: { candidates: [] }, error: null, status: 200 })
})

describe('ClubsPanel', () => {
  it('lists the clubs with their teams; switching the rule on asks first', async () => {
    api.clubs.setRule.mockResolvedValue({ data: { rule: { enabled: true } }, error: null, status: 200 })
    render(<ClubsPanel />)
    expect(await screen.findByText('VBC Musterdorf')).toBeInTheDocument()
    expect(screen.getByText('VBC Musterdorf H1')).toBeInTheDocument()
    const sw = screen.getByTestId('club-rule-switch')
    expect(sw).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(sw)
    await waitFor(() => expect(api.clubs.setRule).toHaveBeenCalledWith(true))
    expect(ui.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'manage.clubs.ruleOnTitle', tone: 'danger' }))

    // declined: nothing changes
    api.clubs.setRule.mockClear()
    ui.confirm.mockResolvedValueOnce(false)
    fireEvent.click(sw)
    await waitFor(() => expect(ui.confirm).toHaveBeenCalledTimes(2))
    expect(api.clubs.setRule).not.toHaveBeenCalled()
  })

  it('warns while the club rule is off', async () => {
    render(<ClubsPanel />)
    expect(await screen.findByTestId('club-rule-off-warning')).toHaveTextContent('manage.clubs.ruleOffWarning')
  })

  it('no warning while the rule is on', async () => {
    api.clubs.list.mockResolvedValue({ data: { clubs: [VBCM], rule: { enabled: true }, held_outside: [] }, error: null, status: 200 })
    render(<ClubsPanel />)
    await screen.findByText('VBC Musterdorf')
    expect(screen.queryByTestId('club-rule-off-warning')).toBeNull()
    expect(screen.queryByTestId('club-held-outside')).toBeNull()
  })

  it('lists the official games held outside their home club and releases one with a reason', async () => {
    const held = { match_id: 'm1', game_n: 960001, status: 'setup', home_team: 'VBC Musterdorf H1', club: 'VBC Musterdorf', scorer_name: 'Rolf Beispiel' }
    api.clubs.list.mockResolvedValue({ data: { clubs: [VBCM], rule: { enabled: true }, held_outside: [held] }, error: null, status: 200 })
    api.admin.releaseGame.mockResolvedValue({ data: { match: { id: 'm1', official_game_exempt: true } }, error: null, status: 200 })
    render(<ClubsPanel />)
    const list = await screen.findByTestId('club-held-outside')
    expect(within(list).getByText('manage.clubs.heldOutsideGame')).toBeInTheDocument()
    expect(within(list).getByText('Rolf Beispiel')).toBeInTheDocument()
    fireEvent.click(within(list).getByRole('button', { name: 'manage.games.releaseGame' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'held by another club' } })
    fireEvent.click(within(dialog).getByTestId('reason-confirm'))
    await waitFor(() => expect(api.admin.releaseGame).toHaveBeenCalledWith('m1', { reason: 'held by another club' }))
    await waitFor(() => expect(api.clubs.list).toHaveBeenCalledTimes(2))
  })

  it('a new club takes a name and VolleyManager teams; another club\'s team cannot be picked', async () => {
    api.clubs.create.mockResolvedValue({ data: { club: { id: 'c3' } }, error: null, status: 201 })
    render(<ClubsPanel />)
    await screen.findByText('VBC Musterdorf')
    fireEvent.click(screen.getByTestId('new-club'))
    // a page of its own now (#clubs/new), not a dialog
    const dialog = await screen.findByTestId('club-page')
    fireEvent.change(within(dialog).getAllByRole('textbox')[0], { target: { value: 'VBC Musterdorf 2' } })
    const options = await within(dialog).findByTestId('club-team-options')
    await waitFor(() => expect(within(options).getAllByRole('checkbox').length).toBe(3))
    const [d2, h1] = within(options).getAllByRole('checkbox')
    expect(h1).toBeDisabled() // VBC Musterdorf H1 plays for VBC Musterdorf
    fireEvent.click(d2)
    fireEvent.click(within(dialog).getByTestId('save-club'))
    await waitFor(() => expect(api.clubs.create).toHaveBeenCalledWith({ name: 'VBC Musterdorf 2', teams: ['VBC Musterdorf D2'] }))
  })

  it('a team another club has: the server\'s answer is shown', async () => {
    api.clubs.update.mockResolvedValue({ data: null, error: { code: 'OV_TEAM_TAKEN', details: 'VBC Other H1: VBC Other', status: 409 }, status: 409 })
    render(<ClubsPanel />)
    await screen.findByText('VBC Musterdorf')
    fireEvent.click(within(screen.getByText('VBC Musterdorf').closest('.flex-wrap')).getByRole('button', { name: 'manage.clubs.edit' }))
    const dialog = await screen.findByTestId('club-page')
    fireEvent.click(within(dialog).getByTestId('save-club'))
    expect(await within(dialog).findByText('manage.clubs.teamTaken')).toBeInTheDocument()
  })

  it('an edit sends the contact address only when the admin changed it', async () => {
    api.clubs.list.mockResolvedValue({ data: { clubs: [{ ...VBCM, contact_email: 'old@example.test' }, OTHER], rule: { enabled: true } }, error: null, status: 200 })
    api.clubs.update.mockResolvedValue({ data: { club: VBCM }, error: null, status: 200 })
    render(<ClubsPanel route="c1" onRoute={vi.fn()} />)
    const page = await screen.findByTestId('club-page')
    fireEvent.click(within(page).getByTestId('save-club'))
    await waitFor(() => expect(api.clubs.update).toHaveBeenCalledTimes(1))
    expect(api.clubs.update.mock.calls[0][1]).not.toHaveProperty('contact_email')
  })

  it('a new club whose contact step fails goes on as an edit of it, not a second create', async () => {
    api.clubs.create.mockResolvedValue({ data: { club: { id: 'c3' } }, error: null, status: 201 })
    api.clubs.update.mockResolvedValueOnce({ data: null, error: { code: 'OV_INVALID_REQUEST', status: 400 }, status: 400 })
      .mockResolvedValue({ data: { club: { id: 'c3', name: 'VBC Neu' } }, error: null, status: 200 })
    render(<ClubsPanel route="new" onRoute={vi.fn()} />)
    const page = await screen.findByTestId('club-page')
    const [nameBox, contactBox] = within(page).getAllByRole('textbox')
    fireEvent.change(nameBox, { target: { value: 'VBC Neu' } })
    fireEvent.change(contactBox, { target: { value: 'club@example.test' } })
    fireEvent.click(within(page).getByTestId('save-club'))
    await waitFor(() => expect(api.clubs.update).toHaveBeenCalledTimes(1))
    fireEvent.click(within(page).getByTestId('save-club'))
    await waitFor(() => expect(api.clubs.update).toHaveBeenCalledTimes(2))
    expect(api.clubs.create).toHaveBeenCalledTimes(1)
    expect(api.clubs.update.mock.calls[1]).toEqual(['c3', { name: 'VBC Neu', teams: [], contact_email: 'club@example.test' }])
  })

  // db/063 (owner 2026-12-07): a club's teams by its Swiss Volley club number
  it('a new club picks its Swiss Volley club by search: name filled, number saved; a club another one has cannot be picked', async () => {
    api.clubs.svClubs.mockResolvedValue({
      data: { clubs: [
        { number: '907926', name: 'Volley Solothurn', teams: ['Volley Solothurn', 'Volley Solothurn a'], club_id: null, club_name: null },
        { number: '907927', name: 'Volley Solothurn Nord', teams: ['VSN 1'], club_id: 'c2', club_name: 'VBC Other' }
      ] },
      error: null, status: 200
    })
    api.clubs.create.mockResolvedValue({ data: { club: { id: 'c3' } }, error: null, status: 201 })
    render(<ClubsPanel route="new" onRoute={vi.fn()} />)
    const page = await screen.findByTestId('club-page')
    fireEvent.change(within(page).getByTestId('sv-club-search'), { target: { value: 'Soloth' } })
    const options = await within(page).findByTestId('sv-club-options', {}, { timeout: 2000 })
    expect(api.clubs.svClubs).toHaveBeenCalledWith({ q: 'Soloth' })
    const [free, taken] = within(options).getAllByRole('button')
    expect(taken).toBeDisabled()
    expect(taken).toHaveTextContent('manage.clubs.inClub')
    fireEvent.click(free)
    expect(await within(page).findByTestId('sv-club-picked')).toHaveTextContent('Volley Solothurn · 907926')
    expect(within(page).getAllByRole('textbox')[0]).toHaveValue('Volley Solothurn')
    fireEvent.click(within(page).getByTestId('save-club'))
    await waitFor(() => expect(api.clubs.create).toHaveBeenCalledWith({ name: 'Volley Solothurn', teams: [], sv_club_number: '907926' }))
  })

  it('a club with a Swiss Volley number keeps that club\'s teams ticked; clearing the number sends null', async () => {
    api.clubs.list.mockResolvedValue({ data: { clubs: [{ ...VBCM, sv_club_number: '912001' }, OTHER], rule: { enabled: true } }, error: null, status: 200 })
    api.clubs.svClubs.mockResolvedValue({ data: { clubs: [{ number: '912001', name: 'VBC Musterdorf', teams: ['VBC Musterdorf H1', 'VBC Musterdorf D2'], club_id: 'c1', club_name: 'VBC Musterdorf' }] }, error: null, status: 200 })
    api.clubs.update.mockResolvedValue({ data: { club: { ...VBCM, sv_club_number: null } }, error: null, status: 200 })
    render(<ClubsPanel route="c1" onRoute={vi.fn()} />)
    const page = await screen.findByTestId('club-page')
    expect(await within(page).findByText('manage.clubs.svTeams')).toBeInTheDocument()
    const options = await within(page).findByTestId('club-team-options')
    await waitFor(() => expect(within(options).getByRole('checkbox', { name: /VBC Musterdorf H1/ })).toBeDisabled())
    expect(within(options).getByRole('checkbox', { name: /VBC Musterdorf H1/ })).toBeChecked()
    expect(within(options).getByRole('checkbox', { name: /VBC Musterdorf D2/ })).not.toBeDisabled()
    fireEvent.click(within(page).getByTestId('sv-club-clear'))
    expect(within(page).getByTestId('sv-club-search')).toBeInTheDocument()
    fireEvent.click(within(page).getByTestId('save-club'))
    await waitFor(() => expect(api.clubs.update).toHaveBeenCalledWith('c1', { name: 'VBC Musterdorf', teams: ['VBC Musterdorf H1'], sv_club_number: null }))
  })

  // db/064 (owner 2026-12-08): the clubs and teams with their Swiss Volley ids
  it('the list shows the club number and each team\'s id, or how many teams a name stands for; the club page lists them with their league', async () => {
    const solothurn = {
      id: 'c4', name: 'Volley Solothurn', sv_club_number: '907926', scorers: 0, teams: ['Volley Solothurn', 'Volley Solothurn a'],
      team_ids: { 'Volley Solothurn': [{ id: '7424', league: 'U20 3 II', gender: 'men' }, { id: '7644', league: '3L II', gender: 'women' }], 'Volley Solothurn a': [{ id: '7011', league: '3L', gender: 'women' }] }
    }
    // the backend of #424 sent bare ids
    const older = { id: 'c5', name: 'VBC Older', scorers: 0, teams: ['VBC Older 1', 'VBC Older'], team_ids: { 'VBC Older 1': ['501'], 'VBC Older': ['502', '503'] } }
    api.clubs.list.mockResolvedValue({ data: { clubs: [solothurn, older], rule: { enabled: true } }, error: null, status: 200 })
    api.clubs.svClubs.mockResolvedValue({ data: { clubs: [{
      number: '907926', name: 'Volley Solothurn', teams: ['Volley Solothurn', 'Volley Solothurn a'], club_id: 'c4', club_name: 'Volley Solothurn',
      sv_teams: [{ id: '7644', name: 'Volley Solothurn', league: '3L', gender: 'women' }, { id: '7424', name: 'Volley Solothurn', league: 'U20', gender: 'men' }, { id: '7011', name: 'Volley Solothurn a', league: '3L', gender: 'women' }]
    }] }, error: null, status: 200 })
    const { unmount } = render(<ClubsPanel />)
    expect(await screen.findByText('manage.clubs.svNumber')).toBeInTheDocument()
    expect(screen.getByText('Volley Solothurn a · 7011')).toBeInTheDocument()
    // one name, two teams: one chip each, told apart by league (without its group) and gender (owner 2026-12-08)
    expect(screen.getByText('Volley Solothurn (U20 3 ♂) · 7424')).toBeInTheDocument()
    expect(screen.getByText('Volley Solothurn (3L ♀) · 7644')).toBeInTheDocument()
    expect(screen.getByText('VBC Older 1 · 501')).toBeInTheDocument()
    expect(screen.getByText('VBC Older · 502')).toBeInTheDocument()
    unmount()

    render(<ClubsPanel route="c4" onRoute={vi.fn()} />)
    const table = await screen.findByTestId('sv-club-teams')
    const rows = within(table).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell').map((c) => c.textContent))
    expect(rows).toEqual([
      ['Volley Solothurn', '3L ♀', '7644'],
      ['Volley Solothurn', 'U20 ♂', '7424'],
      ['Volley Solothurn a', '3L ♀', '7011']
    ])
  })

  // owner 2026-11-10: "every page there gets their own page": #clubs/<club id>, #clubs/new
  it('a club is a page of its own: opened from the URL, back to the list, a new club lands on its page', async () => {
    api.clubs.create.mockResolvedValue({ data: { club: { id: 'c3', name: 'VBC Neu' } }, error: null, status: 201 })
    const onRoute = vi.fn()
    const { rerender } = render(<ClubsPanel route="c1" onRoute={onRoute} />)
    const page = await screen.findByTestId('club-page')
    expect(within(page).getByRole('heading', { name: 'VBC Musterdorf' })).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('club-page-back'))
    expect(onRoute).toHaveBeenLastCalledWith('', { push: true })
    rerender(<ClubsPanel route="new" onRoute={onRoute} />)
    fireEvent.change(within(await screen.findByTestId('club-page')).getAllByRole('textbox')[0], { target: { value: 'VBC Neu' } })
    fireEvent.click(screen.getByTestId('save-club'))
    await waitFor(() => expect(onRoute).toHaveBeenLastCalledWith('c3', { push: false }))
    rerender(<ClubsPanel route="gone" onRoute={onRoute} />)
    expect(await screen.findByTestId('page-missing')).toBeInTheDocument()
  })
})

describe('AccountsPanel: clubs', () => {
  it('shows an account\'s clubs and saves its whole list', async () => {
    api.admin.listAccounts.mockResolvedValue({ data: { accounts: [{ id: 'u1', email: 'ada@example.ch', first_name: 'Ada', last_name: 'Scorer', roles: ['scorer'], pending: false, clubs: [{ id: 'c2', name: 'VBC Other' }] }] }, error: null, status: 200 })
    api.admin.setAccountClubs.mockResolvedValue({ data: { clubs: [] }, error: null, status: 200 })
    render(<AccountsPanel selfId="me" app="indoor" />)
    fireEvent.click(await screen.findByRole('radio', { name: 'manage.accounts.filterAll' }))
    expect(await screen.findByText('VBC Other')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'manage.accounts.editClubs' }))
    const dialog = await screen.findByRole('dialog')
    const boxes = await within(dialog).findAllByRole('checkbox')
    // VBC Musterdorf; VBC Other and, as it is ticked, its manager box
    expect(boxes.map((b) => b.checked)).toEqual([false, true, false])
    fireEvent.click(boxes[0])
    fireEvent.click(within(dialog).getByTestId('save-account-clubs'))
    // the managers only when they changed
    await waitFor(() => expect(api.admin.setAccountClubs).toHaveBeenCalledWith('u1', ['c2', 'c1'], undefined))
  })

  // owner 2026-12-07: pick a club manager on the account's page
  it('makes the account a manager of one of its clubs; an older server says it kept the clubs only', async () => {
    api.admin.listAccounts.mockResolvedValue({ data: { accounts: [{ id: 'u1', email: 'ada@example.ch', first_name: 'Ada', last_name: 'Scorer', roles: ['scorer'], pending: false, clubs: [{ id: 'c2', name: 'VBC Other' }], managed_clubs: [] }] }, error: null, status: 200 })
    api.admin.setAccountClubs.mockResolvedValueOnce({ data: { clubs: [{ id: 'c2', name: 'VBC Other' }] }, error: null, status: 200 })
      .mockResolvedValue({ data: { clubs: [{ id: 'c2', name: 'VBC Other' }], managed_clubs: [{ id: 'c2', name: 'VBC Other' }] }, error: null, status: 200 })
    render(<AccountsPanel selfId="me" app="indoor" />)
    fireEvent.click(await screen.findByRole('radio', { name: 'manage.accounts.filterAll' }))
    fireEvent.click(await screen.findByRole('button', { name: 'manage.accounts.editClubs' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByTestId('account-club-manager-c1')).toBeNull()
    fireEvent.click(await within(dialog).findByTestId('account-club-manager-c2'))
    fireEvent.click(within(dialog).getByTestId('save-account-clubs'))
    await waitFor(() => expect(api.admin.setAccountClubs).toHaveBeenCalledWith('u1', ['c2'], ['c2']))
    expect(await within(dialog).findByText('manage.accounts.managersNeedServer')).toBeInTheDocument()
    fireEvent.click(within(dialog).getByTestId('save-account-clubs'))
    await waitFor(() => expect(api.admin.setAccountClubs).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('OpenBeach\'s console has no clubs', async () => {
    api.admin.listAccounts.mockResolvedValue({ data: { accounts: [{ id: 'u1', email: 'b@example.ch', roles: ['beach:scorer'], pending: false, clubs: [] }] }, error: null, status: 200 })
    render(<AccountsPanel selfId="me" app="beach" />)
    await screen.findAllByText('b@example.ch')
    expect(screen.queryByRole('button', { name: 'manage.accounts.editClubs' })).toBeNull()
  })
})

describe('InvitesPanel: a code\'s club', () => {
  it('an indoor code can carry a club', async () => {
    api.admin.listInvites.mockResolvedValue({ data: { invites: [] }, error: null, status: 200 })
    api.admin.createInvite.mockResolvedValue({ data: { code: 'ABCD-EFGH-JKMN', invite: { label: 'VBCM 2026', club: 'VBC Musterdorf', role: 'scorer' } }, error: null, status: 201 })
    render(<InvitesPanel app="indoor" />)
    fireEvent.click(await screen.findByRole('button', { name: /manage\.invites\.new/ }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getAllByRole('textbox')[0], { target: { value: 'VBCM 2026' } })
    const club = await within(dialog).findByTestId('invite-club')
    fireEvent.change(club, { target: { value: 'c1' } })
    fireEvent.click(within(dialog).getByTestId('create-invite'))
    await waitFor(() => expect(api.admin.createInvite).toHaveBeenCalled())
    expect(api.admin.createInvite.mock.calls[0][0]).toMatchObject({ label: 'VBCM 2026', club: null, club_id: 'c1', sport: 'indoor' })
  })
})

describe('ClubManagersField: managers from the club\'s accounts, a link for anyone else', () => {
  const ADA = { id: 'u1', email: 'ada@example.ch', name: 'Ada Scorer', via: ['scorer'] }
  const BEA = { id: 'u2', email: 'bea@example.ch', name: '', via: ['teamManager'] }

  it('lists the club\'s accounts not picked yet and adds the one picked', async () => {
    api.clubs.managerCandidates.mockResolvedValue({ data: { candidates: [ADA, BEA] }, error: null, status: 200 })
    const onChange = vi.fn()
    render(<ClubManagersField club={{ id: 'c1' }} picked={[{ user_id: 'u2', email: 'bea@example.ch', name: '' }]} onChange={onChange} />)
    const pick = await screen.findByTestId('club-manager-pick')
    expect(api.clubs.managerCandidates).toHaveBeenCalledWith('c1')
    // the one already picked is not offered again
    expect(within(pick).getAllByRole('option').map((o) => o.value)).toEqual(['', 'u1'])
    fireEvent.change(pick, { target: { value: 'u1' } })
    expect(onChange).toHaveBeenCalledWith([
      { user_id: 'u2', email: 'bea@example.ch', name: '' },
      { user_id: 'u1', email: 'ada@example.ch', name: 'Ada Scorer' }
    ])
    // and a picked manager can be taken off
    onChange.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'manage.clubs.removeManager' }))
    expect(onChange).toHaveBeenCalledWith([])
  })

  it('a new club has no picker and no link yet: save it first', () => {
    render(<ClubManagersField club={null} picked={[]} onChange={vi.fn()} />)
    expect(screen.getByText('manage.clubs.saveFirst')).toBeInTheDocument()
    expect(screen.queryByTestId('club-manager-invite-email')).toBeNull()
    expect(api.clubs.managerCandidates).not.toHaveBeenCalled()
  })

  it('mails a club manager link to another address and shows the link', async () => {
    api.clubs.inviteManager.mockResolvedValue({ data: { link: 'https://app.example.org/manage#club=abc', mailed: true }, error: null, status: 201 })
    render(<ClubManagersField club={{ id: 'c1' }} picked={[]} onChange={vi.fn()} />)
    expect(await screen.findByText('manage.clubs.noCandidates')).toBeInTheDocument()
    const email = screen.getByTestId('club-manager-invite-email')
    const send = screen.getByTestId('club-manager-invite-send')
    fireEvent.change(email, { target: { value: 'not-an-address' } })
    expect(send).toBeDisabled()
    fireEvent.change(email, { target: { value: ' new.manager@example.ch ' } })
    fireEvent.click(send)
    await waitFor(() => expect(api.clubs.inviteManager).toHaveBeenCalledWith('c1', { email: 'new.manager@example.ch', lang: 'en' }))
    const sent = await screen.findByTestId('club-manager-invite-sent')
    expect(within(sent).getByText('manage.clubs.inviteMailed')).toBeInTheDocument()
    expect(within(sent).getByText('https://app.example.org/manage#club=abc')).toBeInTheDocument()
  })

  it('shows the server\'s refusal and keeps the address', async () => {
    api.clubs.inviteManager.mockResolvedValue({ data: null, error: { status: 0, network: true }, status: 0 })
    render(<ClubManagersField club={{ id: 'c1' }} picked={[]} onChange={vi.fn()} />)
    const email = await screen.findByTestId('club-manager-invite-email')
    fireEvent.change(email, { target: { value: 'new.manager@example.ch' } })
    fireEvent.click(screen.getByTestId('club-manager-invite-send'))
    expect(await screen.findByRole('alert')).toHaveTextContent('manage.errors.offline')
    expect(email).toHaveValue('new.manager@example.ch')
    expect(screen.queryByTestId('club-manager-invite-sent')).toBeNull()
  })
})
