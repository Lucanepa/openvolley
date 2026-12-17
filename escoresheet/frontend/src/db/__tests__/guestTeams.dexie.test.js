// A guest's saved teams: this device only (db/guestTeams, the guest_teams
// table), against Dexie on fake-indexeddb. Made-up people only.
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { db } from '../db'
import { deleteGuestTeam, guestTeamPlayers, listGuestTeams, saveGuestTeam } from '../guestTeams'
import { savedTeamToRoster } from '../../domain/savedTeams'

beforeEach(async () => { await db.guest_teams.clear() })

const roster = [
  { number: 1, firstName: 'Anna', lastName: 'Beispiel', libero: '', isCaptain: true },
  { number: 7, firstName: 'Bea', lastName: 'Muster', libero: 'libero1', isCaptain: false },
  { number: '', firstName: '', lastName: '', libero: '', isCaptain: false }
]

describe('guest saved teams on this device', () => {
  it('keeps the players in the shape savedTeamToRoster reads (a loaded team fills the roster)', async () => {
    await saveGuestTeam({ name: ' VBC Testteam ', roster })
    const [team] = await listGuestTeams()
    expect(team.name).toBe('VBC Testteam')
    expect(team.nameKey).toBe('vbc testteam')
    const back = savedTeamToRoster(team).roster
    expect(back.map(p => p.number)).toEqual([1, 7])
    expect(back[0]).toMatchObject({ firstName: 'Anna', lastName: 'Beispiel', isCaptain: true })
    expect(back[1]).toMatchObject({ libero: 'libero1' })
  })

  it('refuses a team without a name or without players (nothing is written)', async () => {
    expect(await saveGuestTeam({ name: '  ', roster })).toBeNull()
    expect(await saveGuestTeam({ name: 'Leer', roster: [roster[2]] })).toBeNull()
    expect(await listGuestTeams()).toEqual([])
  })

  it('lists by name and deletes one team', async () => {
    const a = await saveGuestTeam({ name: 'Zebra', roster })
    await saveGuestTeam({ name: 'Adler', roster })
    expect((await listGuestTeams()).map(t => t.name)).toEqual(['Adler', 'Zebra'])
    await deleteGuestTeam(a.id)
    expect((await listGuestTeams()).map(t => t.name)).toEqual(['Adler'])
  })
})

describe('guestTeamPlayers', () => {
  it('drops the empty rows and numbers the order', () => {
    const players = guestTeamPlayers(roster)
    expect(players).toHaveLength(2)
    expect(players.map(p => p.order)).toEqual([0, 1])
    expect(players[1]).toMatchObject({ is_libero: true, is_captain: false, active: true })
  })
})
