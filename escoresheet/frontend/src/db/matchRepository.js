/**
 * matchRepository — single source of truth for how a match/set/event/live_state
 * is shaped and written to Supabase (via the backend proxy).
 *
 * This consolidates logic that was duplicated (and had drifted) across
 * useSyncQueue, useSequentialSync, and backupManager — e.g. the valid-columns
 * whitelist (backupManager's copy was missing `sport_type`) and the JSONB
 * merge-column list. Keeping it in one module also makes a future backend swap
 * a single-file change.
 */

import { sponsorsFromMatchInfo, sponsorsToMatchInfo } from '../domain/sponsors'
import { sheetInputsFromMatchInfo, sheetInputsToMatchInfo } from '../domain/sheetInputs'

// Valid columns on the Supabase `matches` table. Payloads are filtered to these
// so stale/legacy backup formats don't send columns that don't exist.
export const VALID_MATCH_COLUMNS = [
  'external_id', 'game_n', 'game_pin', 'status', 'connections', 'connection_pins',
  'scheduled_at', 'match_info', 'officials', 'home_team', 'players_home', 'bench_home',
  'away_team', 'players_away', 'bench_away', 'coin_toss', 'results', 'signatures',
  'approval', 'test', 'created_at', 'updated_at', 'manual_changes', 'current_set',
  'set_results', 'final_score', 'sanctions', 'winner', 'sport_type',
  // db/017: the scoresheet REMARKS box (text). Not public on the server.
  'remarks'
]

/**
 * A roster in the cloud's snake_case shape (players_home / players_away),
 * as the normal match sync writes it (CoinToss), so a restored match reads
 * back with names (importMatchFromSupabase reads first_name).
 * @param {Array} players local player rows
 */
export function toCloudPlayers(players) {
  return (players || []).map(p => ({
    number: p.number,
    first_name: p.firstName ?? p.first_name ?? '',
    last_name: p.lastName ?? p.last_name ?? '',
    dob: p.dob || null,
    libero: p.libero || '',
    is_captain: !!(p.isCaptain ?? p.is_captain),
    is_lfp: !!(p.isLfp ?? p.is_lfp)
  }))
}

/**
 * Bench officials in the cloud's snake_case shape (bench_home / bench_away),
 * as the coin toss sends them (CoinToss). importMatchFromSupabase reads both
 * shapes back into the app's. `plays` (a playing coach's link to his shirt
 * number, or false: not the same person; domain/playerOfficials) goes along
 * when set, under the same name in both shapes.
 * @param {Array} bench local bench officials ({ role, firstName, lastName, dob, plays? })
 */
export function toCloudBench(bench) {
  return (Array.isArray(bench) ? bench : []).map(b => ({
    role: b.role,
    first_name: b.firstName ?? b.first_name ?? '',
    last_name: b.lastName ?? b.last_name ?? '',
    dob: b.dob || null,
    ...benchPlays(b)
  }))
}

/** A bench official's `plays` as the roster carries it: { plays } when set, else nothing. */
export function benchPlays(b) {
  const v = b?.plays
  if (v === false) return { plays: false }
  if (v === undefined || v === null || v === '') return {}
  return { plays: v }
}

// db/017's CHECK on matches.remarks (characters, not bytes)
export const REMARKS_MAX = 8000

/**
 * The remarks text as the server takes it: a string ('' when there are none),
 * at most REMARKS_MAX characters (code points, like Postgres length()). The
 * local text is never shortened; only what is sent is. The box on the sheet
 * holds far less, so this only stops a runaway text from failing its job.
 * @param {unknown} remarks
 * @returns {string}
 */
export function remarksForServer(remarks) {
  const text = typeof remarks === 'string' ? remarks : ''
  if (text.length <= REMARKS_MAX) return text
  const chars = Array.from(text)
  return chars.length <= REMARKS_MAX ? text : chars.slice(0, REMARKS_MAX).join('')
}

/**
 * The server's `match_info` (JSONB) from a local match record, with every key.
 * The server replaces match_info whole on every write: a writer that sent only
 * hall/city/league/championship_type wiped the match type, gender and level, and
 * a device that took the match over then had none (owner 2026-10-24, game
 * 406970: only "Regional" was X'd on the sheet). Every writer sends this.
 * @param {Record<string, any>} [m] the local match (camelCase, as in Dexie)
 */
