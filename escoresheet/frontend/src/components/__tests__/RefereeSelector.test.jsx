import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key), i18n: { language: 'en' } })
}))
// GET /api/referees resolves each request when the test says so
const api = vi.hoisted(() => ({ pending: [], asked: [], one: null }))
vi.mock('../../lib/accountApi', () => ({
  fetchReferees: (q) => { api.asked.push(q); return new Promise((res) => api.pending.push(res)) },
  fetchReferee: (key) => api.one(key)
}))

import RefereeSelector, { REFEREE_SEARCH_DEBOUNCE_MS } from '../RefereeSelector'
import { PICKER_RESULTS } from '../pickerLayout'

async function answer(n, result) {
  await act(async () => {
    await waitFor(() => expect(api.pending[n]).toBeTypeOf('function'))
    api.pending[n](result)
  })
}
const rows = [
  { key: '80111', first_name: 'Anna', last_initial: 'M', licence: '80111', regions: ['SVRV'] },
  { key: '90294', first_name: 'Luca', last_initial: 'C', licence: '90294', regions: ['SVRZ'] },
  { key: 'n:0123456789abcdef', first_name: 'Ugo', last_initial: 'S', licence: null, regions: [] }
]
const list = (referees, more = false) => ({ data: { referees, more }, error: null })

// The box contract (pickerLayout.js): jsdom cannot measure, so assert the
// classes that fix the size. Width from the kit Modal, a fixed-height result area.
function expectFixedBox() {
  const panel = screen.getByRole('dialog')
  expect(panel.className).toMatch(/(^|\s)w-full(\s|$)/)
  expect(panel.className).toMatch(/(^|\s)max-w-md(\s|$)/)
  const list = screen.getByTestId('referee-picker-list')
  for (const cls of PICKER_RESULTS.split(' ')) expect(list.classList.contains(cls)).toBe(true)
  expect(PICKER_RESULTS).toMatch(/(^|\s)h-\S+/) // a height, not a max-height
  // nothing content-sized or animated on the way up to the panel
  for (let el = list; el && el !== document.body; el = el.parentElement) {
    expect(el.className || '').not.toMatch(/modal-wrapper-roll|animate-|transition-all/)
    expect(el.style.minWidth).toBe('')
    expect(el.style.maxWidth).toBe('')
    expect(el.style.transform).toBe('')
  }
}

describe('RefereeSelector', () => {
  beforeEach(() => { api.pending = []; api.asked = []; api.one = vi.fn() })

  it('first name, initial and licence only, in the same box as while loading', async () => {
    render(<RefereeSelector open onClose={() => {}} onSelect={() => {}} />)
    expectFixedBox()
    expect(screen.getByTestId('referee-picker-list').querySelector('[role="status"]')).not.toBeNull()
    await answer(0, list(rows))
    expect([...screen.getByTestId('referee-picker-list').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Anna M. (80111)', 'Luca C. (90294)', 'Ugo S.'])
    expect(api.asked[0]).toEqual({ region: undefined, q: undefined })
    expect(screen.queryByTestId('referee-picker-more')).toBeNull()
    expectFixedBox()
  })

  it('the one picked comes with the full name', async () => {
    api.one = vi.fn(async () => ({ data: { referee: { first_name: 'Luca', last_name: 'Canova', licence: '90294', country: 'CHE' } }, error: null }))
    const onSelect = vi.fn()
    const onClose = vi.fn()
    render(<RefereeSelector open onClose={onClose} onSelect={onSelect} />)
    await answer(0, list(rows))
    fireEvent.click(screen.getByRole('button', { name: 'Luca C. (90294)' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(api.one).toHaveBeenCalledWith('90294')
    expect(onSelect).toHaveBeenCalledWith({ firstName: 'Luca', lastName: 'Canova', country: 'CHE', licence: '90294' })
  })

  it('the region and the typed text are asked on the server', async () => {
    render(<RefereeSelector open onClose={() => {}} onSelect={() => {}} />)
    await answer(0, list(rows, true))
    expect(screen.getByTestId('referee-picker-more')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('referee-picker-region'), { target: { value: 'SVRZ' } })
    await answer(1, list([rows[1]]))
    expect(api.asked[1]).toEqual({ region: 'SVRZ', q: undefined })
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } })
    await waitFor(() => expect(api.pending).toHaveLength(3), { timeout: REFEREE_SEARCH_DEBOUNCE_MS + 1500 })
    await answer(2, list([]))
    expect(api.asked[2]).toEqual({ region: 'SVRZ', q: 'zzz' })
    expect(screen.getByText('refereeSelector.noRefereesFound')).toBeInTheDocument()
    expectFixedBox()
  })

  it('a failed list or pick says so; Escape closes; closed, nothing is asked', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const onClose = vi.fn()
    const { rerender } = render(<RefereeSelector open onClose={onClose} onSelect={() => {}} />)
    await answer(0, { data: null, error: { status: 0, network: true } })
    expect(screen.getByText('refereeSelector.failed')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    rerender(<RefereeSelector open={false} onClose={onClose} onSelect={() => {}} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.pending).toHaveLength(1)
    errors.mockRestore()
  })
})

describe('legacy roll-in animation (styles.css)', () => {
  // The menus that still use .modal-wrapper-roll-down/up must only fade: the
  // old keyframes ran scale(1.2) -> scale(1.5) and then snapped back to 1, and a
  // running scale skews useKeepInViewport's measurement.
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../styles.css'), 'utf8')
  for (const name of ['rollDown', 'rollUp']) {
    it(`@keyframes ${name} fades only`, () => {
      const m = css.match(new RegExp(`@keyframes ${name}\\s*\\{([\\s\\S]*?\\n)\\}`))
      expect(m).not.toBeNull()
      expect(m[1]).toMatch(/opacity/)
      expect(m[1]).not.toMatch(/transform:|scale:|translate:/)
    })
  }
})
