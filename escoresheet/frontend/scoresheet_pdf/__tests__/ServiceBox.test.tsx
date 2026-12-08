import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { ServiceBox, SubstitutionCells, TICK_START } from '../components/ServiceBox'
import { SERVICE_NUMBER_DROP_MM, SERVICE_NUMBER_PX, SUB_SCORE_PX } from '../components/Marks'
import { cssValue } from '../../src/__tests__/cssValue.js'

// The owner (2026-10-24): the tick through the round number ran into the team
// score written in the box; the score sits lower and the tick is shorter from
// its bottom left.
const round = (over: Record<string, unknown> = {}) => ({ position: 0, box: 2, ticked: true, points: 22, circled: false, ...over })
const points = (c: HTMLElement) => c.querySelector('[data-mark="service-points"]') as HTMLElement

describe('a service box', () => {
  afterEach(() => cleanup())

  it('the score at the loss of service sits below the tick', () => {
    const { container } = render(<ServiceBox num={2} round={round()} />)
    expect(container.querySelector('[data-mark="round-tick"]')).not.toBeNull()
    expect(points(container).textContent).toBe('22')
    expect(points(container).style.transform).toBe(`translateY(${SERVICE_NUMBER_DROP_MM}mm)`)
  })

  it('a circled final stays centred in its ring, with a white edge where the tick crosses it', () => {
    const { container } = render(<ServiceBox num={2} round={round({ points: 25, circled: true })} />)
    expect(points(container).style.transform).toBe('')
    // white: the first of its shadows, in the form the style reads back
    expect(points(container).style.textShadow).toContain(cssValue('text-shadow', '1px 0 0 #fff'))
  })

  it('the lowered score clears the tick and stays inside its 5 mm box', () => {
    const pxToMm = (px: number) => px * 25.4 / 96
    // the tick: a 2.4 mm square from 0.2 mm above the box; its lowest point
    const tickEndMm = -0.2 + 2.4 * (100 - TICK_START) / 100
    expect(tickEndMm).toBeLessThan(1.6) // it started 1.9 mm down (x1 = 12)
    // bold digits are ~0.72 em tall, centred in the box
    const inkHalfMm = pxToMm(SERVICE_NUMBER_PX) * 0.72 / 2
    expect(2.5 - inkHalfMm + SERVICE_NUMBER_DROP_MM).toBeGreaterThan(tickEndMm + 0.1)
    expect(2.5 + inkHalfMm + SERVICE_NUMBER_DROP_MM).toBeLessThan(5 - 0.2)
  })
})

// The owner (2026-12-08): at 12 px two two-digit scores touched the cell's rules
describe('the scores of a substitution', () => {
  afterEach(() => cleanup())

  it('two two-digit scores stay clear of the 10 mm cell\'s rules', () => {
    const { getByText } = render(<SubstitutionCells subs={[{ playerOut: 7, playerIn: 3, score: '14:17', isCircled: true }, { playerOut: 3, playerIn: 7, score: '19:23', isCircled: false }]} lastCol={false} />)
    expect((getByText('14').parentElement as HTMLElement).style.fontSize).toBe(`${SUB_SCORE_PX}px`)
    // "dd:dd" in tabular digits is 2.86 em (measured in Chromium), plus the two 2 px gaps
    const widthPx = SUB_SCORE_PX * 2.86 + 4
    const insidePx = 10 * 96 / 25.4 - 1
    expect((insidePx - widthPx) / 2 * 25.4 / 96).toBeGreaterThan(0.5)
  })
})
