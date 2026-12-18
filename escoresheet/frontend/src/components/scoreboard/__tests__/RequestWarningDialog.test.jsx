import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import RequestWarningDialog from '../RequestWarningDialog.jsx'

// Owner D3 (18.12.2026): a request warning records nothing by default. Its
// primary, focused button is Cancel; every record option is a secondary
// choice, labelled "only if the referee says so", and says what it records.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key) => key })
}))

const team = { label: 'A', name: 'Lions', paint: undefined }
const opponent = { label: 'B', name: 'Rhinos' }
const CONS = { improper: 'improper_request', delay: 'delay_warning' }

function renderIt(props = {}) {
  const onChoose = vi.fn()
  const issue = { reason: 'substitution_limit', kind: 'warn', rule: '15.11.1.4', options: ['improper', 'delay', 'cancel'], ...props.issue }
  render(<RequestWarningDialog issue={issue} team={team} opponent={opponent} consequences={props.consequences || CONS} details={props.details || {}} onChoose={onChoose} />)
  return onChoose
}

describe('RequestWarningDialog: nothing recorded by default (owner D3)', () => {
  beforeEach(() => { document.body.innerHTML = '' })

  it('Cancel is the focused, first button, and rendering records nothing', () => {
    const onChoose = renderIt()
    const buttons = screen.getAllByRole('button')
    expect(buttons[0].getAttribute('data-option')).toBe('cancel')
    expect(document.activeElement).toBe(buttons[0])
    expect(onChoose).not.toHaveBeenCalled()
  })

  it('a record option is a separate, explicit tap (only if the referee says so)', () => {
    const onChoose = renderIt()
    const improper = document.querySelector('[data-option="improper"]')
    expect(improper.textContent).toContain('scoreboard.requestWarning.options.improper')
    expect(onChoose).not.toHaveBeenCalled()
    fireEvent.click(improper)
    expect(onChoose).toHaveBeenCalledTimes(1)
    expect(onChoose).toHaveBeenCalledWith('improper')
  })

  it('the Cancel button closes without recording', () => {
    const onChoose = renderIt()
    fireEvent.click(document.querySelector('[data-option="cancel"]'))
    expect(onChoose).toHaveBeenCalledWith('cancel')
  })

  it('the delay option names a delay penalty when the ladder resolves one', () => {
    renderIt({ issue: { options: ['improper', 'delay', 'cancel'] }, consequences: { improper: 'improper_request', delay: 'delay_penalty' } })
    expect(document.querySelector('[data-option="delay"]').textContent).toContain('scoreboard.requestWarning.options.delayPenalty')
  })

  it('no time-out option of the old third-time-out warning is offered', () => {
    renderIt({ issue: { reason: 'third_timeout', kind: 'notice', options: [] } })
    expect(document.querySelector('[data-option="timeoutStarted"]')).toBeNull()
    expect(document.querySelectorAll('[data-option]')).toHaveLength(1)
  })
})
