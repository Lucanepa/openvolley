// The "This device" switch in Match Setup (owner 30.12.2026): on asks for the
// folder and writes a first backup at once; cancelled, nothing is switched on.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('../../db/db', () => {
  const t = { hook: () => ({ unsubscribe () {} }), get: async () => null }
  return { db: { events: t, sets: t, matches: t } }
})
vi.mock('../../utils/appEntry', async (importOriginal) => ({ ...(await importOriginal()), isScorerEntry: () => true }))
const manager = vi.hoisted(() => ({ select: null, write: null }))
vi.mock('../../utils/backupManager', async (importOriginal) => ({
  ...(await importOriginal()),
  isFileSystemAccessSupported: () => true,
  getStoredDirectoryHandle: async () => null,
  selectBackupDirectory: (...a) => manager.select(...a),
  writeMatchBackup: (...a) => manager.write(...a)
}))

import useAutoBackup from '../useAutoBackup'

describe('useAutoBackup setDeviceBackup, a browser with folder access', () => {
  beforeEach(() => { localStorage.clear(); manager.write = vi.fn(async () => ({ success: true })) })

  it('on: the folder is asked for, the first backup written, the switch kept; off again', async () => {
    const handle = { name: 'Backups' }
    manager.select = vi.fn(async () => handle)
    const { result } = renderHook(() => useAutoBackup(7))
    await act(async () => { expect(await result.current.setDeviceBackup(true)).toBe(true) })
    expect(manager.write).toHaveBeenCalledWith(7, handle)
    expect(result.current).toMatchObject({ autoBackupEnabled: true, backupDirName: 'Backups', backupError: null })
    expect(result.current.lastBackup).toBeInstanceOf(Date)
    await act(async () => { await result.current.setDeviceBackup(false) })
    expect(result.current.autoBackupEnabled).toBe(false)
  })

  it('cancelled: stays off, no error; a folder that cannot be written says so', async () => {
    manager.select = vi.fn(async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }) })
    const { result } = renderHook(() => useAutoBackup(7))
    await act(async () => { expect(await result.current.setDeviceBackup(true)).toBe(false) })
    expect(result.current).toMatchObject({ autoBackupEnabled: false, backupError: null })
    manager.select = vi.fn(async () => ({ name: 'Full' }))
    manager.write = vi.fn(async () => ({ success: false, error: 'disk full' }))
    await act(async () => { expect(await result.current.setDeviceBackup(true)).toBe(false) })
    expect(result.current.backupError).toBe('disk full')
  })
})
