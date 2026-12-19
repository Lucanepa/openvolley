// A guest match picked from the roster page's list (guest prod run 17.12.2026):
// the relay lists it with guest: true and its team names; the upload goes to
// /api/guest/roster with its match code, never PATCH /api/match/<code> (the
// cloud has no such route: 404, "the scoresheet could not be reached").
// The code can be typed too. Made-up names.
import 'fake-indexeddb/auto'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'

const CODE = 'test-match-default-abc123def456'
const sync = vi.hoisted(() => ({
  findMatchByGameNumber: vi.fn(),
  getMatchData: vi.fn(async () => ({ success: false })),
  updateMatchData: vi.fn(async () => ({ success: true })),
  listAvailableMatches: vi.fn(),
  getWebSocketStatus: vi.fn(() => 'disconnected'),
  validateUploadPinSupabase: vi.fn(),
  uploadRosterToCloud: vi.fn()
}))
const guest = vi.hoisted(() => ({
  uploadGuestRoster: vi.fn(async () => ({ ok: true, status: 200 })),
  checkGuestRosterPin: vi.fn(async () => ({ ok: false, status: 403 }))
}))
const cloudList = vi.hoisted(() => ({ matches: [] }))
vi.mock('../utils/serverDataSync', async (importOriginal) => ({ ...(await importOriginal()), ...sync }))
vi.mock('../utils/guestRoster', async (importOriginal) => ({ ...(await importOriginal()), ...guest }))
vi.mock('../utils/rosterUploadMatches', () => ({ listRosterUploadMatches: vi.fn(async () => ({ success: true, matches: cloudList.matches })) }))
vi.mock('../utils/parseRosterPdf', () => ({
  parseRosterPdf: vi.fn(async () => ({
    players: [{ number: 4, firstName: 'Anna', lastName: 'Muster', dob: '' }, { number: 7, firstName: 'Eva', lastName: 'Beispiel', dob: '' }],
    coach: { firstName: 'Tom', lastName: 'Trainer', dob: '' }
  }))
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key), i18n: { language: 'en' } })
}))
vi.mock('../components/SimpleHeader', () => ({ default: () => null }))
vi.mock('../components/UpdateBanner', () => ({ default: () => null }))

import UploadRosterApp from '../UploadRosterApp'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  cloudList.matches = []
})

const relayRow = { id: CODE, gameNumber: CODE, homeTeam: 'OV Testteam A', awayTeam: 'OV Testteam B', status: 'scheduled', guest: true }

async function uploadFromPicked() {
  fireEvent.change(await screen.findByLabelText('uploadRoster.uploadPin'), { target: { value: '123456' } })
  const file = new File(['%PDF-1.4'], 'roster.pdf', { type: 'application/pdf' })
  fireEvent.change(await screen.findByLabelText('uploadRoster.selectPdfFile'), { target: { files: [file] } })
  fireEvent.click(await screen.findByRole('button', { name: 'uploadRoster.confirm' }))
  await screen.findAllByLabelText('Number')
  fireEvent.click(screen.getAllByRole('button', { name: 'Captain' })[0])
  fireEvent.click(screen.getByRole('button', { name: 'common.confirm' }))
  fireEvent.click(await screen.findByRole('button', { name: 'common.yes' }))
  await waitFor(() => expect(guest.uploadGuestRoster).toHaveBeenCalled())
  const [code, team, pin, roster] = guest.uploadGuestRoster.mock.calls[0]
  expect([code, team, pin]).toEqual([CODE, 'home', '123456'])
  expect(roster.players.map(p => p.number)).toEqual([4, 7])
  expect(sync.updateMatchData).not.toHaveBeenCalled()
  expect(screen.queryByText(/Roster was NOT saved/)).toBeNull()
}

describe('roster upload to a guest match', () => {
  it('a guest row of the relay list: team names shown, upload to /api/guest', async () => {
    sync.listAvailableMatches.mockResolvedValue({ success: true, matches: [relayRow] })
    render(<UploadRosterApp />)
    fireEvent.click(await screen.findByText('OV Testteam A'))
    await uploadFromPicked()
  })

  it('listed beside the cloud games (no cloud row of its own)', async () => {
    cloudList.matches = [{ id: 'ext-1', external_id: 'ext-1', gameNumber: 4711, homeTeamName: 'Cloud A', awayTeamName: 'Cloud B', status: 'setup' }]
    sync.listAvailableMatches.mockResolvedValue({ success: true, matches: [relayRow, { id: 'other', homeTeam: 'Not guest', status: 'scheduled' }] })
    render(<UploadRosterApp />)
    await screen.findByText('Cloud A')
    expect(await screen.findByText('OV Testteam A')).toBeTruthy()
    expect(screen.queryByText('Not guest')).toBeNull()
  })

  it('its match code typed', async () => {
    sync.listAvailableMatches.mockResolvedValue({ success: true, matches: [] })
    render(<UploadRosterApp />)
    fireEvent.change(await screen.findByTestId('roster-match-code'), { target: { value: ` ${CODE} ` } })
    fireEvent.click(screen.getByTestId('roster-match-code-go'))
    await uploadFromPicked()
  })

  // R5 18.12.2026: "Home vs Away" after the number and PIN were typed. The names come from the
  // server's PIN check (nothing about the match before it proved the PIN).
  it('typed number: the team names appear once the server has proved the PIN, never before', async () => {
    sync.listAvailableMatches.mockResolvedValue({ success: true, matches: [] })
    guest.checkGuestRosterPin.mockResolvedValueOnce({ ok: true, status: 200, data: { teams: { home: 'VBC Musterdorf', away: 'Volley Beispiel' } } })
    render(<UploadRosterApp />)
    fireEvent.change(await screen.findByTestId('roster-match-code'), { target: { value: '4711' } })
    fireEvent.click(screen.getByTestId('roster-match-code-go'))
    const pin = await screen.findByLabelText('uploadRoster.uploadPin')
    expect(screen.queryByText('VBC Musterdorf')).toBeNull()
    fireEvent.change(pin, { target: { value: '12345' } })
    expect(guest.checkGuestRosterPin).not.toHaveBeenCalled()
    fireEvent.change(pin, { target: { value: '123456' } })
    expect(await screen.findByText('VBC Musterdorf')).toBeTruthy()
    expect(screen.getByText('Volley Beispiel')).toBeTruthy()
    expect(guest.checkGuestRosterPin).toHaveBeenCalledWith({ gameNumber: '4711', seedKey: null }, 'home', '123456')
  })

  it('a refused PIN check shows no names', async () => {
    sync.listAvailableMatches.mockResolvedValue({ success: true, matches: [] })
    render(<UploadRosterApp />)
    fireEvent.change(await screen.findByTestId('roster-match-code'), { target: { value: '4711' } })
    fireEvent.click(screen.getByTestId('roster-match-code-go'))
    fireEvent.change(await screen.findByLabelText('uploadRoster.uploadPin'), { target: { value: '000000' } })
    await waitFor(() => expect(guest.checkGuestRosterPin).toHaveBeenCalled())
    expect(screen.getAllByText('common.homeTeam').length).toBeGreaterThan(0)
  })
})
