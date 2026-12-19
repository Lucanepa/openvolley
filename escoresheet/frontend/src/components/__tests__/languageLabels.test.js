// Final human test 18.12.2026: the language menu listed "DE" twice (German
// and Swiss German). Each header's entries carry distinct labels; Swiss
// German reads "DE-CH" as in the manager app.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

describe('language menu labels are distinct', () => {
  for (const file of ['../MainHeader.jsx', '../SimpleHeader.jsx', '../DashboardHeader.jsx']) {
    it(file, () => {
      const src = readFileSync(resolve(__dirname, file), 'utf8')
      const labels = [...src.matchAll(/\{ code: '([a-zA-Z-]+)', Flag: \w+, label: '([^']+)' \}/g)].map(m => m[2])
      expect(labels.length).toBe(5)
      expect(new Set(labels).size).toBe(labels.length)
      expect(src).toContain("{ code: 'de-CH', Flag: FlagCH, label: 'DE-CH' }")
    })
  }
})
