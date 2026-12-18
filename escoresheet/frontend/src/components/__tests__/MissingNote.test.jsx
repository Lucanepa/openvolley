import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import MissingNote from '../MissingNote'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, opts) => (opts && opts.list ? `${key}: ${opts.list}` : key) })
}))

// A disabled primary button says what is missing in words, all at once (A5-F9)
describe('MissingNote', () => {
  it('lists every missing item in one visible line', () => {
    render(<MissingNote id="n" items={['Date: invalid', 'Hall', 'Game #: digits only']} />)
    const line = screen.getByTestId('n')
    expect(line.textContent).toBe('warnings.stillMissing: Date: invalid, Hall, Game #: digits only')
    expect(line.getAttribute('role')).toBe('status')
  })
  it('renders nothing when nothing is missing', () => {
    const { container } = render(<MissingNote id="n" items={[]} />)
    expect(container.textContent).toBe('')
  })
})
