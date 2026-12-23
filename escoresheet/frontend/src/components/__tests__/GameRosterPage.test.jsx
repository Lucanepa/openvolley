import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { useState } from 'react'

// Owner 2026-11-10: "prepare roster -> new page with url with the game id.
// and have the possibility to change role for the staff (coach/ac1/ac2/p/m)
// and also have people be put as P/M manually (e.g. not necessarily from the
// club)". Made-up people of VBC Musterdorf.

const tr = vi.hoisted(() => vi.fn((key, opts) => (typeof opts === 'string' ? opts : key)))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: tr, i18n: { language: 'en' } })
}))
const api = vi.hoisted(() => ({
  team: {
    squad: vi.fn(), clubPlayers: vi.fn(), games: vi.fn(), roster: vi.fn(), putRoster: vi.fn(), putSquad: vi.fn(), deleteRoster: vi.fn(),
    requests: vi.fn(async () => ({ data: { requests: [] }, error: null, status: 200 })), decideRequests: vi.fn(),
    // db/058 (PERM-04): no roster of another club's match waiting here
    rosterSuggestions: vi.fn(async () => ({ data: { suggestions: [] }, error: null, status: 200 })), decideRosterSuggestion: vi.fn()
  }
}))
vi.mock('../../lib/accountApi', async (orig) => ({ ...(await orig()), teamApi: api.team }))
vi.mock('../../ui', async (orig) => {
  const real = await orig()
  return { ...real, toast: { ...real.toast, success: () => {}, error: () => {} } }
})

import MyTeamsPanel from '../manage/MyTeamsPanel'
import { roleForNewOfficial, setGameDraftStaffRole, uniqueStaffRoles } from '../../domain/teamRosters'

const okRes = (data, status = 200) => ({ data, error: null, status })
const TEAM = { id: 't-h1', name: 'VBC Musterdorf H1', club_name: 'VBC Musterdorf' }
const squad = {
  id: 's1',
  name: 'VBC Musterdorf H1',
  players: [{ number: 1, first_name: 'Marco', last_name: 'Probe', dob: '2001-11-02', license_number: '100003', active: true }, { number: 4, first_name: 'Noah', last_name: 'Testmann', dob: null, license_number: '100004', active: true }],
  // both saved as coach (the owner's squad of 10 November)
  staff: [
    { role: 'Coach', first_name: 'Tina', last_name: 'Trainer', dob: '1980-03-04', license_number: '200001' },
    { role: 'Coach', first_name: 'Peter', last_name: 'Weber', dob: '1986-06-23', license_number: '200002' }
  ]
}
const GAME = { game_number: '950001', side: 'home', team_home: 'VBC Musterdorf H1', team_away: 'VBC Other H1', datetime: '2026-11-12T18:00:00', league: '2L Herren', hall: 'MSH', hall_address: 'Sportweg 1', hall_postal_code: '8000', city: 'Musterdorf', referees: ['Rita Referee', 'Sam Second'], roster: null }

beforeEach(() => {
  vi.clearAllMocks()
  api.team.squad.mockResolvedValue(okRes({ season: '2026/27', squad }))
  api.team.clubPlayers.mockResolvedValue(okRes({ gender: 'm', players: [], people: [] }))
  api.team.games.mockResolvedValue(okRes({ games: [GAME] }))
  api.team.roster.mockResolvedValue(okRes({ roster: null }))
  api.team.putRoster.mockResolvedValue(okRes({ roster: { game_number: '950001' } }))
})

/** The console's part: the route of My teams, in state (the console keeps it in the URL hash). */
function Routed({ initial = '', onRouteSpy = () => {} }) {
  const [route, setRoute] = useState(initial)
  return <MyTeamsPanel teams={[TEAM]} route={route} onRoute={(r, opts) => { onRouteSpy(r, opts); setRoute(r) }} />
}

