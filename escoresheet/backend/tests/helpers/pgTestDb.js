/**
 * Throwaway Postgres databases for node:test.
 *
 * Set PG_TEST_URL (or TEST_DATABASE_URL) to a superuser connection string, e.g.
 *   docker run -d --rm --name ov-test-pg -e POSTGRES_PASSWORD=test -p 127.0.0.1:0:5432 postgres:17-alpine
 *   PG_TEST_URL=postgres://postgres:test@127.0.0.1:$(docker port ov-test-pg 5432 | cut -d: -f2)/postgres npm test
 *   docker stop ov-test-pg
 * Each test file gets its own database (created from tests/fixtures/synthetic_schema.sql)
 * and drops it at the end. Without the variable the Postgres suites are skipped.
 *
 * PG_TEST_TEMPLATE=<database> (same server): copy that database instead of
 * loading the synthetic schema, so the suites run against the real production
 * schema. Only the test-only objects (TEMPLATE_EXTRAS_SQL) are added, and
 * nothing may be connected to the template while the copies are made.
 *
 * REHEARSAL OR THROWAWAY CONTAINERS ONLY, NEVER THE PRODUCTION CLUSTER: the
 * suites create cluster-wide LOGIN roles with fixed passwords, add pgcrypto,
 * copy whatever users and password hashes the template holds into scratch
 * databases, and need the template idle (backend stopped). The template must
 * therefore be a scrubbed rehearsal restore, i.e. one loaded by
 *   scripts/migrate/restore.sh --scrub-except <email> ...
 * whose database comment ends in "(rehearsal, scrubbed)"; anything else is
 * refused. PG_TEST_TEMPLATE_UNSCRUBBED=1 lifts that check for a template you
 * built yourself from synthetic data in a throwaway container.
 */

import pg from 'pg'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

export const PG_TEST_URL = process.env.PG_TEST_URL || process.env.TEST_DATABASE_URL || ''
export const SKIP_PG = PG_TEST_URL ? false : 'PG_TEST_URL not set (see tests/helpers/pgTestDb.js)'

export const PG_TEST_TEMPLATE = process.env.PG_TEST_TEMPLATE || ''
if (PG_TEST_TEMPLATE && !/^[a-z_][a-z0-9_]{0,62}$/.test(PG_TEST_TEMPLATE)) throw new Error('PG_TEST_TEMPLATE: not a plain database name')

const here = dirname(fileURLToPath(import.meta.url))
// The backend's own migrations that the synthetic schema does not carry
// (they run on the production database through restore.sh): applied after it,
// and after a template copy (all of them are idempotent).
// 007 needs 006's ov_touch_updated_at(). db/current_definitions.sql comes
// after all of them, as scripts/migrate.mjs applies it after the numbered
// files: a file added to the list that redefines one of its functions
// without updating it shows up in the tests too.
export const MIGRATIONS_SQL = ['005_match_ownership.sql', '006_matches_updated_at.sql', '007_scorer_accounts.sql', '008_live_state_tto.sql', '009_beach_saved_teams.sql', '010_auth_tokens.sql', '011_account_approvals.sql', '012_app_memberships.sql', '013_beach_official_index.sql', '014_beach_tournaments.sql', '015_event_revisions.sql', '016_activity_log.sql', '017_match_remarks.sql', '018_clubs.sql', '019_match_scorer_device.sql', '020_club_managers.sql', '021_final_mail.sql', '022_passkeys.sql', '023_team_managers.sql', '024_club_licences.sql', '025_account_requests.sql', '026_club_licences_manual.sql', '027_account_deactivate.sql', '028_notifications.sql', '029_club_manager_links.sql', '030_manager_roles.sql', '031_manager_roles_definer.sql', '032_match_id_scoping.sql', '033_match_scoresheets.sql', '034_official_game_season.sql', '035_game_rosters_scope.sql', '036_team_manager_confirm.sql', '037_club_data_scope.sql', '038_audit_protection.sql', '039_record_integrity.sql', '040_final_mail.sql', '041_schedule_sync.sql', '042_retention.sql', '043_drop_supabase_definers.sql', '044_club_api_tokens.sql', '045_sheet_changes.sql', '046_global_matches.sql', '047_live_state_public_counts.sql', '048_no_birthdates.sql', '049_drop_birthdate_columns.sql', '050_error_tracker.sql', '051_referee_licences.sql', '052_redacted_people.sql', '053_global_quota.sql', '054_error_quota.sql', '055_beach_ownership.sql', '056_referee_directory_owner.sql', '057_sign_in_failures.sql', '058_club_membership_suggestions.sql', '059_club_team_former_names.sql', '060_deleted_match_devices.sql', '061_remove_approval_pins.sql', '062_schedule_region.sql', '063_club_sv_numbers.sql', '064_team_sv_ids.sql', '065_auto_sv_clubs.sql', '067_region_admins.sql', '068_support_logs.sql', '069_region_settings.sql', '070_drop_invite_codes.sql']
  .map((f) => readFileSync(join(here, '..', '..', 'db', f), 'utf8'))
  .join('\n') + '\n' + readFileSync(join(here, '..', '..', 'db', 'current_definitions.sql'), 'utf8')
