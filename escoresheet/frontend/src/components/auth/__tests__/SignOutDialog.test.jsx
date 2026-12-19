import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import '../../../i18n'

const signOut = vi.fn(async () => ({ error: null }))
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ signOut }) }))
vi.mock('../../../lib/passkeys', () => ({ passkeysPossible: () => false, isSharedDevice: () => false, markSharedDevice: vi.fn() }))

import SignOutDialog from '../SignOutDialog'

const setup = (rows) => {
  const wipe = vi.fn(async () => {})
  const reload = vi.fn()
  render(<SignOutDialog open onClose={() => {}} unsentOf={async () => rows} wipe={wipe} reload={reload} />)
  return { wipe, reload }
}
const tick = (id) => fireEvent.click(screen.getByTestId(id).querySelector('input') || screen.getByTestId(id))

beforeEach(() => signOut.mockClear())

describe('sign-out dialog', () => {
  it('the tick is off: signs out and removes nothing', async () => {
    const { wipe, reload } = setup([{ game: '12', changes: 3 }])
    fireEvent.click(screen.getByTestId('signout-submit'))
    await waitFor(() => expect(signOut).toHaveBeenCalled())
    expect(wipe).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })

  it('ticked and nothing unsent: removes after the sign-out', async () => {
    const { wipe, reload } = setup([])
    tick('signout-remove-matches')
    // the count is read first: no answer yet, no removal
    await waitFor(() => expect(screen.getByTestId('signout-submit').disabled).toBe(false))
    fireEvent.click(screen.getByTestId('signout-submit'))
    await waitFor(() => expect(wipe).toHaveBeenCalled())
    expect(signOut).toHaveBeenCalled()
    await waitFor(() => expect(reload).toHaveBeenCalled())
  })

  it('ticked with unsent changes: names the game and the count, and needs the second tick', async () => {
    const { wipe } = setup([{ game: '12', changes: 3 }, { game: '9', changes: 0, local: true }])
    tick('signout-remove-matches')
    const loss = await screen.findByTestId('signout-loss')
    expect(loss.textContent).toContain('Game 12: 3 changes')
    // a match scored without an account is named too: only this device holds it
    expect(loss.textContent).toContain('Game 9: scored without an account, it is only on this device')
    expect(screen.getByTestId('signout-submit').disabled).toBe(true)
    fireEvent.click(screen.getByTestId('signout-submit'))
    expect(signOut).not.toHaveBeenCalled()
    tick('signout-confirm-loss')
    await waitFor(() => expect(screen.getByTestId('signout-submit').disabled).toBe(false))
    fireEvent.click(screen.getByTestId('signout-submit'))
    await waitFor(() => expect(wipe).toHaveBeenCalled())
  })
})
