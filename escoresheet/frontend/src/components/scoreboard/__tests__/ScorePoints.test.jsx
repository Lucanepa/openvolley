import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import ScorePoints from '../ScorePoints'

afterEach(cleanup)

describe('ScorePoints: blinks when the team gets a point', () => {
  it('a point blinks, each point anew; opening, undo and a change of courts do not', () => {
    const { container, rerender } = render(<ScorePoints team="home" points={4} />)
    const digits = () => container.firstChild
    const blinks = () => digits().classList.contains('score-blink')
    expect(blinks()).toBe(false)
    rerender(<ScorePoints team="home" points={5} />)
    expect([digits().textContent, blinks()]).toEqual(['5', true])
    const first = digits()
    rerender(<ScorePoints team="home" points={6} />)
    expect(blinks()).toBe(true)
    expect(digits()).not.toBe(first)
    rerender(<ScorePoints team="home" points={5} />)
    expect(blinks()).toBe(false)
    rerender(<ScorePoints team="away" points={6} />)
    expect([digits().textContent, blinks()]).toEqual(['6', false])
  })
})