// db/034 turns the club rule (db/018) on unless an admin switched it off. The
// test databases start as one whose admin switched it off: most suites score
// official games with accounts that have no club. The club suites switch it
// on through the admin endpoint; migration034.pg.test.js checks the default.
export const CLUB_RULE_OFF_SQL = 'UPDATE public.club_rule SET enabled = false, changed_at = now() WHERE id;'
const SYNTHETIC_SQL = readFileSync(join(here, '..', 'fixtures', 'synthetic_schema.sql'), 'utf8')
export const SCHEMA_SQL = SYNTHETIC_SQL + '\n' + MIGRATIONS_SQL + '\n' + CLUB_RULE_OFF_SQL
// The synthetic schema with 005 only (no 006 trigger, no 007): for the suites
// that test pgQuery's own behaviour without the later triggers.
export const SCHEMA_SQL_005_ONLY = SYNTHETIC_SQL + '\n' + readFileSync(join(here, '..', '..', 'db', '005_match_ownership.sql'), 'utf8')

// Test-only objects the synthetic schema has and a production copy does not:
// pgcrypto (crypt() in the auth tests) and a table that is NOT on the allowlist.
export const TEMPLATE_EXTRAS_SQL = `
  CREATE EXTENSION IF NOT EXISTS pgcrypto;
  CREATE TABLE IF NOT EXISTS public.internal_notes (id serial PRIMARY KEY, note text);
  INSERT INTO public.internal_notes (note) VALUES ('do not leak');
` + MIGRATIONS_SQL + '\n' + CLUB_RULE_OFF_SQL

export const REHEARSAL_MARK = '(rehearsal, scrubbed)'

/** CREATE DATABASE for a test database: a copy of PG_TEST_TEMPLATE when set. */
export function createDatabaseSql (name, { useTemplate = true } = {}) {
  return useTemplate && PG_TEST_TEMPLATE
    ? `CREATE DATABASE "${name}" TEMPLATE "${PG_TEST_TEMPLATE}"`
    : `CREATE DATABASE "${name}"`
}

/** Throws unless PG_TEST_TEMPLATE is a scrubbed rehearsal restore (see the header). */
export async function assertRehearsalTemplate (admin) {
  if (!PG_TEST_TEMPLATE || process.env.PG_TEST_TEMPLATE_UNSCRUBBED === '1') return
  const { rows } = await admin.query(
    "SELECT coalesce(shobj_description(oid, 'pg_database'), '') AS mark FROM pg_database WHERE datname = $1",
    [PG_TEST_TEMPLATE])
  if (!rows.length) throw new Error(`PG_TEST_TEMPLATE: no database ${PG_TEST_TEMPLATE}`)
  if (!rows[0].mark.endsWith(REHEARSAL_MARK)) {
    throw new Error(`PG_TEST_TEMPLATE: ${PG_TEST_TEMPLATE} is not a scrubbed rehearsal restore ` +
      `(its comment is ${JSON.stringify(rows[0].mark)}). Use restore.sh --scrub-except in a throwaway ` +
      'container; never point the tests at the production cluster. See tests/helpers/pgTestDb.js.')
  }
}

