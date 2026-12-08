// Options › Logs › "Send to support": what goes, an optional note, Send, the
// reference to quote; an empty log says so and offers diagnostics mode.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, opts) => (opts && typeof opts === 'object' && 'count' in opts ? `${key}:${opts.count}` : key) })
}))
vi.mock('../../db/db', () => ({ db: null }))
const support = vi.hoisted(() => ({ preview: vi.fn(), send: vi.fn() }))
vi.mock('../support', () => ({
  NOTE_MAX: 500,
  supportLogPreview: support.preview,
  sendSupportLog: support.send
}))
const diag = vi.hoisted(() => ({ setEnabled: vi.fn() }))
vi.mock('../index', () => ({
  diagnosticsState: () => ({ on: false, source: null, level: 'light', option: false, sink: 'ring' }),
  setDiagnosticsEnabled: diag.setEnabled,
  exportDiagnostics: vi.fn()
}))

import DiagnosticsSection from '../DiagnosticsSection'

describe('Send to support', () => {
  beforeEach(() => {
    support.preview.mockReset()
    support.send.mockReset()
    diag.setEnabled.mockReset()
  })

  it('says what goes, takes a note and shows the reference', async () => {
    support.preview.mockResolvedValue({ text: 'x', lines: 42 })
    support.send.mockResolvedValue({ reference: 'K7QF-3MXA', lines: 42 })
    render(<DiagnosticsSection testIdPrefix="t" tool="manager" db={null} />)
    fireEvent.click(screen.getByTestId('t-support-log-open'))
    expect(await screen.findByText('options.supportLog.lines:42')).toBeTruthy()
    expect(screen.getByText('options.supportLog.what')).toBeTruthy()
    expect(screen.getByText('options.supportLog.fullOff')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('options.supportLog.note'), { target: { value: 'The time-out dialog flashed' } })
    fireEvent.click(screen.getByTestId('t-support-log-send'))
    expect((await screen.findByTestId('t-support-log-reference')).textContent).toBe('K7QF-3MXA')
    expect(support.send).toHaveBeenCalledWith({ note: 'The time-out dialog flashed', tool: 'manager', app: 'indoor' })
  })

  it('an empty log: says so, Send stays off, and diagnostics mode can be switched on', async () => {
    support.preview.mockResolvedValue({ text: '', lines: 0 })
    diag.setEnabled.mockResolvedValue({ on: true, source: 'options', level: 'full', option: true, sink: 'ring' })
    render(<DiagnosticsSection testIdPrefix="t" db={null} />)
    fireEvent.click(screen.getByTestId('t-support-log-open'))
    expect(await screen.findByText('options.supportLog.empty')).toBeTruthy()
    expect(screen.getByTestId('t-support-log-send').disabled).toBe(true)
    fireEvent.click(screen.getByTestId('t-support-log-switch-on'))
    await waitFor(() => expect(diag.setEnabled).toHaveBeenCalledWith(true, { db: null }))
    await waitFor(() => expect(screen.queryByTestId('t-support-log')).toBeNull())
  })

  it('a failed send says why and keeps the note', async () => {
    support.preview.mockResolvedValue({ text: 'x', lines: 3 })
    support.send.mockResolvedValue({ error: 'rate' })
    render(<DiagnosticsSection testIdPrefix="t" db={null} />)
    fireEvent.click(screen.getByTestId('t-support-log-open'))
    await screen.findByText('options.supportLog.lines:3')
    fireEvent.change(screen.getByLabelText('options.supportLog.note'), { target: { value: 'keep me' } })
    fireEvent.click(screen.getByTestId('t-support-log-send'))
    expect(await screen.findByText('options.supportLog.errors.rate')).toBeTruthy()
    expect(screen.getByLabelText('options.supportLog.note').value).toBe('keep me')
  })
})
