/** A copy locked "Scored on another device" whose match was deleted there: says so, only a way home. */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key) => key, i18n: { language: 'en' } })
}))
import ScorerMovedModal from '../ScorerMovedModal'

afterEach(cleanup)

describe('ScorerMovedModal deleted', () => {
  it('shows the deleted text and Back to Home, no take back', () => {
    const onClose = vi.fn()
    render(<ScorerMovedModal scorer={null} guest deleted onTakeBack={vi.fn()} onClose={onClose} onPreview={vi.fn()} onScoresheet={vi.fn()} />)
    expect(screen.getByText('scorerMoved.deletedElsewhere')).toBeTruthy()
    expect(screen.queryByText('scorerMoved.takeBack')).toBeNull()
    fireEvent.click(screen.getByText('scorerMoved.deletedClose'))
    expect(onClose).toHaveBeenCalled()
  })

  it('without deleted it still offers the take back', () => {
    render(<ScorerMovedModal scorer={null} guest onTakeBack={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText('scorerMoved.takeBack')).toBeTruthy()
  })
})
