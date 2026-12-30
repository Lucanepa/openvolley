import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

// The home screen follows the sign-in (owner plan 2026-10-29, step 3), and
// Official game signed in lists today's home games of the account's clubs

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key), i18n: { language: 'en' } })
}))
vi.mock('../SupportFeedbackModal', () => ({ default: () => null }))
vi.mock('../auth/PendingApprovalBanner', () => ({ default: () => null }))
vi.mock('../auth/LoginModal', () => ({ default: ({ open }) => (open ? <div role="dialog" data-testid="login-modal" /> : null) }))
vi.mock('../../utils/backendConfig', async (orig) => ({ ...(await orig()), isServedFromLocalServer: () => true }))
const api = vi.hoisted(() => ({ fetchTodayGames: vi.fn(), fetchClubMatchPin: vi.fn() }))
vi.mock('../../lib/accountApi', async (orig) => ({ ...(await orig()), fetchTodayGames: (...a) => api.fetchTodayGames(...a), fetchClubMatchPin: (...a) => api.fetchClubMatchPin(...a) }))

import HomePage from '../pages/HomePage'
import TodayGamesModal, { readCachedTodayGames } from '../TodayGamesModal'

const noop = () => {}
const home = (props) => render(
  <HomePage createNewTestMatch={noop} createEasyMatch={noop} onOfficialGame={noop} onOpenSettings={noop} onRestoreMatch={noop} {...props} />
)
const btn = (name) => screen.queryByRole('button', { name })

describe('Home by sign-in', () => {
  it.each([[false], [true]])('one New match (signed in: %s): it asks Empty match or Scheduled match, each starts its own', (signedIn) => {
    const onEmptyMatch = vi.fn()
    const onOfficialGame = vi.fn()
    home({ signInAvailable: true, signedIn, onEmptyMatch, onOfficialGame })
    fireEvent.click(btn('New match'))
    expect(onEmptyMatch).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('new-match-empty'))
    expect(onEmptyMatch).toHaveBeenCalledTimes(1)
    expect(onOfficialGame).not.toHaveBeenCalled()
    expect(screen.queryByTestId('new-match-choice')).toBeNull()
    fireEvent.click(btn('New match'))
    fireEvent.click(screen.getByTestId('new-match-scheduled'))
    expect(onOfficialGame).toHaveBeenCalledTimes(1)
    expect(btn('home.testMatch')).toBeInTheDocument()
    expect(btn('Easy match')).toBeInTheDocument()
  })

  it('Scheduled match first, with the account\'s clubs under it; the dialog stays while the schedule loads', () => {
    home({ signInAvailable: true, signedIn: true, onEmptyMatch: noop, onOfficialGame: noop, clubNames: ['VBC A', 'VBC B', 'VBC C', 'VBC D'], scheduleLoading: true })
    const choice = screen.getByTestId('new-match-choice')
    expect([...choice.querySelectorAll('[data-testid^="new-match-"]')].map((b) => [b.dataset.testid, b.disabled])).toEqual([['new-match-scheduled', true], ['new-match-empty', true]])
    const clubs = screen.getByTestId('club-names')
    expect(clubs).toHaveTextContent('VBC A · VBC B')
    expect(clubs).not.toHaveTextContent('VBC C')
    fireEvent.click(clubs)
    expect(clubs).toHaveTextContent('VBC A · VBC B · VBC C · VBC D')
  })

  it('signed out: Restore match and a soft sign-in hint; signed in: no hint', () => {
    const { unmount } = home({ signInAvailable: true, signedIn: false, onEmptyMatch: noop })
    expect(btn('home.restoreMatch')).toBeInTheDocument() // a broken device's match comes back signed out too
    fireEvent.click(screen.getByTestId('home-sign-in'))
    expect(screen.getByTestId('login-modal')).toBeInTheDocument()
    unmount()
    home({ signInAvailable: true, signedIn: true, onEmptyMatch: noop })
    expect(screen.queryByTestId('home-sign-in')).toBeNull()
  })

  it('no sign-in at all (offline mode, no cloud): no schedule to load, New match starts at once', () => {
    const onOfficialGame = vi.fn()
    home({ signInAvailable: false, signedIn: false, onEmptyMatch: noop, onOfficialGame })
    fireEvent.click(btn('New match'))
    expect(onOfficialGame).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('new-match-choice')).toBeNull()
    expect(screen.queryByTestId('home-sign-in')).toBeNull()
  })

  it('"Prepare for offline" sits last, under Restore match, when App offers it (signed in or a guest)', () => {
    const prep = <div data-testid="prep-entry" />
    const { unmount } = home({ signInAvailable: true, signedIn: true, prepareOffline: prep })
    const restore = document.querySelector('[data-help-id="home-restore-button"]')
    expect(restore.nextElementSibling).toBe(screen.getByTestId('prep-entry'))
    unmount()
    // a guest gets the tools too (App passes the entry only when it is offered)
    home({ signInAvailable: true, signedIn: false, onEmptyMatch: noop, prepareOffline: prep })
    expect(screen.getByTestId('prep-entry')).toBeInTheDocument()
  })

  it('signed out, a match on the device still continues', () => {
    const continueMatch = vi.fn()
    home({ signInAvailable: true, signedIn: false, currentOfficialMatch: { id: 7 }, continueMatch })
    fireEvent.click(btn('home.continueMatch'))
    expect(continueMatch).toHaveBeenCalledWith(7)
  })
})

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const GAME = {
  game_number: '930001', datetime: `${TODAY}T18:00:00`, team_home: 'VBC Musterdorf H1', team_away: 'VBC Other H1',
  league: '2L', gender: 'men', hall: 'Halle Musterdorf', city: 'Zürich', match_format: 5, match_type: 'championship',
  championship_type: 'regional', match_level: 'senior', referee_1_first_name: 'Rita', referee_1_last_name: 'Ref', club: 'VBC Musterdorf', claim: null
}
const answer = (data) => ({ data, error: null, status: 200 })

