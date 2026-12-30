import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import '../../i18n'
import MissingInfo from '../MissingInfo'

describe('MissingInfo', () => {
  it('a "!" that lists everything on a tap; nothing when nothing is missing', () => {
    const { rerender } = render(<MissingInfo id="n" items={['Date: invalid', 'Hall']} />)
    expect(screen.queryByText(/Hall/)).toBeNull()
    fireEvent.click(screen.getByTestId('n'))
    expect(screen.getByText(/Date: invalid/)).toBeInTheDocument()
    expect(screen.getByText(/Hall/)).toBeInTheDocument()
    rerender(<MissingInfo id="n" items={[]} />)
    expect(screen.queryByTestId('n')).toBeNull()
  })
})
