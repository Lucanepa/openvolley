import { describe, it, expect } from 'vitest'
import {
  VALID_MATCH_COLUMNS,
  JSONB_COLUMNS,
  filterMatchPayload,
  hasJsonbColumns,
  mergeJsonbColumns,
  matchInfoFromLocal,
  localFromMatchInfo,
} from '../matchRepository'

describe('matchRepository', () => {
  describe('VALID_MATCH_COLUMNS', () => {
    it('includes sport_type (the column backupManager used to drop)', () => {
      expect(VALID_MATCH_COLUMNS).toContain('sport_type')
    })
    it('includes the core match columns', () => {
      for (const c of ['external_id', 'status', 'home_team', 'away_team', 'set_results']) {
        expect(VALID_MATCH_COLUMNS).toContain(c)
      }
    })
  })

  describe('filterMatchPayload', () => {
    it('keeps valid columns and drops unknown ones', () => {
      const out = filterMatchPayload({ external_id: 'x', sport_type: 'indoor', bogus_col: 1, id: 'uuid' })
      expect(out).toEqual({ external_id: 'x', sport_type: 'indoor' })
      expect(out).not.toHaveProperty('bogus_col')
      expect(out).not.toHaveProperty('id')
    })
    it('handles null/non-object safely', () => {
      expect(filterMatchPayload(null)).toEqual({})
      expect(filterMatchPayload(undefined)).toEqual({})
    })
  })

  describe('JSONB_COLUMNS / hasJsonbColumns', () => {
    it('detects a jsonb column in an update', () => {
      expect(hasJsonbColumns({ status: 'live' })).toBe(false)
      expect(hasJsonbColumns({ connections: {} })).toBe(true)
      expect(JSONB_COLUMNS).toContain('connection_pins')
    })
  })

  describe('mergeJsonbColumns', () => {
    it('merges jsonb keys over existing without dropping siblings', () => {
      const existing = { connections: { referee_enabled: true, home_bench_enabled: true }, status: 'live' }
      const update = { connections: { home_bench_enabled: false }, status: 'setup' }
      const merged = mergeJsonbColumns(update, existing)
      expect(merged.connections).toEqual({ referee_enabled: true, home_bench_enabled: false })
      expect(merged.status).toBe('setup') // non-jsonb replaced, not merged
    })
    it('passes through when there is no existing row', () => {
      expect(mergeJsonbColumns({ connections: { a: 1 } }, null)).toEqual({ connections: { a: 1 } })
    })
  })
})

describe('queueMatchUpdate', () => {
  const fakeDb = () => {
    const rows = []
    return { rows, sync_queue: { add: async (row) => { rows.push(row); return rows.length } } }
  }

  it('queues a match update with the seed key as id, cloud columns only', async () => {
    const { queueMatchUpdate } = await import('../matchRepository')
    const database = fakeDb()
    const id = await queueMatchUpdate(database, 'match_1_a', { manual_changes: [{ field: 'x' }], manualChanges: [], bogus: 1 })
    expect(id).toBe(1)
    expect(database.rows[0]).toMatchObject({ resource: 'match', action: 'update', status: 'queued', payload: { id: 'match_1_a', manual_changes: [{ field: 'x' }] } })
    expect(database.rows[0].payload).not.toHaveProperty('bogus')
    expect(database.rows[0].payload).not.toHaveProperty('manualChanges')
  })

  it('queues nothing for a test match, without a seed key or without cloud columns', async () => {
    const { queueMatchUpdate } = await import('../matchRepository')
    const database = fakeDb()
    expect(await queueMatchUpdate(database, 'match_1_a', { manual_changes: [] }, { test: true })).toBeNull()
    expect(await queueMatchUpdate(database, null, { manual_changes: [] })).toBeNull()
    expect(await queueMatchUpdate(database, 'match_1_a', { nope: 1 })).toBeNull()
    expect(database.rows).toHaveLength(0)
  })
})

// owner 2026-10-24 (game 406970): match_info is replaced whole on the server,
// so every writer sends all of it, and a device taking a match over reads all of it
describe('match_info both ways', () => {
  const local = {
    hall: 'Halle G', city: 'Zürich', league: '2L', championshipType: 'regional',
    match_type_1: 'championship', match_type_2: 'women', match_type_3: 'U23', bestOf: 3
  }

  it('matchInfoFromLocal: every key, empty strings for what is not set', () => {
    expect(matchInfoFromLocal(local)).toEqual({
      hall: 'Halle G', city: 'Zürich', league: '2L', championship_type: 'regional', championship_type_other: '',
      match_type_1: 'championship', match_type_1_other: '', match_type_2: 'women',
      match_type_3: 'U23', match_type_3_other: '', best_of: 3, region: '',
      sponsors_home: false, sponsors_away: false, sponsors_marked: false
    })
    expect(Object.keys(matchInfoFromLocal())).toHaveLength(15)
  })

  it('localFromMatchInfo is its reverse, without empty keys', () => {
    expect(localFromMatchInfo(matchInfoFromLocal(local))).toEqual({
      hall: 'Halle G', city: 'Zürich', league: '2L', championshipType: 'regional',
      match_type_1: 'championship', match_type_2: 'women', match_type_3: 'U23',
      homeSponsors: false, awaySponsors: false, sponsorsMarked: false
    })
  })

  // Sponsors on clothing (owner 2026-11-15): every writer sends the three keys
  it('sponsors on clothing: both ways, a false kept, a row without the keys adds none', () => {
    const marked = { ...local, homeSponsors: true, awaySponsors: false, sponsorsMarked: true }
    const info = matchInfoFromLocal(marked)
    expect(info).toMatchObject({ sponsors_home: true, sponsors_away: false, sponsors_marked: true })
    expect(localFromMatchInfo(info)).toMatchObject({ homeSponsors: true, awaySponsors: false, sponsorsMarked: true })
    expect(localFromMatchInfo({ hall: 'H' })).toEqual({ hall: 'H' })
    // a server row read back (match_info only, no local fields) keeps its marks
    expect(matchInfoFromLocal({ match_info: info })).toMatchObject({ sponsors_home: true, sponsors_marked: true })
  })

  // db/069: the region's answer travels with the match (every device, the PDF, later edits)
  it('sponsors_asked: both ways, a false kept; a match without it sends none', () => {
    expect(matchInfoFromLocal({ ...local, sponsorsAsked: false })).toMatchObject({ sponsors_asked: false })
    expect(localFromMatchInfo({ sponsors_asked: true })).toMatchObject({ sponsorsAsked: true })
    expect(matchInfoFromLocal(local)).not.toHaveProperty('sponsors_asked')
    expect(matchInfoFromLocal({ match_info: { sponsors_asked: true } })).toMatchObject({ sponsors_asked: true })
  })

  // owner 09.12.2026: the schedule game's region (SVRI shows the sponsor boxes)
  it('the region both ways; none stays out', () => {
    expect(matchInfoFromLocal({ ...local, region: 'SVRI' }).region).toBe('SVRI')
    expect(localFromMatchInfo(matchInfoFromLocal({ ...local, region: 'SVRI' })).region).toBe('SVRI')
    expect('region' in localFromMatchInfo(matchInfoFromLocal(local))).toBe(false)
  })

  it('older rows: the legacy columns when match_info lacks them', () => {
    expect(localFromMatchInfo({}, { hall: 'H', city: 'C', league: 'L', championship_type: 'national' }))
      .toEqual({ hall: 'H', city: 'C', league: 'L', championshipType: 'national' })
    expect(localFromMatchInfo(undefined, undefined)).toEqual({})
  })
})
