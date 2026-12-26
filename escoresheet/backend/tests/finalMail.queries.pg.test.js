// The final mail's minute sweep at rest: a close mailed long ago costs no
// audit_log lookup. The planner used to copy the sweep's EXISTS onto the scan of
// matches, one lookup per closed match a minute (lib/finalMail.js dueCloses).
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { createFinalMail } from '../lib/finalMail.js'
import { SKIP_PG, createTestDatabase, quietLogger } from './helpers/pgTestDb.js'

describe('final mail sweep: queries at rest', { skip: SKIP_PG }, () => {
  let tdb, pool
  before(async () => {
    tdb = await createTestDatabase('finalmailq')
    pool = new pg.Pool({ connectionString: tdb.url })
    await pool.query("UPDATE public.app_settings SET send_final_email = true, changed_at = now() - interval '90 days'")
    // closed at a chosen time: without the triggers that set closed_at themselves
    await pool.query(`SET LOCAL session_replication_role = replica;
      INSERT INTO public.matches (external_id, status, game_n, sport_type, scheduled_at, closed_at)
      SELECT 'mailed-' || g, 'finished', 800000 + g, 'indoor', now() - interval '30 days', now() - interval '30 days' FROM generate_series(1, 20) g`)
    await pool.query("INSERT INTO public.match_final_mails (match_id, closed_at, outcome, recipients) SELECT id, closed_at, 'sent', 2 FROM public.matches")
  })
  after(async () => { await pool?.end(); await tdb?.drop() })

  it('asks audit_log for no match', async () => {
    let plan = null
    const explaining = {
      query: async (sql, values) => {
        if (sql.includes('match.final_mail_manual')) plan = (await pool.query('EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, FORMAT JSON) ' + sql, values)).rows[0]['QUERY PLAN'][0].Plan
        return pool.query(sql, values)
      }
    }
    const mail = createFinalMail({ pool: explaining, mailer: { enabled: true }, scoresheets: {}, audit: async () => {}, logger: quietLogger() })
    assert.deepEqual(await mail.sweep(), {})
    const loops = (n) => (n['Relation Name'] === 'audit_log' ? n['Actual Loops'] : 0) + (n.Plans || []).reduce((sum, x) => sum + loops(x), 0)
    assert.ok(plan)
    assert.equal(loops(plan), 0)
  })
})
