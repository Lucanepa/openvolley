import { describe, it, expect, vi } from 'vitest'
import { prefersShare, shareFile, downloadBlob, NATIVE_SHARE_TYPES, nativeShareType } from '../shareFile.js'

// The native app writes the file with @capacitor/filesystem first
const nativeFs = vi.hoisted(() => ({
  Filesystem: { writeFile: async ({ path }) => ({ uri: `file:///data/user/0/com.openvolley.escoresheet/files/${path}` }) },
  Directory: { Data: 'DATA', External: 'EXTERNAL' }
}))
vi.mock('@capacitor/filesystem', () => nativeFs)

/**
 * Like a Capacitor plugin: every property is a method, `then` too; one the
 * plugin lacks rejects with "... is not implemented" (a promise resolved with
 * the bare plugin would call that `then` and never settle).
 */
const capacitorPlugin = (methods) => new Proxy({}, {
  get: (_, prop) => methods[prop] || (() => Promise.reject(new Error(`"OpenVolleyFiles.${String(prop)}()" is not implemented on android`)))
})

const blob = new Blob(['x'], { type: 'application/zip' })

function fakeWin({ ua = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)', share, canShare = () => true, native = false } = {}) {
  const clicks = []
  return {
    clicks,
    navigator: { userAgent: ua, platform: 'iPad', maxTouchPoints: 5, share, canShare },
    File: class { constructor(parts, name, opts) { this.name = name; this.type = opts?.type } },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
    document: { createElement: () => { const a = { click: () => clicks.push(a.download) }; return a } },
    Capacitor: native ? { isNativePlatform: () => true, getPlatform: () => 'ios' } : undefined
  }
}

describe('prefersShare', () => {
  it('is true on an iPad browser and in the native app, false on a desktop', () => {
    expect(prefersShare(fakeWin())).toBe(true)
    expect(prefersShare(fakeWin({ native: true }))).toBe(true)
    expect(prefersShare({ navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120', platform: 'Win32', maxTouchPoints: 0 } })).toBe(false)
  })
})

describe('shareFile (browser)', () => {
  it('opens the share sheet with the file', async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    const win = fakeWin({ share })
    await expect(shareFile(blob, 'a.zip', { win })).resolves.toBe('shared')
    expect(share).toHaveBeenCalledOnce()
    expect(share.mock.calls[0][0].files[0].name).toBe('a.zip')
    expect(win.clicks).toEqual([])
  })

  it('reports a closed share sheet as cancelled, without a download', async () => {
    const share = vi.fn().mockRejectedValue(Object.assign(new Error('x'), { name: 'AbortError' }))
    const win = fakeWin({ share })
    await expect(shareFile(blob, 'a.zip', { win })).resolves.toBe('cancelled')
    expect(win.clicks).toEqual([])
  })

  it('falls back to the download when sharing files is not possible', async () => {
    const win = fakeWin({ share: vi.fn(), canShare: () => false })
    await expect(shareFile(blob, 'a.zip', { win })).resolves.toBe('downloaded')
    expect(win.clicks).toEqual(['a.zip'])
  })

  it('falls back to the download when the share is refused without a tap', async () => {
    const share = vi.fn().mockRejectedValue(Object.assign(new Error('x'), { name: 'NotAllowedError' }))
    const win = fakeWin({ share })
    await expect(shareFile(blob, 'b.pdf', { win })).resolves.toBe('downloaded')
    expect(win.clicks).toEqual(['b.pdf'])
  })
})

describe('shareFile (native app)', () => {
  it('writes the file and hands it to the OpenVolleyFiles plugin (a Capacitor plugin is a thenable)', async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    const win = fakeWin({ native: true })
    win.Capacitor.registerPlugin = vi.fn(() => capacitorPlugin({ share }))
    await expect(shareFile(blob, 'match.zip', { win })).resolves.toBe('shared')
    expect(win.Capacitor.registerPlugin).toHaveBeenCalledWith('OpenVolleyFiles')
    expect(share).toHaveBeenCalledWith({ uri: 'file:///data/user/0/com.openvolley.escoresheet/files/OpenVolley/scoresheets/match.zip' })
    expect(win.clicks).toEqual([])
  }, 2000)
})

// Security audit 18.12.2026: the native share took only pdf, zip, xlsx; the
// guest downloads (.txt match info / PIN file, .json match data) failed there
describe('native share types', () => {
  it('maps the guest downloads and refuses anything else', () => {
    expect(nativeShareType('Game_418411_match_info.txt')).toBe('text/plain')
    expect(nativeShareType('MatchData_A_vs_B.JSON')).toBe('application/json')
    expect(nativeShareType('sheet.pdf')).toBe('application/pdf')
    expect(nativeShareType('match.zip')).toBe('application/zip')
    expect(nativeShareType('games.xlsx')).toMatch(/spreadsheetml/)
    expect(nativeShareType('debug.log')).toBeNull()
    expect(nativeShareType('noext')).toBeNull()
  })

  it('is the list the Android and iOS plugins accept', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const java = readFileSync(resolve(__dirname, '../../../android/app/src/main/java/com/openvolley/escoresheet/ScoresheetFilesPlugin.java'), 'utf8')
    const swift = readFileSync(resolve(__dirname, '../../../ios/App/App/ScoresheetFilesPlugin.swift'), 'utf8')
    const javaMap = Object.fromEntries([...java.matchAll(/endsWith\("\.(\w+)"\)\) return "([^"]+)"/g)].map(m => [m[1], m[2]]))
    expect(javaMap).toEqual(NATIVE_SHARE_TYPES)
    const swiftTypes = JSON.parse(/static let types: Set<String> = (\[[^\]]*\])/.exec(swift)[1])
    expect(swiftTypes.sort()).toEqual(Object.keys(NATIVE_SHARE_TYPES).sort())
  })

  it('the native app refuses an unknown type before writing anything', async () => {
    const win = { Capacitor: { isNativePlatform: () => true } }
    await expect(shareFile(new Blob(['x']), 'x.log', { win })).rejects.toThrow(/cannot share/)
  })
})

describe('downloadBlob (audit 20.12: each approval ZIP stayed allocated)', () => {
  it('clicks a hidden link and revokes its object URL afterwards', () => {
    vi.useFakeTimers()
    const a = { click: vi.fn() }
    const win = { document: { createElement: () => a }, URL: { createObjectURL: () => 'blob:zip', revokeObjectURL: vi.fn() } }
    downloadBlob(new Blob(['z']), 'game.zip', win)
    expect(a.click).toHaveBeenCalled()
    expect(a.download).toBe('game.zip')
    vi.advanceTimersByTime(60000)
    expect(win.URL.revokeObjectURL).toHaveBeenCalledWith('blob:zip')
    vi.useRealTimers()
  })
})
