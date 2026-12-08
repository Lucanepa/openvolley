import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

// owner 2026-12-08: "wherever clubs/teams are listed: region drop-down, and search function"

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key, i18n: { language: 'en' } }) }))

import { ListFilterBar, useListFilter } from '../ListFilterBar'

const CLUBS = [
  { id: 'a', name: 'KSC Wiedikon', region: 'SVRZ', teams: ['KSC Wiedikon D1'] },
  { id: 'b', name: 'Volley Solothurn', region: 'SVRBESO', teams: ['Volley Solothurn a'] },
  { id: 'c', name: 'VBC Lyss', region: 'SVRBESO', teams: [] }
]

function Probe({ items = CLUBS }) {
  const filter = useListFilter(items, { text: (c) => [c.name, ...c.teams] })
  return (
    <>
      <ListFilterBar filter={filter} testid="f" />
      <ul>{filter.shown.map((c) => <li key={c.id}>{c.name}</li>)}</ul>
    </>
  )
}
const names = () => screen.getAllByRole('listitem').map((li) => li.textContent)

beforeEach(() => localStorage.clear())

describe('ListFilterBar', () => {
  it('filters by region (the regions the list holds) and by name or team', () => {
    render(<Probe />)
    const region = screen.getByTestId('f-region')
    expect([...region.options].map((o) => o.value)).toEqual(['', 'SVRBESO', 'SVRZ'])
    expect(names()).toEqual(['KSC Wiedikon', 'Volley Solothurn', 'VBC Lyss'])
    fireEvent.change(region, { target: { value: 'SVRBESO' } })
    expect(names()).toEqual(['Volley Solothurn', 'VBC Lyss'])
    fireEvent.change(screen.getByTestId('f-search'), { target: { value: 'solothurn A' } })
    expect(names()).toEqual(['Volley Solothurn'])
  })

  it('keeps the region on the device for the next list; a region the list lacks shows all of it', () => {
    const { unmount } = render(<Probe />)
    fireEvent.change(screen.getByTestId('f-region'), { target: { value: 'SVRZ' } })
    unmount()
    render(<Probe />)
    expect(names()).toEqual(['KSC Wiedikon'])
  })

  it('no drop-down for a list of one region', () => {
    localStorage.setItem('ov.listRegion', 'SVRZ')
    render(<Probe items={CLUBS.slice(1)} />)
    expect(screen.queryByTestId('f-region')).toBeNull()
    expect(names()).toEqual(['Volley Solothurn', 'VBC Lyss'])
  })
})
