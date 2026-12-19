import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach } from 'vitest'

// Sign-out with "Remove this device's matches" (owner 19.12.2026): the unsent
// changes are named per game before anything goes; the removal leaves no match.
const removeAll = vi.fn(async () => true)
vi.mock('../nativeBackup', () => ({ removeAllNativeBackups: (...a) => removeAll(...a) }))

import { db } from '../../db/db'
import { unsentOnDevice, removeDeviceMatches } from '../deviceWipe'

const job = (seed, status = 'queued') => ({ resource: 'event', action: 'create', status, payload: { match_id: seed, external_id: `${seed}:1` }, ts: 'x' })

beforeEach(async () => {
  await db.open()
  for (const t of db.tables) await t.clear()
  removeAll.mockClear()
})

describe('unsentOnDevice', () => {
  it('names each game with writes the server does not have, and a match gone from the device', async () => {
    await db.matches.bulkAdd([{ id: 1, gameN: 12, seed_key: 'k12' }, { id: 2, gameN: 15, seed_key: 'k15' }, { id: 3, gameN: 20, seed_key: 'k20' }])
    await db.sync_queue.bulkAdd([job('k12'), job('k12', 'error'), job('k12', 'sent'), job('k15', 'sent'), job('kGone')])
    expect(await unsentOnDevice()).toEqual([{ game: '12', changes: 2 }, { game: null, changes: 1 }])
  })

  it('a match scored without an account is on no server: named, with what waits for it; a test match counts nothing', async () => {
    await db.matches.bulkAdd([
      { id: 1, gameN: 7, seed_key: 'g7', global: true, globalKey: 'GKEY' },
      { id: 2, gameN: 8, seed_key: 't8', test: true },
      { id: 3, gameN: 9, seed_key: 'q9', guest: true }
    ])
    await db.global_pending.add({ id: 'GKEY|final', path: '/api/global/save', body: {}, notBefore: 0 })
    await db.sync_queue.add(job('t8'))
    expect(await unsentOnDevice()).toEqual([{ game: '7', changes: 1, local: true }, { game: '9', changes: 0, local: true }])
  })

  it('nothing unsent: no rows', async () => {
    await db.matches.add({ id: 1, gameN: 12, seed_key: 'k12' })
    expect(await unsentOnDevice()).toEqual([])
  })
})

describe('removeDeviceMatches', () => {
  it('leaves no match, set, event, roster, queued job or code, and asks the app folder to drop its backups', async () => {
    await db.matches.add({ id: 1, gameN: 12, seed_key: 'k12', gamePin: '123456' })
    await db.sets.add({ id: 1, matchId: 1 })
    await db.events.add({ id: 1, matchId: 1 })
    await db.teams.add({ id: 1, name: 'A' })
    await db.players.add({ id: 1, teamId: 1 })
    await db.sync_queue.add(job('k12'))
    await db.scoreboard_codes.add({ matchId: 1, relayKey: 'r', code: 'x' })
    await db.global_pending.add({ id: 'G|final', path: '/p', body: {}, notBefore: 0 })
    sessionStorage.setItem('ov-match-token:k12', 'tok')
    await removeDeviceMatches()
    for (const name of ['matches', 'sets', 'events', 'teams', 'players', 'sync_queue', 'scoreboard_codes', 'global_pending']) {
      expect(await db[name].count(), name).toBe(0)
    }
    expect(sessionStorage.getItem('ov-match-token:k12')).toBeNull()
    expect(removeAll).toHaveBeenCalledTimes(1)
  })
})