/** Creates a test database on `admin`'s server: a copy of PG_TEST_TEMPLATE when set (checked first). */
export async function createDatabase (admin, name, { useTemplate = true } = {}) {
  if (useTemplate && PG_TEST_TEMPLATE) await assertRehearsalTemplate(admin)
  await admin.query(createDatabaseSql(name, { useTemplate }))
}

/** The schema SQL to load into a fresh test database (synthetic, or only the extras). */
export function testSchemaSql ({ useTemplate = true } = {}) {
  return useTemplate && PG_TEST_TEMPLATE ? TEMPLATE_EXTRAS_SQL : SCHEMA_SQL
}

export async function createTestDatabase (label, { schemaSql = SCHEMA_SQL } = {}) {
  const admin = new pg.Client({ connectionString: PG_TEST_URL })
  await admin.connect()
  const name = `ov_test_${label}_${process.pid}_${Date.now().toString(36)}`.toLowerCase().replace(/[^a-z0-9_]/g, '_')
  // A copy of the template replaces the default synthetic schema only.
  const fromTemplate = !!PG_TEST_TEMPLATE && schemaSql === SCHEMA_SQL
  try {
    await createDatabase(admin, name, { useTemplate: fromTemplate })
  } catch (err) {
    await admin.end().catch(() => {}) // an open client would keep the test process alive
    throw err
  }
  if (fromTemplate) schemaSql = TEMPLATE_EXTRAS_SQL
  const url = new URL(PG_TEST_URL)
  url.pathname = '/' + name
  if (schemaSql) {
    const c = new pg.Client({ connectionString: url.toString() })
    await c.connect()
    try { await c.query(schemaSql) } finally { await c.end() }
  }
  let appRole = null
  return {
    name,
    url: url.toString(),
    /**
     * A login role with only what the app needs (like the production `ov_app`):
     * USAGE on public, DML on its tables, USAGE on sequences. No DDL, no superuser,
     * nothing on `auth` or on `internal_notes`. Returns its connection string.
     */
    async createAppRole () {
      appRole = `${name}_app`
      await admin.query(`CREATE ROLE "${appRole}" LOGIN PASSWORD 'app' NOSUPERUSER NOCREATEDB NOCREATEROLE`)
      const c = new pg.Client({ connectionString: url.toString() })
      await c.connect()
      try {
        await c.query(`GRANT USAGE ON SCHEMA public TO "${appRole}";
          GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${appRole}";
          REVOKE ALL ON public.internal_notes FROM "${appRole}";
          GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${appRole}";`)
      } finally { await c.end() }
      const u = new URL(url.toString())
      u.username = appRole
      u.password = 'app'
      return u.toString()
    },
    async drop () {
      try {
        // pool.end() resolves before every client socket has closed. DROP ...
        // WITH (FORCE) then terminated a closing one ("terminating connection due
        // to administrator command"), which surfaced as an uncaught error of the
        // test file's before hook (officialGame, savedTeams in CI). Wait (max 2 s)
        // until the test's own connections are gone; FORCE stays for stragglers.
        for (let i = 0; i < 40; i++) {
          const { rows: [r] } = await admin.query(
            'SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [name])
          if (!r.n) break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
        if (appRole) await admin.query(`DROP ROLE IF EXISTS "${appRole}"`)
      } finally { await admin.end() }
    }
  }
}

/**
 * Applies db/roles.sql itself (with psql, like apply-roles.sh) to the
 * database at `dbUrl`, with `appRole` / `ownerRole` in place of ov_app /
 * ov_owner (and `readonlyRole`, default <appRole>_ro, for ov_readonly, and
 * `writerRole`, default <appRole>_w, for ov_sql_writer): roles are
 * cluster-wide and the test server is shared, so every test database gets
 * its own set. Returns the app role's connection string:
 * the backend then runs with exactly the production grants. The caller drops
 * both roles after the database (dropRoles).
 */
export function applyRolesSql (dbUrl, { appRole, ownerRole, readonlyRole = readonlyRoleOf(appRole), writerRole = writerRoleOf(appRole) }) {
  const sql = readFileSync(join(here, '..', '..', 'db', 'roles.sql'), 'utf8')
    .replace(/\bov_app\b/g, appRole)
    .replace(/\bov_owner\b/g, ownerRole)
    // ov_readonly (db-browse.sh) and ov_sql_writer too: parallel files would ALTER one shared role
    .replace(/\bov_readonly\b/g, readonlyRole)
    .replace(/\bov_sql_writer\b/g, writerRole)
  const password = 'app-' + Math.random().toString(36).slice(2).padEnd(16, '0')
  const psql = (input) => execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-v', `ov_app_pw=${password}`, '-d', dbUrl],
    { input, stdio: ['pipe', 'ignore', 'pipe'] })
  // ov_owner is the cluster superuser in production (roles.sql header): the
  // foreign-key checks run as the owner of the referenced table
  psql(`CREATE ROLE "${ownerRole}" NOLOGIN SUPERUSER;\n`)
  // roles.sql revokes CONNECT on the shared databases postgres and template1
  // (one pg_database row for every test file): files that apply it at the same
  // moment can meet on that row ("tuple concurrently updated"). roles.sql is
  // one transaction, so the failed run left nothing; run it again.
  for (let attempt = 1; ; attempt++) {
    try {
      psql(sql)
      break
    } catch (err) {
      if (attempt >= 5 || !/tuple concurrently updated/.test(String(err?.stderr || ''))) throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 + Math.floor(Math.random() * 200))
    }
  }
  const u = new URL(dbUrl)
  u.username = appRole
  u.password = password
  return u.toString()
}

