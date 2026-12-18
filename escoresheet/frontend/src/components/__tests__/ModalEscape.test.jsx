import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import Modal from '../Modal'
import { MIN_SIGNATURE_PX, inkIsEnough } from '../SignaturePad.jsx'

describe('Modal Escape (A5-F20): only the topmost layer, and only where it asks for it', () => {
  it('closeOnEscape: Escape closes the modal', () => {
    const onClose = vi.fn()
    render(<Modal title="Options" open onClose={onClose} closeOnEscape><p>x</p></Modal>)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('without closeOnEscape Escape does nothing (decision dialogs stay)', () => {
    const onClose = vi.fn()
    render(<Modal title="Decision" open onClose={onClose}><p>x</p></Modal>)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a dialog on top that does not close on Escape shields the one below', () => {
    const below = vi.fn()
    const above = vi.fn()
    const { unmount } = render(<Modal title="Options" open onClose={below} closeOnEscape><p>a</p></Modal>)
    const top = render(<Modal title="Confirm" open onClose={above}><p>b</p></Modal>)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(below).not.toHaveBeenCalled()
    expect(above).not.toHaveBeenCalled()
    top.unmount()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(below).toHaveBeenCalledTimes(1)
    unmount()
  })
})

describe('signature pad ink (A5-F20): a flick is no signature', () => {
  it('a 3 px flick is not enough, a real stroke is', () => {
    expect(inkIsEnough({ minX: 10, maxX: 13, minY: 10, maxY: 12 })).toBe(false)
    expect(inkIsEnough({ minX: 10, maxX: 10 + MIN_SIGNATURE_PX, minY: 10, maxY: 10 })).toBe(true)
    expect(inkIsEnough({ minX: 0, maxX: 2, minY: 0, maxY: MIN_SIGNATURE_PX })).toBe(true)
    expect(inkIsEnough(null)).toBe(false)
  })
})

// Retest R1 18.12.2026: the setup / home Options ignored Escape, the
// scoreboard's closed: both Options dialogs ask for it
describe('Options dialogs close on Escape', () => {
  it('home (setup) and scoreboard Options pass closeOnEscape', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    for (const f of ['../options/HomeOptionsModal.jsx', '../options/ScoreboardOptionsModal.jsx']) {
      expect(readFileSync(resolve(__dirname, f), 'utf8'), f).toMatch(/\n\s+closeOnEscape\n/)
    }
  })
})
