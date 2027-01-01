import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import '../../../i18n'
// the account's state, changed per test
const state = { user: { id: 'u-1' }, access: {}, reloadAccess: vi.fn() }
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => state }))
const reauth = vi.fn()
const addPasskey = vi.fn()
const requestPasskeySetupCode = vi.fn()
vi.mock('../../../lib/apiClient', () => ({
  apiAuth: {
    reauth: (...a) => reauth(...a),
    addPasskey: (...a) => addPasskey(...a),
    requestPasskeySetupCode: (...a) => requestPasskeySetupCode(...a)
  }
}))
const markPasskeyHere = vi.fn()
vi.mock('../../../lib/passkeys', () => ({
  runPasskeySignIn: vi.fn(), runPasskeySetUp: vi.fn(),
  isPasskeyCancel: () => false, markPasskeyHere: (...a) => markPasskeyHere(...a)
}))
import AdminPasskeyCard from '../AdminPasskeyCard'

beforeEach(() => {
  state.access = { adminLocked: true, hasPasskey: true }
  state.reloadAccess = vi.fn()
  reauth.mockReset().mockResolvedValue({ data: {}, error: null })
  addPasskey.mockReset().mockResolvedValue({ data: { passkey: { id: 'p-1' } }, error: null })
  requestPasskeySetupCode.mockReset().mockResolvedValue({ data: { sent: true }, error: null })
  markPasskeyHere.mockClear()
})

describe('the admin passkey card', () => {
  it('is not shown when the admin rights are not locked', () => {
    state.access = { adminLocked: false, hasPasskey: true }
    const { container } = render(<AdminPasskeyCard />)
    expect(container.innerHTML).toBe('')
  })

  it('with a passkey: the title and "Use passkey"; the passkey confirms the session, then the access is read again', async () => {
    render(<AdminPasskeyCard />)
    expect(screen.getByRole('heading', { name: 'Admin rights need your passkey' })).toBeTruthy()
    expect(screen.queryByTestId('admin-passkey-setup')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Use passkey' }))
    await waitFor(() => expect(state.reloadAccess).toHaveBeenCalled())
    expect(reauth).toHaveBeenCalledWith({}, expect.any(Function))
  })

  it('a refused passkey says why and does not reload', async () => {
    reauth.mockResolvedValue({ data: null, error: { code: 'passkey_unknown', status: 401 } })
    render(<AdminPasskeyCard />)
    fireEvent.click(screen.getByRole('button', { name: 'Use passkey' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain("isn't known here")
    expect(state.reloadAccess).not.toHaveBeenCalled()
  })

  it('a passkey that does not work here (its app never answers): one is added on this device with the mailed code', async () => {
    reauth.mockReturnValue(new Promise(() => {}))
    render(<AdminPasskeyCard />)
    fireEvent.click(screen.getByRole('button', { name: 'Use passkey' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add a passkey on this device' }))
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'pw-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }))
    fireEvent.change(await screen.findByLabelText('Code from the mail'), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Set up passkey' }))
    await waitFor(() => expect(state.reloadAccess).toHaveBeenCalled())
    expect(addPasskey).toHaveBeenCalledWith({ password: 'pw-1', code: '123456', lang: expect.any(String) }, expect.any(Function))
  })

  it('without a passkey: first the password and "Send code", then the mailed code', async () => {
    state.access = { adminLocked: true, hasPasskey: false }
    render(<AdminPasskeyCard />)
    expect(screen.queryByLabelText('Code from the mail')).toBeNull()
    expect(screen.getByRole('button', { name: 'Send code' }).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'pw-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }))
    await screen.findByLabelText('Code from the mail')
    const setUp = screen.getByRole('button', { name: 'Set up passkey' })
    expect(setUp.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Code from the mail'), { target: { value: '12ab34' } })
    expect(screen.getByLabelText('Code from the mail').value).toBe('1234')
    expect(setUp.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Code from the mail'), { target: { value: '123456' } })
    expect(setUp.disabled).toBe(false)
    fireEvent.click(setUp)
    await waitFor(() => expect(state.reloadAccess).toHaveBeenCalled())
    expect(addPasskey).toHaveBeenCalledWith({ password: 'pw-1', code: '123456', lang: expect.any(String) }, expect.any(Function))
    expect(markPasskeyHere).toHaveBeenCalledWith('u-1', true)
  })

  it('sends the code to the mailed address after the password, and says what went wrong with a wrong code', async () => {
    state.access = { adminLocked: true, hasPasskey: false }
    addPasskey.mockResolvedValue({ data: null, error: { code: 'passkey_code_invalid', status: 401 } })
    render(<AdminPasskeyCard />)
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'pw-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }))
    await waitFor(() => expect(requestPasskeySetupCode).toHaveBeenCalledWith({ password: 'pw-1', lang: expect.any(String) }))
    fireEvent.change(await screen.findByLabelText('Code from the mail'), { target: { value: '000000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Set up passkey' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('That code is not right')
    expect(state.reloadAccess).not.toHaveBeenCalled()
  })

  it('a refused code request is said in words too', async () => {
    state.access = { adminLocked: true, hasPasskey: false }
    requestPasskeySetupCode.mockResolvedValue({ data: null, error: { code: 'code_not_needed', status: 400 } })
    render(<AdminPasskeyCard />)
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'pw-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('No code is needed')
  })
})
