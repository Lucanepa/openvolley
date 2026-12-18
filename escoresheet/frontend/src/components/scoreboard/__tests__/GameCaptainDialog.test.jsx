// A1-F3: the Game captain dialog never opens without choices (an empty grid
// after a reopened set's line-up), and offers the six on court when it has them.
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import '../../../i18n'
import GameCaptainDialog from '../GameCaptainDialog'

describe('GameCaptainDialog choose mode', () => {
  it('renders nothing when there is no one on court to choose', () => {
    const { container } = render(<GameCaptainDialog mode="choose" lineup={{}} onSelect={vi.fn()} onClose={vi.fn()} />)
    expect(container.innerHTML).toBe('')
  })
  it('offers each player on court as a choice', () => {
    const onSelect = vi.fn()
    render(<GameCaptainDialog mode="choose" lineup={{ I: '4', II: '7', VI: '9' }} onSelect={onSelect} onClose={vi.fn()} />)
    screen.getByText('7').click()
    expect(onSelect).toHaveBeenCalledWith('7', false)
  })
})