describe('a game\'s roster is a page of its own', () => {
  it('Prepare roster opens the page at <team id>/<game number> (a new history entry); its back button returns', async () => {
    const spy = vi.fn()
    render(<Routed onRouteSpy={spy} />)
    fireEvent.click(await screen.findByTestId('my-team-game-roster'))
    expect(spy).toHaveBeenCalledWith('t-h1/950001', { push: true })
    await screen.findByTestId('game-roster-page')
    // the list of the team is gone: a page, not a dialog over it
    expect(screen.queryByTestId('my-team-games')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByTestId('game-roster-back'))
    expect(spy).toHaveBeenLastCalledWith('t-h1', { push: true })
    await screen.findByTestId('my-team-games')
  })

  it('opens straight from the URL, and says so for a game not in the schedule', async () => {
    const { unmount } = render(<Routed initial="t-h1/950001" />)
    await screen.findByTestId('game-roster')
    // the page can show before its roster request runs on a busy machine: wait for it
    await waitFor(() => expect(api.team.roster).toHaveBeenCalledWith('t-h1', '950001'))
    unmount()
    render(<Routed initial="t-h1/123" />)
    await waitFor(() => expect(tr).toHaveBeenCalledWith('manage.myTeams.gameNotFound', { number: '123' }))
  })
})

describe('the officials of a game\'s roster', () => {
  it('each role once: a new roster gives the second coach a free role; changing a role swaps; adds a physiotherapist by hand, and sends them', async () => {
    render(<Routed initial="t-h1/950001" />)
    await screen.findByTestId('game-roster')
    await waitFor(() => expect(screen.getAllByTestId('game-staff-row')).toHaveLength(2))
    const rows = () => screen.getAllByTestId('game-staff-row')
    const roles = () => rows().map((r) => within(r).getByTestId('game-staff-role').value)
    // the saved team has two coaches: Tina stays coach (ticked), Peter gets the first free role, unticked
    expect(rows().map((r) => within(r).getByRole('checkbox').checked)).toEqual([true, false])
    expect(roles()).toEqual(['Coach', 'Assistant Coach 1'])
    fireEvent.click(within(rows()[1]).getByRole('checkbox'))
    expect(rows().map((r) => within(r).getByRole('checkbox').checked)).toEqual([true, true])
    // a physiotherapist from outside the club
    fireEvent.click(screen.getByTestId('game-official-add'))
    const form = screen.getByTestId('game-official-new')
    expect(within(form).getByTestId('game-official-new-role').value).toBe('Physiotherapist')
    expect(within(form).getByTestId('game-official-new-add')).toBeDisabled()
    fireEvent.change(within(form).getByTestId('game-official-new-first'), { target: { value: 'Pia' } })
    fireEvent.change(within(form).getByTestId('game-official-new-last'), { target: { value: 'Physio' } })
    fireEvent.click(within(form).getByTestId('game-official-new-add'))
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(screen.queryByTestId('game-official-new')).toBeNull()
    // Peter to coach: Tina takes his assistant role (a swap), both stay ticked
    fireEvent.change(within(rows()[1]).getByTestId('game-staff-role'), { target: { value: 'Coach' } })
    expect(roles()).toEqual(['Assistant Coach 1', 'Coach', 'Physiotherapist'])
    expect(rows().map((r) => within(r).getByRole('checkbox').checked)).toEqual([true, true, true])
    fireEvent.click(screen.getByTestId('game-roster-save'))
    await waitFor(() => expect(api.team.putRoster).toHaveBeenCalledTimes(1))
    expect(api.team.putRoster.mock.calls[0][2].staff.map((x) => [x.role, x.last_name])).toEqual([
      ['Assistant Coach 1', 'Trainer'], ['Coach', 'Weber'], ['Physiotherapist', 'Physio']
    ])
  })
})

