/**
 * Saved teams of a guest (no account): kept in this device's IndexedDB only
 * (the guest_teams table, db/db.js version 25), never sent to the server. A
 * signed-in scorer keeps the cloud's saved teams (db/savedTeams.js).
 */
import { db } from './db'

const newId = () => globalThis.crypto?.randomUUID?.() || `gt-${Date.now()}-${Math.random().toString(36).slice(2)}`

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
      active: true
    }))
}

export async function listGuestTeams() {
  return db.guest_teams.orderBy('nameKey').toArray()
}

/** @returns the saved row, or null when the name or the players are missing. */
export async function saveGuestTeam({ name, roster }) {
  const clean = String(name || '').trim().slice(0, 120)
  const players = guestTeamPlayers(roster)
  if (!clean || !players.length) return null
  const row = { id: newId(), name: clean, nameKey: clean.toLowerCase(), players, savedAt: new Date().toISOString() }
  await db.guest_teams.put(row)
  return row
}

export async function deleteGuestTeam(id) {
  await db.guest_teams.delete(id)
}
