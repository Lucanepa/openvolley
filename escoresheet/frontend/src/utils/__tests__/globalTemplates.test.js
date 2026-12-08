import { describe, it, expect, vi } from 'vitest'
import { unzipSync } from 'fflate'

// the Global templates go through shareFile: on the iPhone / iPad app a hidden
// download did nothing (the share sheet's "Save to Files" takes it there)
const shareFile = vi.fn(async () => 'shared')
vi.mock('../shareFile', () => ({ shareFile: (...a) => shareFile(...a) }))

import { downloadGlobalTemplate } from '../globalTemplates'

describe('downloadGlobalTemplate', () => {
  it('hands an .xlsx workbook to shareFile, games and rosters', async () => {
    for (const [kind, name] of [['games', 'openvolley-games.xlsx'], ['rosters', 'openvolley-rosters.xlsx']]) {
      shareFile.mockClear()
      expect(await downloadGlobalTemplate(kind)).toBe('shared')
      const [blob, filename, opts] = shareFile.mock.calls[0]
      expect(filename).toBe(name)
      expect(opts.mime).toMatch(/spreadsheetml/)
      const parts = unzipSync(new Uint8Array(await blob.arrayBuffer()))
      expect(Object.keys(parts)).toContain('xl/worksheets/sheet1.xml')
    }
  })
})