/** The ov_readonly stand-in of applyRolesSql for an app role. */
export const readonlyRoleOf = (appRole) => `${appRole}_ro`.slice(0, 63)
/** The ov_sql_writer stand-in of applyRolesSql for an app role (OV_SQL_WRITER_ROLE of the test server). */
export const writerRoleOf = (appRole) => `${appRole}_w`.slice(0, 63)

/** Drops the roles of applyRolesSql once their database is gone. */
export async function dropRoles (admin, roles) {
  for (const r of roles) await admin.query(`DROP ROLE IF EXISTS "${r}"`)
}

/** Logger that keeps test output quiet but remembers what was logged. */
export function quietLogger () {
  const lines = []
  const push = (lvl) => (...a) => lines.push(`${lvl} ${a.join(' ')}`)
  return { lines, log: push('log'), warn: push('warn'), error: push('error') }
}

/**
 * Gives an account its access directly, as the approval of its sign-up requests
 * or an admin's grant would (invite codes were removed 19.12.2026, db/070):
 * roles (profiles.roles), club links (account_clubs), team manager rows
 * (team_managers) and club manager rows (club_managers). `db`: a client, a
 * pool, or a connection string.
 */
export async function giveAccess (db, userId, { roles = [], clubs = [], teamManagerOf = [], clubManagerOf = [] } = {}) {
  if (typeof db === 'string') {
    const c = new pg.Client({ connectionString: db })
    await c.connect()
    try { return await giveAccess(c, userId, { roles, clubs, teamManagerOf, clubManagerOf }) } finally { await c.end() }
  }
  if (roles.length) await grantRoles(db, userId, roles)
  for (const club of clubs) {
    await db.query('INSERT INTO public.account_clubs (user_id, club_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userId, club])
  }
  for (const team of teamManagerOf) {
    await db.query('INSERT INTO public.team_managers (team_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [team, userId])
  }
  for (const club of clubManagerOf) {
    await db.query('INSERT INTO public.club_managers (club_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [club, userId])
  }
}

/**
 * Give an account roles directly in SQL (new accounts have none since db/007:
 * they are pending and may only write test matches). Tests only.
 * @param {{query: Function}} db  pg Client/Pool or a connection string
 */
export async function grantRoles (db, userId, roles = ['scorer']) {
  if (typeof db === 'string') {
    const c = new pg.Client({ connectionString: db })
    await c.connect()
    try { return await grantRoles(c, userId, roles) } finally { await c.end() }
  }
  const r = await db.query('UPDATE public.profiles SET roles = $2::text[] WHERE user_id = $1', [userId, roles])
  if (r.rowCount === 0) await db.query('INSERT INTO public.profiles (user_id, roles) VALUES ($1, $2::text[])', [userId, roles])
}