export function matchInfoFromLocal(m = {}) {
  return {
    hall: m.hall || '',
    city: m.city || '',
    league: m.league || '',
    championship_type: m.championshipType || m.championship_type || '',
    championship_type_other: m.championshipTypeOther || '',
    match_type_1: m.match_type_1 || '',
    match_type_1_other: m.match_type_1_other || '',
    match_type_2: m.match_type_2 || '',
    match_type_3: m.match_type_3 || '',
    match_type_3_other: m.match_type_3_other || '',
    best_of: Number(m.bestOf) === 3 ? 3 : 5,
    // The schedule game's region (svrz_games.region; domain/sponsors.js)
    region: m.region || '',
    // Sponsors on clothing (domain/sponsors.js): booleans, false when not set
    ...sponsorsToMatchInfo(m),
    // The match's LFP tracking and time zone (domain/sheetInputs): only when set
    ...sheetInputsToMatchInfo(m)
  }
}

/**
 * The local match fields from the server's `match_info` (the other way round
 * from matchInfoFromLocal), legacy top-level columns as the fallback. Empty
 * values stay out, so a device's own value is never replaced by nothing.
 * @param {Record<string, any>} [info] match_info
 * @param {Record<string, any>} [legacy] the server row (older rows had hall, city... as columns)
 */
export function localFromMatchInfo(matchInfo, legacyRow) {
  const info = matchInfo || {}
  const legacy = legacyRow || {}
  const pick = (...vs) => vs.find(v => v !== undefined && v !== null && v !== '')
  const out = {
    hall: pick(info.hall, legacy.hall),
    city: pick(info.city, legacy.city),
    league: pick(info.league, legacy.league),
    championshipType: pick(info.championship_type, legacy.championship_type),
    championshipTypeOther: pick(info.championship_type_other),
    match_type_1: pick(info.match_type_1),
    match_type_1_other: pick(info.match_type_1_other),
    match_type_2: pick(info.match_type_2),
    match_type_3: pick(info.match_type_3),
    match_type_3_other: pick(info.match_type_3_other),
    region: pick(info.region),
    // only the sponsor keys the row has (a false is a value, kept)
    ...sponsorsFromMatchInfo(info),
    // LFP tracking (a false is a value, kept) and the time zone
    ...sheetInputsFromMatchInfo(info)
  }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined))
}

// JSONB columns that must be MERGED with existing values on update (not replaced),
// so concurrent writers of different fields don't clobber each other.
export const JSONB_COLUMNS = [
  'connections', 'connection_pins', 'team_a', 'team_b',
  'officials', 'coin_toss', 'set_results', 'sanctions'
]

/**
 * Keep only columns that exist on the `matches` table.
 * @param {Record<string, unknown>} payload
 * @returns {Record<string, unknown>}
 */
export function filterMatchPayload(payload) {
  if (!payload || typeof payload !== 'object') return {}
  return Object.fromEntries(
    Object.entries(payload).filter(([key]) => VALID_MATCH_COLUMNS.includes(key))
  )
}

/**
 * True if the update touches any JSONB column that needs merge-on-write.
 * @param {Record<string, unknown>} updateData
 */
export function hasJsonbColumns(updateData) {
  return JSONB_COLUMNS.some((col) => updateData && updateData[col] !== undefined)
}

/**
 * Deep-merge JSONB columns of an update over the existing row's values so
 * partial writes don't drop sibling keys. Non-JSONB fields pass through.
 * @param {Record<string, unknown>} updateData - the incoming update
 * @param {Record<string, unknown>} existing - the current row (only JSONB cols read)
 */
export function mergeJsonbColumns(updateData, existing) {
  const merged = { ...updateData }
  if (!existing) return merged
  for (const col of JSONB_COLUMNS) {
    if (updateData[col] !== undefined && existing[col] && typeof existing[col] === 'object' && typeof updateData[col] === 'object') {
      merged[col] = { ...existing[col], ...updateData[col] }
    }
  }
  return merged
}

/**
 * Queue an update of the cloud match row (sync_queue, resource 'match',
 * action 'update'): sent when the device is online, in order with the
 * match's other jobs, retried when it fails. Never for test matches or
 * matches without a seed_key. Arrays are full snapshots (they replace the
 * stored value), so an older queued update is safely superseded by a newer
 * one (useSyncQueue payloadCovers / supersedeStaleUpdates).
 * @param {import('dexie').Dexie} database
 * @param {string} seedKey the match's seed_key (cloud external_id)
 * @param {Record<string, unknown>} fields cloud columns (VALID_MATCH_COLUMNS)
 * @param {{ test?: boolean }} [opts]
 * @returns {Promise<number|null>} the job id, or null when nothing was queued
 */
export async function queueMatchUpdate(database, seedKey, fields, { test = false } = {}) {
  if (!database?.sync_queue || !seedKey || test === true) return null
  const payload = filterMatchPayload(fields)
  if (Object.keys(payload).length === 0) return null
  return database.sync_queue.add({
    resource: 'match',
    action: 'update',
    payload: { id: seedKey, ...payload },
    ts: new Date().toISOString(),
    status: 'queued'
  })
}
