// Final human test 18.12.2026: name fields used CSS capitalize, so "von
// Allmen" showed as "Von Allmen" while the sheet printed it as typed. Names
// (players, officials, line judges) are shown as typed.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const NAME = /lastName|firstName|lineJudge|cell-last|cell-first/

describe('name fields are shown as typed (no CSS capitalize)', () => {
  for (const file of ['../MatchSetup.jsx', '../CoinToss.jsx']) {
    it(file, () => {
      const src = readFileSync(resolve(__dirname, file), 'utf8')
      const lines = src.split('\n')
      // an input's own line, or the className line right under its name label
      const offenders = lines.filter((l, i) => /capitalize/.test(l) && (NAME.test(l) || NAME.test(lines.slice(Math.max(0, i - 4), i).join(' '))))
      expect(offenders).toEqual([])
    })
  }
})