describe('setGameDraftStaffRole, uniqueStaffRoles and roleForNewOfficial', () => {
  const draft = { players: [], staff: uniqueStaffRoles([
    { key: 'a', role: 'Coach', last_name: 'A', picked: true },
    { key: 'b', role: 'Medic', last_name: 'B', picked: true },
    { key: 'c', role: 'Coach', last_name: 'C', picked: false }
  ]) }
  it('each role once: a taken role goes to the first free one, the ticked keep theirs', () => {
    expect(draft.staff.map((s) => [s.key, s.role, s.picked])).toEqual([['a', 'Coach', true], ['b', 'Medic', true], ['c', 'Assistant Coach 1', false]])
    const six = uniqueStaffRoles(['Coach', 'Coach', 'Coach', 'Coach', 'Coach', 'Coach'].map((role, i) => ({ key: String(i), role, picked: i === 5 })))
    expect(six.map((s) => [s.role, s.picked])).toEqual([
      ['Assistant Coach 1', false], ['Assistant Coach 2', false], ['Physiotherapist', false], ['Medic', false], ['', false], ['Coach', true]
    ])
  })
  it('changing a role swaps it with the one who held it', () => {
    const r = setGameDraftStaffRole(draft, 'b', 'Coach')
    expect(r.draft.staff.map((s) => [s.key, s.role, s.picked])).toEqual([['a', 'Medic', true], ['b', 'Coach', true], ['c', 'Assistant Coach 1', false]])
    expect(r.replaced.key).toBe('a')
    const u = setGameDraftStaffRole(draft, 'c', 'Assistant Coach 2')
    expect(u.draft.staff.map((s) => [s.key, s.role])).toEqual([['a', 'Coach'], ['b', 'Medic'], ['c', 'Assistant Coach 2']])
    expect(u.replaced).toBe(null)
    expect(setGameDraftStaffRole(draft, 'a', 'Boss').draft).toBe(draft)
  })
  it('offers the physiotherapist, then the medic, then the first free role', () => {
    expect(roleForNewOfficial([])).toBe('Physiotherapist')
    expect(roleForNewOfficial([{ role: 'Physiotherapist', picked: true }])).toBe('Medic')
    expect(roleForNewOfficial([{ role: 'Physiotherapist', picked: true }, { role: 'Medic', picked: true }, { role: 'Coach', picked: true }])).toBe('Assistant Coach 1')
    expect(roleForNewOfficial([{ role: 'Physiotherapist', picked: false }])).toBe('Physiotherapist')
  })
})

describe('the page\'s facts and rows (owner 2026-11-10: "all on one line" and "at the top where, when, referees")', () => {
  it('shows when, where (a map link), league, referees and the game number; a person\'s date of birth and licence on the name\'s line', async () => {
    render(<Routed initial="t-h1/950001" />)
    const facts = await screen.findByTestId('game-facts')
    expect(facts.textContent).toContain('Rita Referee, Sam Second')
    expect(facts.textContent).toContain('2L Herren')
    expect(facts.textContent).toContain('#950001')
    const map = within(facts).getByRole('link')
    expect(map.textContent).toBe('MSH, Sportweg 1, 8000 Musterdorf')
    expect(map.getAttribute('href')).toContain(encodeURIComponent('MSH, Sportweg 1, 8000 Musterdorf'))
    await waitFor(() => expect(screen.getAllByTestId('game-staff-row')).toHaveLength(2))
    // one label: the name, then date of birth and licence
    const label = within(screen.getAllByTestId('game-staff-row')[0]).getByText('Trainer Tina').parentElement
    expect(label.textContent).toContain('clubPlayers.licence')
  })

  it('a server without the referees: no referees line (not "not assigned")', async () => {
    const { referees, ...old } = GAME
    api.team.games.mockResolvedValue(okRes({ games: [old] }))
    render(<Routed initial="t-h1/950001" />)
    const facts = await screen.findByTestId('game-facts')
    expect(facts.textContent).not.toContain('manage.myTeams.facts.referees')
    expect(facts.textContent).toContain('#950001')
  })

  it('no referees yet: says so', async () => {
    api.team.games.mockResolvedValue(okRes({ games: [{ ...GAME, referees: [] }] }))
    render(<Routed initial="t-h1/950001" />)
    expect((await screen.findByTestId('game-facts')).textContent).toContain('manage.myTeams.facts.noReferees')
  })
})

