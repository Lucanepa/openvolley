// The bench tablet's prepared substitution and the player a libero replaced,
// with the line-up as the scorer writes it (plain numbers + liberoSubstitution)
import { describe, it, expect } from 'vitest'
import { benchSubstitutionChoices } from '../benchRequests'

const players = [...Array.from({ length: 12 }, (_, i) => ({ number: i + 1, isCaptain: i === 0 })), { number: 13, libero: 'libero1' }]
const at = (seq, type, payload) => ({ matchId: 1, setIndex: 1, seq, type, payload: { team: 'home', ...payload } })
const base = { I: '1', II: '2', III: '3', IV: '4', V: '5', VI: '6' }
const events = [
  at(1, 'lineup', { lineup: base, isInitial: true }),
  at(2, 'rally_start', {}), at(3, 'point', { team: 'home' }),
  at(4, 'libero_entry', { position: 'V', playerOut: 5, liberoIn: 13, liberoType: 'libero1' }),
  at(4.1, 'lineup', { lineup: { ...base, V: '13' }, liberoSubstitution: { position: 'V', liberoNumber: 13, playerNumber: 5, liberoType: 'libero1' } }),
  at(5, 'rally_start', {}), at(6, 'point', { team: 'home' })
]

describe('bench substitution choices with the libero on court', () => {
  it('the player the libero replaced may not come in', () => {
    const choices = benchSubstitutionChoices({ events, setIndex: 1, team: 'home', players })
    expect(choices.candidatesFor(1).find(c => c.number === 5)?.reason).toBe('replaced_by_libero')
    expect(choices.pairIssue({ out: 1, in: 5 })).not.toBeNull()
  })
})
