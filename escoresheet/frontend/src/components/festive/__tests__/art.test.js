import { describe, it, expect } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ART } from '../art'
import { THEMES } from '../holidays'

describe('holiday drawings', () => {
  it('every theme with a logo drawing has its WebP in public/festive/', () => {
    const withArt = THEMES.filter((t) => ART[t])
    expect(withArt).toEqual(['xmas', 'easter', 'aug1', 'halloween'])
    for (const t of withArt) {
      expect(existsSync(join(process.cwd(), 'public/festive', ART[t].file)), t).toBe(true)
    }
  })
  it('New Year has no logo drawing', () => {
    expect(ART.nye).toBeUndefined()
  })
})
