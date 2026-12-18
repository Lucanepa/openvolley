// The roster upload page keeps the roster rules of the scorer's editor and
// Accept (domain/uploadedRoster): one captain, one player per libero slot,
// no number twice; a roster that breaks them is not sent. The LFP mark of an
// imported Einsatzliste goes with the roster. Made-up names.
import 'fake-indexeddb/auto'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react'

const sync = vi.hoisted(() => ({
  findMatchByGameNumber: vi.fn(),
  getMatchData: vi.fn(async () => ({ success: false })),
  updateMatchData: vi.fn(async () => ({ success: true })),
  listAvailableMatches: vi.fn(async () => ({ success: true, matches: [] })),
  getWebSocketStatus: vi.fn(() => 'disconnected'),
  validateUploadPinSupabase: vi.fn(),
  uploadRosterToCloud: vi.fn()
}))
vi.mock('../utils/serverDataSync', async (importOriginal) => ({ ...(await importOriginal()), ...sync }))
vi.mock('../utils/rosterUploadMatches', () => ({ listRosterUploadMatches: vi.fn(async () => ({ success: true, matches: [] })) }))
vi.mock('../utils/parseRosterPdf', () => ({
  parseRosterPdf: vi.fn(async () => ({
    players: [
      { number: 4, firstName: 'Anna', lastName: 'Muster', dob: '14/03/2008', licence: '123456' },
      { number: 7, firstName: 'Eva', lastName: 'Beispiel', dob: '', isLfp: true },
      { number: 9, firstName: 'Lea', lastName: 'Exemple', dob: '' }
    ],
    coach: { firstName: 'Tom', lastName: 'Trainer', dob: '', birthYear: '1970', licence: '7654' }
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
})

async function openImportedRoster() {
  // a game of the relay list (the hidden six-tap test match is gone, 18.12)
  sync.listAvailableMatches.mockResolvedValue({ success: true, matches: [{ id: 'm-990123', gameNumber: '990123', homeTeam: 'OV Testteam A', awayTeam: 'OV Testteam B', status: 'scheduled' }] })
  render(<UploadRosterApp />)
  fireEvent.click(await screen.findByText('OV Testteam A'))
  fireEvent.change(await screen.findByLabelText('uploadRoster.uploadPin'), { target: { value: '123456' } })
  const file = new File(['%PDF-1.4'], 'roster.pdf', { type: 'application/pdf' })
  fireEvent.change(await screen.findByLabelText('uploadRoster.selectPdfFile'), { target: { files: [file] } })
  fireEvent.click(await screen.findByRole('button', { name: 'uploadRoster.confirm' }))
  await screen.findAllByLabelText('Number')
}
const captains = () => screen.getAllByRole('button', { name: 'Captain' })
const liberoSelects = () => screen.getAllByLabelText('Libero')

describe('roster upload: the roster rules', () => {
  it('one captain: choosing another takes it from the first', async () => {
    await openImportedRoster()
    fireEvent.click(captains()[0])
    fireEvent.click(captains()[2])
    expect(captains().map(b => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true'])
  })

  it('a libero slot another player has is not offered', async () => {
    await openImportedRoster()
    fireEvent.change(liberoSelects()[0], { target: { value: 'libero1' } })
    const offered = within(liberoSelects()[1]).getAllByRole('option').map(o => o.value)
    expect(offered).toEqual(['', 'libero2'])
  })

  // owner 27.11.2026: "it is either nothing, Libero 1, Libero 2. one libero
  // -> only Libero 1" (domain/liberoChoices)
  it('Libero 1 first: Libero 2 only once another player is Libero 1', async () => {
    await openImportedRoster()
    const offered = (i) => within(liberoSelects()[i]).getAllByRole('option').map(o => [o.value, o.textContent])
    expect(offered(1)).toEqual([['', ''], ['libero1', 'Libero 1']])
    fireEvent.change(liberoSelects()[0], { target: { value: 'libero1' } })
    fireEvent.change(liberoSelects()[1], { target: { value: 'libero2' } })
    expect(offered(2)).toEqual([['', '']])
    expect(offered(0)).toEqual([['', ''], ['libero1', 'Libero 1']])
  })

  it('a team\'s only libero is Libero 1: the L1 set to none or deleted, the L2 left becomes L1', async () => {
    await openImportedRoster()
    fireEvent.change(liberoSelects()[0], { target: { value: 'libero1' } })
    fireEvent.change(liberoSelects()[1], { target: { value: 'libero2' } })
    fireEvent.change(liberoSelects()[0], { target: { value: '' } })
    expect(liberoSelects().map(s => s.value)).toEqual(['', 'libero1', ''])
    fireEvent.change(liberoSelects()[2], { target: { value: 'libero2' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'common.delete' })[1])
    expect(liberoSelects().map(s => s.value)).toEqual(['', 'libero1'])
  })

  it('a number twice is not sent', async () => {
    await openImportedRoster()
    fireEvent.change(screen.getAllByLabelText('Number')[1], { target: { value: '4' } })
    fireEvent.click(screen.getByRole('button', { name: 'common.confirm' }))
    expect(await screen.findByText('uploadRoster.problems.numberTwice')).toBeTruthy()
    expect(screen.queryByText('uploadRoster.confirmMessage')).toBeNull()
    expect(sync.updateMatchData).not.toHaveBeenCalled()
  })

  it('sends the checked roster, with the LFP mark of the import', async () => {
    await openImportedRoster()
    fireEvent.click(captains()[0])
    fireEvent.click(screen.getByRole('button', { name: 'common.confirm' }))
    fireEvent.click(await screen.findByRole('button', { name: 'common.yes' }))
    await waitFor(() => expect(sync.updateMatchData).toHaveBeenCalled())
    const [, { pendingHomeRoster }] = sync.updateMatchData.mock.calls[0]
    expect(pendingHomeRoster.players.map(p => [p.number, p.isCaptain, p.isLfp])).toEqual([[4, true, false], [7, false, true], [9, false, false]])
    // the Einsatzliste's licences, never its dates of birth (owner 2026-11-19)
    expect(pendingHomeRoster.players.map(p => p.dob)).toEqual(['123456', '', ''])
    expect(pendingHomeRoster.bench).toEqual([{ role: 'Coach', firstName: 'Tom', lastName: 'Trainer', dob: '7654' }])
  })

  // tester bug 2026-11-24: one team's signatures stayed in the form and went up
  // with the other team's roster. The coach and the captain sign at the coin toss.
  it('no signatures: the page has no signature part and sends none', async () => {
    await openImportedRoster()
    expect(screen.queryByText('Signatures')).toBeNull()
    expect(screen.queryByText('Tap to sign')).toBeNull()
    expect(screen.queryByText('Coach signature')).toBeNull()
    fireEvent.click(captains()[0])
    fireEvent.click(screen.getByRole('button', { name: 'common.confirm' }))
    fireEvent.click(await screen.findByRole('button', { name: 'common.yes' }))
    await waitFor(() => expect(sync.updateMatchData).toHaveBeenCalled())
    const [, { pendingHomeRoster }] = sync.updateMatchData.mock.calls[0]
    expect('coachSignature' in pendingHomeRoster).toBe(false)
    expect('captainSignature' in pendingHomeRoster).toBe(false)
  })

  it('the value field takes a licence or a date of birth (a text field); a licence of 3 digits is not sent', async () => {
    await openImportedRoster()
    const values = screen.getAllByLabelText('Licence')
    expect(values[0]).toHaveValue('123456')
    expect(values[0]).toHaveAttribute('inputMode', 'text')
    fireEvent.change(values[1], { target: { value: '14.3.2008' } })
    fireEvent.blur(values[1])
    await waitFor(() => expect(values[1]).toHaveValue('14.03.2008'))
    fireEvent.change(values[2], { target: { value: '123' } })
    fireEvent.click(screen.getByRole('button', { name: 'common.confirm' }))
    expect(await screen.findByText('uploadRoster.problems.badDate')).toBeTruthy()
    expect(sync.updateMatchData).not.toHaveBeenCalled()
  })
})