// Owner 2026-11-15: a roster went to the finished 09:00 game (first in the
// list) instead of the 15:15 one; "make sure I can prepare rosters for games
// upcoming, not past"
describe('started games: under "Earlier games", read-only', () => {
  const STARTED = { ...GAME, game_number: '950000', datetime: '2026-11-15T09:00:00', team_away: 'VBC Early H1', started: true, roster: null }
  const STARTED_SENT = {
    ...GAME, game_number: '949999', datetime: '2026-11-15T08:00:00', team_away: 'VBC Earlier H1', started: true,
    roster: { players: 1, updated_at: '2026-11-14T10:00:00Z', used_at: null, signed: { coach: false, captain: false } }
  }
  const NEXT = { ...GAME, game_number: '950002', datetime: '2026-11-15T15:15:00', team_away: 'VBC Next H1', started: false }

  it('SVRZ paper sheet: on an upcoming Zurich regional game, opened from the list without leaving it', async () => {
    const svrz = { region: 'SVRZ', match_type: 'championship', championship_type: 'regional', referees: ['Rita One'] }
    api.team.games.mockResolvedValue(okRes({ games: [{ ...STARTED, ...svrz }, { ...NEXT, ...svrz }, { ...NEXT, game_number: '950003' }] }))
    render(<Routed />)
    const list = await screen.findByTestId('my-team-games')
    expect(within(list).getAllByTestId('my-team-game-roster')).toHaveLength(2)
    fireEvent.click(within(list).getByTestId('svrz-matchblatt-button'))
    expect(screen.getByTestId('svrz-matchblatt-sr1')).toHaveValue('Rita One')
    expect(screen.getByTestId('my-team-games')).toBeInTheDocument()
  })

  it('lists the next game first; the started ones in a closed section with a count, without Prepare or Edit', async () => {
    api.team.games.mockResolvedValue(okRes({ games: [STARTED_SENT, STARTED, NEXT] }))
    render(<Routed />)
    const list = await screen.findByTestId('my-team-games')
    expect(within(list).getAllByTestId('my-team-game-roster')).toHaveLength(1)
    expect(list).toHaveTextContent('VBC Next H1')
    expect(list).not.toHaveTextContent('VBC Early H1')
    expect(screen.queryByTestId('my-team-earlier-games')).toBeNull()

    const toggle = screen.getByTestId('my-team-earlier-toggle')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveTextContent('manage.myTeams.earlierGames (2)')
    fireEvent.click(toggle)
    const earlier = screen.getByTestId('my-team-earlier-games')
    expect(earlier).toHaveTextContent('VBC Earlier H1')
    expect(earlier).toHaveTextContent('VBC Early H1')
    expect(screen.getByTestId('my-team-earlier')).toHaveTextContent('manage.myTeams.started')
    // no new roster, no edit: only the sent one can be viewed
    expect(within(earlier).queryByTestId('my-team-game-roster')).toBeNull()
    expect(within(earlier).getAllByTestId('my-team-game-view')).toHaveLength(1)
  })

  it('a started game\'s page shows the sent roster read-only: no send, sign, delete or add', async () => {
    api.team.games.mockResolvedValue(okRes({ games: [STARTED_SENT, NEXT] }))
    api.team.roster.mockResolvedValue(okRes({
      started: true,
      roster: {
        players: [{ number: 4, first_name: 'Noah', last_name: 'Testmann', is_captain: true }],
        staff: [{ role: 'Coach', first_name: 'Tina', last_name: 'Trainer' }],
        updated_at: '2026-11-14T10:00:00Z', updated_by_name: 'Tina Trainer', used_at: null
      }
    }))
    render(<Routed initial="t-h1/949999" />)
    const page = await screen.findByTestId('game-roster-started')
    expect(page).toHaveTextContent('manage.myTeams.started')
    await waitFor(() => expect(screen.getByTestId('started-players')).toHaveTextContent('Testmann'))
    expect(page).toHaveTextContent('Trainer')
    expect(screen.queryByTestId('game-roster-save')).toBeNull()
    expect(screen.queryByTestId('game-sign-coach')).toBeNull()
    expect(screen.queryByTestId('game-official-add')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByText('manage.myTeams.delete')).toBeNull()
    expect(api.team.putRoster).not.toHaveBeenCalled()
  })

  it('a started game opened by its URL without a roster: says so, offers nothing to send', async () => {
    api.team.games.mockResolvedValue(okRes({ games: [STARTED, NEXT] }))
    api.team.roster.mockResolvedValue(okRes({ started: true, roster: null }))
    render(<Routed initial="t-h1/950000" />)
    const page = await screen.findByTestId('game-roster-started')
    await waitFor(() => expect(page).toHaveTextContent('manage.myTeams.notSent'))
    expect(screen.queryByTestId('game-roster-save')).toBeNull()
  })

  it('every game started: the list says no upcoming games, the section below it', async () => {
    api.team.games.mockResolvedValue(okRes({ games: [STARTED] }))
    render(<Routed />)
    await screen.findByTestId('my-team-earlier-toggle')
    expect(screen.queryByTestId('my-team-games')).toBeNull()
    expect(tr).toHaveBeenCalledWith('manage.myTeams.noUpcoming')
  })
})
