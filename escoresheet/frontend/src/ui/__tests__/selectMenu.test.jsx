// The app's own list for native selects (ui/selectMenu.js)
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { useState } from 'react'
import { closeSelectMenu, installSelectMenu } from '../selectMenu.js'

installSelectMenu()
afterEach(() => { closeSelectMenu(); cleanup() })

const panel = () => document.querySelector('.ov-select-menu')
const rows = () => [...panel().querySelectorAll('[role=option]')]

function Level({ onPick, disabled }) {
  const [v, setV] = useState('senior')
  return (
    <select aria-label="Match level" disabled={disabled} value={v} onChange={(e) => { setV(e.target.value); onPick?.(e.target.value) }}>
      <option value="">{''}</option>
      <option value="senior">Senior</option>
      <option value="u23">U23</option>
      <option value="u19" disabled>U19</option>
    </select>
  )
}

describe('selectMenu', () => {
  it('a press opens our list instead of the browser\'s; a click picks through the normal change event', () => {
    const onPick = vi.fn()
    const { getByLabelText } = render(<Level onPick={onPick} />)
    const select = getByLabelText('Match level', { selector: 'select' })
    expect(fireEvent.mouseDown(select)).toBe(false) // default prevented: no native list
    expect(rows().map(r => r.textContent)).toEqual(['–', 'Senior', 'U23', 'U19'])
    expect(rows()[1].getAttribute('aria-selected')).toBe('true')
    fireEvent.click(rows()[3]) // disabled: nothing
    expect(onPick).not.toHaveBeenCalled()
    fireEvent.click(rows()[2])
    expect(onPick).toHaveBeenCalledWith('u23')
    expect(select.value).toBe('u23')
    expect(panel()).toBeNull()
  })

  it('arrows and Enter pick, disabled ones are passed over; Escape closes only the list', () => {
    const onKey = vi.fn()
    const onPick = vi.fn()
    const { getByLabelText } = render(<div onKeyDown={onKey}><Level onPick={onPick} /></div>)
    const select = getByLabelText('Match level', { selector: 'select' })
    fireEvent.mouseDown(select)
    fireEvent.keyDown(select, { key: 'Escape' })
    expect(panel()).toBeNull()
    expect(onKey).not.toHaveBeenCalled()
    fireEvent.mouseDown(select)
    fireEvent.keyDown(select, { key: 'ArrowDown' })
    fireEvent.keyDown(select, { key: 'ArrowDown' }) // U19 is disabled: stays on U23
    fireEvent.keyDown(select, { key: 'Enter' })
    expect(onPick).toHaveBeenCalledWith('u23')
  })

  it('a second press, or one outside, closes it; a disabled select does not open', () => {
    const { getByLabelText, rerender } = render(<Level />)
    const select = getByLabelText('Match level', { selector: 'select' })
    fireEvent.mouseDown(select)
    fireEvent.mouseDown(select)
    expect(panel()).toBeNull()
    fireEvent.mouseDown(select)
    fireEvent.mouseDown(document.body)
    expect(panel()).toBeNull()
    rerender(<Level disabled />)
    fireEvent.mouseDown(select)
    expect(panel()).toBeNull()
  })
})
