// db/036: a team manager whose team was taken off the club's list since
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { SKIP_PG, createTestDatabase } from './helpers/pgTestDb.js'

const here = dirname(fileURLToPath(import.meta.url))
const sqlOf = (f) => readFileSync(join(here, '..', 'db', f), 'utf8')
const files = readFileSync(join(here, 'helpers', 'pgTestDb.js'), 'utf8').match(/MIGRATIONS_SQL = \[([^\]]*)\]/)[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1))
  // db/058 redefines the trigger after 036 (PERM-12): the schema of before has db/030's
  .filter((f) => f !== '036_team_manager_confirm.sql' && f !== '058_club_membership_suggestions.sql')
  // db/070 drops the invite tables that 036's query still reads: the schema of before has them
  .filter((f) => f !== '070_drop_invite_codes.sql')
  // db/071 (the Manager handover) links rows to the session store, which this schema does not have
  .filter((f) => f !== '071_manager_handover.sql')
  // db/072 (admin passkey) adds to the session store and the token purposes, which this schema does not have
  .filter((f) => f !== '072_admin_passkey.sql')
const BEFORE = [readFileSync(join(here, 'fixtures', 'synthetic_schema.sql'), 'utf8'), ...files.map(sqlOf)].join('\n')
// current_definitions.sql is as of db/058 since the audit fixes: its
// ov_manager_rows_changed() marks a new club manager's membership in
// account_clubs.granted_via (PERM-12), so the column comes first
const COLUMN_058 = 'ALTER TABLE public.account_clubs ADD COLUMN IF NOT EXISTS granted_via text;'
const MIGRATION = sqlOf('036_team_manager_confirm.sql') + '\n' + COLUMN_058 + '\n' + sqlOf('current_definitions.sql')

describe('db/036: a team deleted since', { skip: SKIP_PG }, () => {
  let t, raw
  before(async () => { t = await createTestDatabase('rv036', { schemaSql: BEFORE }); raw = new pg.Client({ connectionString: t.url }); await raw.connect() })
  after(async () => { await raw?.end().catch(() => {}); await t?.drop?.() })
  it('a team manager of a team deleted since loses the club membership db/030 gave', async () => {
    const club = (await raw.query("INSERT INTO public.clubs (name) VALUES ('VBC Muster') RETURNING id")).rows[0].id
    const team = (await raw.query("INSERT INTO public.club_teams (club_id, team_name) VALUES ($1, 'VBC Muster H1') RETURNING id", [club])).rows[0].id
    const uid = randomUUID()
    await raw.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [uid, 'coach@example.ch'])
    await raw.query("INSERT INTO public.profiles (user_id, roles) VALUES ($1, '{}')", [uid])
    await raw.query('BEGIN') // one transaction, as lib/teams.js added the manager
    await raw.query('INSERT INTO public.team_managers (team_id, user_id) VALUES ($1, $2)', [team, uid])
    // the history of the team manager's redemption (an invite.redeem row, kept in the audit log); db/036 reads it
    await raw.query("INSERT INTO public.audit_log (action, target_user_id, details) VALUES ('invite.redeem', $1, jsonb_build_object('invite_id', $2::text, 'role', 'team_manager', 'team_id', $3::text, 'club_id', $4::text))", [uid, randomUUID(), team, club])
    await raw.query('COMMIT')
    assert.equal((await raw.query('SELECT 1 FROM public.account_clubs WHERE user_id = $1', [uid])).rowCount, 1, 'db/030 made it a member')
    await raw.query('DELETE FROM public.club_teams WHERE id = $1', [team]) // lib/clubs.js: a team taken off the club's list
    await raw.query(MIGRATION)
    const left = (await raw.query('SELECT club_id FROM public.account_clubs WHERE user_id = $1', [uid])).rowCount
    assert.equal(left, 0, 'no club membership after 036')
  })
})
