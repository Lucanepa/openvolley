// An easy match whose libero box named #7 by mistake (never used): in a later
// line-up dialog the scorer clears the L1 box and types 7 in the six.
import { describe, it, expect } from 'vitest'
import { lineupEntryErrors } from '../lineupEntry'
import { easyLiberoErrors, easyRosterChanges } from '../easyMatch'

const players = [
  { id: 1, number: 7, libero: 'libero1', easy: true },
  { id: 2, number: 9, libero: 'libero2', easy: true },
  ...[1, 2, 3, 4, 5, 6].map(n => ({ id: 10 + n, number: n, libero: '', easy: true }))
]
const events = [{ type: 'lineup', setIndex: 1, seq: 1, payload: { team: 'home', isInitial: true, lineup: { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 } } }]
const lineup = ['4', '3', '2', '5', '7', '1'] // IV III II V VI I
const liberos = ['', '9']

describe('easy match: an unused libero moved into the six', () => {
  it('the save keeps #7 as a player (no libero slot)', () => {
    expect(easyLiberoErrors({ liberos, lineup, players, events, team: 'home' })).toEqual({})
    const changes = easyRosterChanges({ teamId: 1, team: 'home', players, events, lineup: lineup.map(Number), liberos })
    expect(changes.remove).not.toContain(1)
    expect(changes.update).toContainEqual({ id: 1, changes: { libero: '' } })
  })

  it('the six accept #7 once read against the boxes (the dialog clears his libero mark)', () => {
    const asEdited = players.map(p => (p.number === 7 ? { ...p, libero: '' } : p))
    expect(lineupEntryErrors({ lineup, players: asEdited, events, team: 'home', setIndex: 2, requireAll: true, allowUnknown: true })).toEqual({})
  })
})
