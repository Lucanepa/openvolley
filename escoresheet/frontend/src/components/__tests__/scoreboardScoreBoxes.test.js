import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const sb = readFileSync(resolve(__dirname, '../Scoreboard.jsx'), 'utf8')
const css = readFileSync(resolve(__dirname, '../../styles.css'), 'utf8')
const scoreBlock = () => {
  const a = sb.indexOf('{/* Score display */}')
  return sb.slice(a, sb.indexOf("{renderServeSide('right')}", a))
}

describe('the big score: each number in its own box (owner 30.12.2026)', () => {
  it('two equal columns around the colon', () => {
    expect(scoreBlock()).toContain("gridTemplateColumns: '1.45em auto 1.45em'")
  })

  it('each number is centred in a box that fills its column, whatever the digits', () => {
    const block = scoreBlock()
    for (const side of ['left', 'right']) expect(block).toMatch(new RegExp(`data-testid="score-${side}" className="score-box"`))
    expect(block).not.toContain('justifySelf: \'end\'')
    expect((block.match(/textAlign: 'center'/g) || []).length).toBe(2)
    expect(css).toMatch(/\.score-box \{[^}]*width: 100%;[^}]*height: 1em;/)
  })
})
