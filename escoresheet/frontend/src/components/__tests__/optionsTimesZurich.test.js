// Backup times in the Options dialogs follow the app's clock and form (the
// Zürich clock, utils ui/format), not the browser locale (round 2 follow-up)
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

describe('Options dialogs: no browser-locale times', () => {
  for (const f of ['../options/HomeOptionsModal.jsx', '../options/ScoreboardOptionsModal.jsx']) {
    it(f, () => {
      const src = readFileSync(resolve(__dirname, f), 'utf8')
      expect(src).not.toMatch(/toLocale(Time|Date)?String\(/)
    })
  }
})
