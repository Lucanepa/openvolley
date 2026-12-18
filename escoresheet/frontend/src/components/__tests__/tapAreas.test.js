// A5-F17 (retest R1 18.12.2026): the date / time picker icons (28 px) and the
// header's "Game #" chip (28 px high) get 44 px tap areas
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const src = (f) => readFileSync(resolve(__dirname, f), 'utf8')

describe('44 px tap areas', () => {
  it('picker icon buttons: 28 px + 2 × 8 px', () => {
    expect(src('../../ui/DateField.jsx')).toContain("!bare && size !== 'lg' && \"before:absolute before:-inset-2 before:content-['']\"")
  })
  it('the header match chip: 28 px high + 2 × 8 px', () => {
    expect(src('../MainHeader.jsx')).toContain("relative inline-flex h-7 items-center justify-center gap-1 rounded-full border text-xs font-semibold tabular-nums transition-colors cursor-pointer before:absolute before:inset-x-0 before:-inset-y-2 before:content-['']")
  })
})
