import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'

// My teams' pickers (owner 2026-11-11: "Club, Gender, Team"), and teams that
// do not play this season left out ("Musterdorf DU23-2 is not playing this season").

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k) => k, i18n: { language: 'en' } }) }))

import { TeamPicker } from '../manage/MyTeamsPanel'

const T = (id, name, club, gender, active = true) => ({ id, name, club_id: club, club_name: club === 'k' ? 'VBC Musterdorf' : 'VBC Flussau', gender, active, via: 'admin' })
const TEAMS = [
  T('d1', 'VBC Musterdorf D1', 'k', 'f'),
  T('d2', 'VBC Musterdorf D2', 'k', 'f'),
  T('du', 'VBC Musterdorf DU23-2', 'k', 'f', false),
  T('h1', 'VBC Musterdorf H1', 'k', 'm'),
  T('lg', 'VBC Musterdorf Legends', 'k', null),
  T('lh', 'VBC Flussau HU23', 'l', 'm')
]
const options = (testId) => within(screen.getByTestId(testId)).getAllByRole('option').map((o) => o.textContent)

describe('TeamPicker', () => {
  it('club, gender, then the teams of that club and gender that play this season', () => {
    render(<TeamPicker teams={TEAMS} team={TEAMS[0]} onPick={() => {}} />)
    expect(options('my-teams-club')).toEqual(['VBC Musterdorf', 'VBC Flussau'])
    expect(options('my-teams-gender')).toEqual(['manage.myTeams.gender.f', 'manage.myTeams.gender.m', 'manage.myTeams.gender.other'])
    expect(options('my-teams-pick')).toEqual(['VBC Musterdorf D1', 'VBC Musterdorf D2'])
  })
  it('another gender or club opens its first team (same gender when the club has one)', () => {
    const onPick = vi.fn()
    render(<TeamPicker teams={TEAMS} team={TEAMS[0]} onPick={onPick} />)
    fireEvent.change(screen.getByTestId('my-teams-gender'), { target: { value: 'm' } })
    expect(onPick).toHaveBeenLastCalledWith('h1')
    fireEvent.change(screen.getByTestId('my-teams-club'), { target: { value: 'l' } })
    expect(onPick).toHaveBeenLastCalledWith('lh')
  })
  it('one club, one gender: only the team dropdown; a team not playing stays listed while it is open', () => {
    const one = [T('a', 'VBC Musterdorf H1', 'k', 'm'), T('b', 'VBC Musterdorf H3', 'k', 'm'), T('c', 'VBC Musterdorf H9', 'k', 'm', false)]
    render(<TeamPicker teams={one} team={one[2]} onPick={() => {}} />)
    expect(screen.queryByTestId('my-teams-club')).toBeNull()
    expect(screen.queryByTestId('my-teams-gender')).toBeNull()
    expect(options('my-teams-pick')).toEqual(['VBC Musterdorf H1', 'VBC Musterdorf H3', 'VBC Musterdorf H9'])
  })
  // owner 2026-12-08: "and here also region selector"
  it('a region first when the teams span several: its clubs only; another region opens its first team (same gender)', () => {
    const R = (id, name, club, clubName, region, gender) => ({ id, name, club_id: club, club_name: clubName, region, gender, active: true, via: 'admin' })
    const teams = [
      R('ks', 'KSC Wiedikon D1', 'k', 'KSC Wiedikon', 'SVRZ', 'f'),
      R('vb', 'Volley Solothurn', 'v', 'Volley Solothurn', 'SVRBESO', 'm'),
      R('vf', 'Volley Solothurn a', 'v', 'Volley Solothurn', 'SVRBESO', 'f'),
      R('ly', 'VBC Lyss H1', 'l', 'VBC Lyss', 'SVRBESO', 'm')
    ]
    const onPick = vi.fn()
    render(<TeamPicker teams={teams} team={teams[1]} onPick={onPick} />)
    expect(options('my-teams-region')).toEqual(['Bern/Solothurn (SVRBESO)', 'Zürich (SVRZ)'])
    expect(options('my-teams-club')).toEqual(['Volley Solothurn', 'VBC Lyss'])
    fireEvent.change(screen.getByTestId('my-teams-region'), { target: { value: 'SVRZ' } })
    expect(onPick).toHaveBeenLastCalledWith('ks')
  })
  it('teams of one region: no region drop-down', () => {
    render(<TeamPicker teams={TEAMS} team={TEAMS[0]} onPick={() => {}} />)
    expect(screen.queryByTestId('my-teams-region')).toBeNull()
  })
})