describe('TodayGamesModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.removeItem('ov:todayGames')
  })

  it('lists today\'s home games; a pick hands the schedule picker\'s match data', async () => {
    api.fetchTodayGames.mockResolvedValue(answer({ day: TODAY, clubs: ['VBC Musterdorf'], games: [GAME, { ...GAME, game_number: '930002', team_home: 'VBC Musterdorf D2', claim: { mine: false, closed: false } }] }))
    const onPick = vi.fn()
    render(<TodayGamesModal open userId="u1" onPick={onPick} onManual={noop} onClose={noop} />)
    const rows = await screen.findAllByTestId('today-game')
    expect(rows).toHaveLength(2)
    expect(within(rows[1]).getByText('home.todayGames.taken')).toBeInTheDocument()
    fireEvent.click(rows[0])
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({
      gameN: '930001', home: 'VBC Musterdorf H1', away: 'VBC Other H1', league: '2L', hall: 'Halle Musterdorf', city: 'Zürich',
      date: TODAY, time: '18:00', bestOf: 5, referee1First: 'Rita'
    }))
  })

  it('"PIN" shows the game PIN of a started game, only when asked', async () => {
    api.fetchTodayGames.mockResolvedValue(answer({ day: TODAY, clubs: ['VBC Musterdorf'], games: [GAME, { ...GAME, game_number: '930002', claim: { mine: false, closed: false, match_id: 'm1' } }, { ...GAME, game_number: '930003', claim: { mine: true, closed: true } }] }))
    api.fetchClubMatchPin.mockResolvedValueOnce({ data: null, error: { status: 0 } }).mockResolvedValueOnce(answer({ pin: '012345' }))
    render(<TodayGamesModal open userId="u1" onPick={noop} onManual={noop} onClose={noop} />)
    const pin = await screen.findByTestId('today-game-pin')
    expect(api.fetchClubMatchPin).not.toHaveBeenCalled()
    fireEvent.click(pin)
    expect(await screen.findByText('manage.matches.pin.unavailable')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('today-game-pin'))
    expect(await screen.findByText('012345')).toBeInTheDocument()
    expect(api.fetchClubMatchPin).toHaveBeenLastCalledWith('m1')
    expect(screen.queryByText('manage.matches.pin.unavailable')).toBeNull()
  })

  it('"As test" hands the same match data to onPickTest, and shows only with it', async () => {
    api.fetchTodayGames.mockResolvedValue(answer({ day: TODAY, clubs: ['VBC Musterdorf'], games: [GAME] }))
    const onPick = vi.fn()
    const onPickTest = vi.fn()
    const first = render(<TodayGamesModal open userId="u1" onPick={onPick} onManual={noop} onClose={noop} />)
    await screen.findAllByTestId('today-game')
    expect(screen.queryByTestId('today-game-test')).toBeNull()
    first.unmount()

    render(<TodayGamesModal open userId="u1" onPick={onPick} onPickTest={onPickTest} onManual={noop} onClose={noop} />)
    fireEvent.click(await screen.findByTestId('today-game-test'))
    expect(onPickTest).toHaveBeenCalledWith(expect.objectContaining({ gameN: '930001', home: 'VBC Musterdorf H1', away: 'VBC Other H1' }))
    expect(onPick).not.toHaveBeenCalled()
  })

  it('"Not in the list?" goes to the blank setup', async () => {
    api.fetchTodayGames.mockResolvedValue(answer({ day: TODAY, clubs: ['VBC Musterdorf'], games: [] }))
    const onManual = vi.fn()
    render(<TodayGamesModal open userId="u1" onPick={noop} onManual={onManual} onClose={noop} />)
    expect(await screen.findByText('home.todayGames.none')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('today-games-manual'))
    expect(onManual).toHaveBeenCalled()
  })

  it('an account without a club says so', async () => {
    api.fetchTodayGames.mockResolvedValue(answer({ day: TODAY, clubs: [], games: [] }))
    render(<TodayGamesModal open userId="u1" onPick={noop} onManual={noop} onClose={noop} />)
    expect(await screen.findByText('home.todayGames.noClub')).toBeInTheDocument()
  })

  // gap-fe-unread-dialogs-3: the copy on the device keeps what the list and a
  // pick need, never the referees' dates of birth (minors among them)
  it('the day\'s copy keeps no referee dates of birth; a pick from it still names the referees', async () => {
    // (an older backend's answer with dates of birth: db/048 cleared them, db/049 dropped the columns)
    api.fetchTodayGames.mockResolvedValue(answer({ day: TODAY, clubs: ['VBC Musterdorf'], games: [{ ...GAME, referee_1_dob: '2009-04-05', referee_2_first_name: 'Rolf', referee_2_last_name: 'Zweit', referee_2_dob: '1980-01-02' }] }))
    const onPick = vi.fn()
    const first = render(<TodayGamesModal open userId="u1" onPick={onPick} onManual={noop} onClose={noop} />)
    fireEvent.click((await screen.findAllByTestId('today-game'))[0])
    // online: the fresh answer, never a date of birth (the scorer's value beside a referee is the licence)
    expect(onPick).toHaveBeenLastCalledWith(expect.objectContaining({ referee1First: 'Rita', referee2Last: 'Zweit' }))
    expect(onPick.mock.lastCall[0].referee1Dob).toBeUndefined()
    expect(onPick.mock.lastCall[0].referee2Dob).toBeUndefined()
    const stored = localStorage.getItem('ov:todayGames')
    expect(stored).not.toContain('2009-04-05')
    expect(stored).not.toContain('1980-01-02')
    expect(stored).not.toMatch(/dob/)
    first.unmount()

    api.fetchTodayGames.mockResolvedValue({ data: null, error: { network: true, status: 0 }, status: 0 })
    render(<TodayGamesModal open userId="u1" onPick={onPick} onManual={noop} onClose={noop} />)
    await waitFor(() => expect(screen.getByText('home.todayGames.offline')).toBeInTheDocument())
    fireEvent.click(screen.getAllByTestId('today-game')[0])
    expect(onPick).toHaveBeenLastCalledWith(expect.objectContaining({ home: 'VBC Musterdorf H1', referee1First: 'Rita', referee2First: 'Rolf', referee2Last: 'Zweit' }))
    expect(onPick.mock.lastCall[0].referee1Dob).toBeFalsy()
    expect(onPick.mock.lastCall[0].referee2Dob).toBeFalsy()
  })

  it('online with the day\'s copy: the list at once, no "No connection" while the request is on its way; no "Prepare for offline" (it is on Home)', async () => {
    api.fetchTodayGames.mockResolvedValue(answer({ day: TODAY, clubs: ['VBC Musterdorf'], games: [GAME] }))
    const first = render(<TodayGamesModal open userId="u1" onPick={noop} onManual={noop} onClose={noop} />)
    await screen.findAllByTestId('today-game')
    first.unmount()
    let reply
    api.fetchTodayGames.mockReturnValue(new Promise((r) => { reply = r }))
    render(<TodayGamesModal open userId="u1" onPick={noop} onManual={noop} onClose={noop} />)
    expect(screen.getAllByTestId('today-game')).toHaveLength(1)
    expect(screen.queryByText('home.todayGames.offline')).toBeNull()
    expect(screen.queryByTestId('offline-prep-open')).toBeNull()
    reply(answer({ day: TODAY, clubs: ['VBC Musterdorf'], games: [GAME] }))
    await waitFor(() => expect(api.fetchTodayGames).toHaveBeenCalled())
    expect(screen.queryByText('home.todayGames.offline')).toBeNull()
  })

  it('offline after "Prepare for offline": the list is the one prepared then', async () => {
    api.fetchTodayGames.mockResolvedValue(answer({ day: TODAY, clubs: ['VBC Musterdorf'], games: [GAME] }))
    const first = render(<TodayGamesModal open userId="u1" onPick={noop} onManual={noop} onClose={noop} />)
    await screen.findAllByTestId('today-game')
    first.unmount()
    localStorage.setItem('ov:offlinePrep', JSON.stringify({ userId: 'u1', day: TODAY, at: `${TODAY}T13:05:00.000Z`, games: ['930001'], items: { games: { state: 'ok', count: 1 } }, ready: true }))
    try {
      api.fetchTodayGames.mockResolvedValue({ data: null, error: { network: true, status: 0 }, status: 0 })
      render(<TodayGamesModal open userId="u1" onPick={noop} onManual={noop} onClose={noop} />)
      await waitFor(() => expect(screen.getByText('home.todayGames.offlinePrepared')).toBeInTheDocument())
      expect(screen.getAllByTestId('today-game')).toHaveLength(1)
    } finally {
      localStorage.removeItem('ov:offlinePrep')
    }
  })

  it('offline: the day\'s last list of this account, else only the manual way', async () => {
    api.fetchTodayGames.mockResolvedValue(answer({ day: TODAY, clubs: ['VBC Musterdorf'], games: [GAME] }))
    const first = render(<TodayGamesModal open userId="u1" onPick={noop} onManual={noop} onClose={noop} />)
    await screen.findAllByTestId('today-game')
    expect(readCachedTodayGames('u1', TODAY)?.games).toHaveLength(1)
    first.unmount()

    api.fetchTodayGames.mockResolvedValue({ data: null, error: { network: true, status: 0 }, status: 0 })
    const again = render(<TodayGamesModal open userId="u1" onPick={noop} onManual={noop} onClose={noop} />)
    await waitFor(() => expect(screen.getByText('home.todayGames.offline')).toBeInTheDocument())
    expect(screen.getAllByTestId('today-game')).toHaveLength(1)
    again.unmount()

    render(<TodayGamesModal open userId="someone-else" onPick={noop} onManual={noop} onClose={noop} />)
    expect(await screen.findByText('home.todayGames.failed')).toBeInTheDocument()
    expect(screen.queryAllByTestId('today-game')).toHaveLength(0)
  })
})
