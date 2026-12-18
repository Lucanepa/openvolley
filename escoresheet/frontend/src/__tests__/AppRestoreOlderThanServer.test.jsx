// R1 re-test (18.12.2026): a backup a few seconds older than the server's copy
// was restored with one tap and rolled the server back (its events gone). Now
// the preview names what the server has more, the safe choice comes first,
// and the older copy goes only with its own confirmation.
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { waitFor, fireEvent, cleanup } from '@testing-library/react'
vi.mock('../utils/parseRosterPdf', () => ({ parseRosterPdf: vi.fn() })) // pdf.js worker import
vi.mock('../utils/backupManager', async (importOriginal) => ({
  ...(await importOriginal()),
  selectBackupFile: vi.fn(),
  restoreMatchFromJson: vi.fn(),
  fetchMatchByPin: vi.fn()
}))
import { db } from '../db/db'
import { restoreMatchFromJson, selectBackupFile, fetchMatchByPin } from '../utils/backupManager'
import en from '../i18n/locales/en.json'
import { offline, online, mountApp, button } from './appMount'

const tb = en.settings.backup
const KEY = 'match_1_restore'
const point = (seq) => ({ type: 'point', seq, setIndex: 1 })
// the file backup: 1:0 (taken a few seconds before the last points)
const backup = {
  version: 1,
  lastUpdated: '2026-12-18T19:29:35.000Z',
  match: { seed_key: KEY, status: 'live', gameN: 950945, gamePin: '483920' },
  homeTeam: { name: 'Chaos Home' },
  awayTeam: { name: 'Chaos Away' },
  homePlayers: [],
  awayPlayers: [],
  sets: [{ index: 1, homePoints: 1, awayPoints: 0 }],
  events: [{ type: 'coin_toss', seq: 1 }, point(2)]
}
// the server now: 3:2
const server = {
  match: { external_id: KEY, status: 'live', game_n: 950945 },
  sets: [{ index: 1, home_points: 3, away_points: 2 }],
  events: [{ type: 'coin_toss', seq: 1 }, ...[2, 3, 4, 5, 6].map(point)]
}

beforeAll(offline)
afterAll(online)
beforeEach(async () => {
  cleanup()
  vi.mocked(selectBackupFile).mockReset()
  vi.mocked(restoreMatchFromJson).mockReset()
  vi.mocked(fetchMatchByPin).mockReset()
  await Promise.all(db.tables.map(table => table.clear()))
})

async function previewFile() {
  selectBackupFile.mockResolvedValue(structuredClone(backup))
  fetchMatchByPin.mockResolvedValue(structuredClone(server))
  restoreMatchFromJson.mockResolvedValue(null)
  mountApp()
  await waitFor(() => expect(button('Restore match')).toBeTruthy())
  fireEvent.click(button('Restore match'))
  await waitFor(() => expect(button(tb.selectBackupFile)).toBeTruthy())
  fireEvent.click(button(tb.selectBackupFile))
  await waitFor(() => expect(document.querySelector('[data-testid="restore-older-than-server"]')).toBeTruthy())
}

describe('App: a backup older than the server\'s copy', () => {
  it('says what the server has more; no one-tap restore; the safe choice first', async () => {
    await previewFile()
    expect(fetchMatchByPin).toHaveBeenCalledWith('483920', 950945)
    const warning = document.querySelector('[data-testid="restore-older-than-server"]').textContent
    expect(warning).toContain(tb.olderThanServer_other.replace('{{count}}', '4').replace('{{score}}', '3:2'))
    expect(button(tb.preview.confirmRestore)).toBeFalsy()
    expect(button(tb.continueFromServer)).toBeTruthy()
    expect(document.querySelector('[data-testid="restore-preview-saved-at"]')).toBeTruthy()
  })

  it('the older copy only after its own confirmation, which names the loss', async () => {
    await previewFile()
    fireEvent.click(button(tb.restoreOlderAnyway))
    await waitFor(() => expect(document.body.textContent).toContain(tb.olderConfirm_other.replace('{{count}}', '4')))
    expect(restoreMatchFromJson).not.toHaveBeenCalled()
    fireEvent.click(button(en.common.yes))
    await waitFor(() => expect(restoreMatchFromJson).toHaveBeenCalledTimes(1))
    expect(restoreMatchFromJson.mock.calls[0][0].sets).toEqual(backup.sets)
    // the server takes it only with the count the scorer was warned about (OV_RESTORE_OLDER)
    expect(restoreMatchFromJson.mock.calls[0][1]).toMatchObject({ confirmOlder: { more: 4 } })
  })
})
