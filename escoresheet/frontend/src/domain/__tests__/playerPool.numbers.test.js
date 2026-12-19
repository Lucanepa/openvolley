import { describe, it, expect } from 'vitest'
import { importedToSetup, importedRosterOf } from '../importedRoster'
import { buildPlayerPool } from '../playerPool'

// Made-up people. A 15-player Einsatzliste (no shirt numbers, as VM prints it).
const list = Array.from({ length: 15 }, (_, i) => ({ number: null, licence: String(100001 + i), firstName: `P${i}`, lastName: `L${i}`, dob: '01/01/2000' }))

describe('player pool numbers', () => {
  it('a number from an earlier match is not given when another player has it', () => {
    // the saved team gives L0 #5; L1 wore #5 in an earlier match on this device
    const savedTeam = { players: [{ first_name: 'P0', last_name: 'L0', number: 5, licence: '100001' }] }
    const setup = importedToSetup(importedRosterOf({ players: list, coach: null, ac1: null, ac2: null }, 'pdf'), { idMode: 'licence', savedTeam })
    const pool = buildPlayerPool({ imported: setup.players, saved: [], earlier: [[{ number: 5, firstName: 'P1', lastName: 'L1', dob: '100002' }]] })
    expect(pool.filter(e => e.number === 5).map(e => e.lastName)).toEqual(['L0'])
    expect(pool.find(e => e.lastName === 'L1').number).toBeNull()
  })
})
