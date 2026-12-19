// A guest match restored by number + game PIN while another device scores it
// now and is ahead of the backup (B5c, 19.12.2026): the banner alone was not
// enough, one tap took scoring away. Now the first button only asks again,
// naming both scores; the second, explicit choice restores. Same score or no
// live room: one confirmation as before.
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { waitFor, fireEvent, cleanup } from '@testing-library/react'
vi.mock('../utils/parseRosterPdf', () => ({ parseRosterPdf: vi.fn() })) // pdf.js worker import
vi.mock('../utils/globalLookup', async (importOriginal) => ({ ...(await importOriginal()), restoreDataByNumber: vi.fn() }))
vi.mock('../utils/backupManager', async (importOriginal) => ({
  ...(await importOriginal()),
  restoreMatchFromJson: vi.fn(),
  fetchMatchByPin: vi.fn(async () => null),
  listCloudBackups: vi.fn(async () => [])
}))
import { db } from '../db/db'
import { restoreMatchFromJson } from '../utils/backupManager'
import { restoreDataByNumber } from '../utils/globalLookup'
import en from '../i18n/locales/en.json'
import { offline, online, mountApp, button } from './appMount'

const tb = en.settings.backup
const data = {
  version: 1,
  lastUpdated: '2026-12-19T10:00:00.000Z',
  match: { id: 4, status: 'live', test: false, guest: true, globalKey: 'AbCdEfGhIjKlMnOpQrStUv', seedKey: 'test-match-default-a1b2c3d4e5f6', gameN: 991913 },
  homeTeam: { name: 'Gast Heim' }, awayTeam: { name: 'Gast Aus' }, homePlayers: [], awayPlayers: [],
  sets: [{ index: 1, homePoints: 3, awayPoints: 1 }],
  events: [{ type: 'point', seq: 1, setIndex: 1 }]
}

beforeAll(offline)
afterAll(online)
beforeEach(async () => {
  cleanup()
  vi.mocked(restoreMatchFromJson).mockReset()
  restoreMatchFromJson.mockResolvedValue(null)
  localStorage.setItem('ov-tool-mode', 'swiss')
  await Promise.all(db.tables.map(table => table.clear()))
})

async function search(live) {
  restoreDataByNumber.mockResolvedValue({ data: structuredClone(data), live })
  mountApp()
  await waitFor(() => expect(button('Restore match')).toBeTruthy(), { timeout: 10000 })
  fireEvent.click(button('Restore match'))
  const n = await waitFor(() => { const e = document.getElementById('restore-cloud-gamen') || document.querySelector('input[aria-label="' + tb.gameN + '"]'); expect(e).toBeTruthy(); return e })
  fireEvent.change(n, { target: { value: '991913' } })
  fireEvent.change(document.getElementById('restore-cloud-pin'), { target: { value: '582904' } })
  fireEvent.click(button(tb.searchCloudBackups))
  await waitFor(() => expect(document.querySelector('[data-testid="restore-live-room"]') || button(tb.preview.confirmRestore)).toBeTruthy(), { timeout: 10000 })
}

describe('App: guest restore by number while another device is live', () => {
  it('ahead: no one-tap restore; the second step names both scores and restores', async () => {
    await search([{ set: 1, home: 5, away: 3, at: '2026-12-19T10:01:00.000Z' }])
    expect(button(tb.preview.confirmRestore)).toBeFalsy()
    fireEvent.click(button(tb.restoreOlderAnyway))
    await waitFor(() => expect(document.body.textContent).toContain('5:3'))
    expect(document.body.textContent).toContain('3:1')
    expect(restoreMatchFromJson).not.toHaveBeenCalled()
    fireEvent.click(button(en.common.yes))
    await waitFor(() => expect(restoreMatchFromJson).toHaveBeenCalledTimes(1))
  }, 40000)

  it('the same score: one confirmation as before', async () => {
    await search([{ set: 1, home: 3, away: 1, at: '2026-12-19T10:01:00.000Z' }])
    expect(button(tb.restoreOlderAnyway)).toBeFalsy()
    fireEvent.click(button(tb.preview.confirmRestore))
    await waitFor(() => expect(restoreMatchFromJson).toHaveBeenCalledTimes(1))
  }, 40000)
})
