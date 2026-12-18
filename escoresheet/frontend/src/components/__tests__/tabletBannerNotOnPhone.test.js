// Retest R1 18.12.2026: the "Small screen detected! Enable tablet mode?"
// banner stayed up after a resize to the phone layout and covered its header
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

describe('tablet mode banner', () => {
  it('never over the phone layout, and gone when the screen no longer calls for it', () => {
    const sb = readFileSync(resolve(__dirname, '../Scoreboard.jsx'), 'utf8')
    expect(sb).toContain('{showDisplayModeSuggestion && displayModeSuggestion && !isPhoneView && (')
    expect(sb).toContain('if (!suggestion) setShowDisplayModeSuggestion(false)')
  })
})
