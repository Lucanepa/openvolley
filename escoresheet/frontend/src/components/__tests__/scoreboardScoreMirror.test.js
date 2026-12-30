import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const sb = readFileSync(resolve(__dirname, '../Scoreboard.jsx'), 'utf8')
const scoreBlock = () => {
  const a = sb.indexOf('{/* Score display */}')
  return sb.slice(a, sb.indexOf("{renderServeSide('right')}", a))
}

describe('the big score: both numbers as wide as two digits, one digit in the middle (owner 30.12.2026)', () => {
  it('the colon stands between two equal boxes', () => {
    expect(sb).toMatch(/const TWO_DIGITS = \{ display: 'flex', justifyContent: 'center', width: '2ch'/)
    const block = scoreBlock()
    for (const side of ['left', 'right']) expect(block).toMatch(new RegExp(`data-testid="score-${side}" style=\\{\\{\\s*\\.\\.\\.TWO_DIGITS,`))
    expect(block).not.toMatch(/justifySelf: '(start|end)'/)
  })
})
