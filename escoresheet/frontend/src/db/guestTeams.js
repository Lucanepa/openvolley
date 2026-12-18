/**
 * Saved teams of a guest (no account): kept in this device's IndexedDB only
 * (the guest_teams table, db/db.js version 25), never sent to the server. A
 * signed-in scorer keeps the cloud's saved teams (db/savedTeams.js).
 */
import { db } from './db'
import { licenceOf } from '../domain/idMode'
import { STAFF_ROLES } from '../domain/savedTeams'

const newId = () => globalThis.crypto?.randomUUID?.() || `gt-${Date.now()}-${Math.random().toString(36).slice(2)}`

// The ID box holds a licence or a date of birth: only a licence is kept
// (licenceOf drops a date), never a date of birth on the device's saved teams
const licenceFields = (v) => { const l = licenceOf(v); return l ? { license_number: l } : {} }

/** The roster rows of Match setup as the players of a saved team (domain/savedTeams savedTeamToRoster reads these). */
export function guestTeamPlayers(roster = []) {
  return roster
    .filter(p => p && (String(p.number ?? '').trim() !== '' || String(p.firstName ?? '').trim() || String(p.lastName ?? '').trim()))
    .map((p, i) => ({
      order: i,
      number: p.number ?? null,
      first_name: String(p.firstName || '').trim(),
      last_name: String(p.lastName || '').trim(),
      is_libero: !!p.libero,
      is_captain: !!p.isCaptain,
      active: true,
      ...licenceFields(p.dob)
    }))
}

/** The bench officials (coach, assistants, physio, medic) with a name, as a saved team's staff. */
export function guestTeamStaff(bench = []) {
  return bench
    .filter(b => b && STAFF_ROLES.includes(b.role) && (String(b.firstName ?? '').trim() || String(b.lastName ?? '').trim()))
    .map((b, i) => ({
      order: i,
      role: b.role,
      first_name: String(b.firstName || '').trim(),
      last_name: String(b.lastName || '').trim(),
      ...licenceFields(b.dob)
    }))
}

export async function listGuestTeams() {
  return db.guest_teams.orderBy('nameKey').toArray()
}

/** @returns the saved row, or null when the name or the players are missing. */
export async function saveGuestTeam({ name, roster, bench = [] }) {
  const clean = String(name || '').trim().slice(0, 120)
  const players = guestTeamPlayers(roster)
  if (!clean || !players.length) return null
  const row = { id: newId(), name: clean, nameKey: clean.toLowerCase(), players, staff: guestTeamStaff(bench), savedAt: new Date().toISOString() }
  await db.guest_teams.put(row)
  return row
}

export async function deleteGuestTeam(id) {
  await db.guest_teams.delete(id)
}
