/**
 * supportLogs — the technical log (db/068_support_logs.sql, docs/diagnostics-mode.md).
 *
 * Owner, 2026-12-08: "a technical log that logs every button, click, press etc
 * for debugging reasons"; always on for signed-in devices, "Send to support"
 * on every device, both kept 90 days, only for finding and fixing bugs.
 *
 *   POST /api/click-log { device_id, app, tool, app_version, platform, lines: [<= 500] }
 *        signed in only (server.js: per account and per address rate limited):
 *        the always-on light log's lines (frontend src/diagnostics/upload.js);
 *        answers { taken, dropped }
 *   POST /api/support/logs { text, note, device_id, app, tool, app_version, platform }
 *        anyone, Bearer optional ("Send to support"): the device's diagnostics
 *        log as JSONL, the newest SUPPORT_MAX_LINES / SUPPORT_MAX_TEXT_BYTES of
 *        it kept as sent (gzipped), never parsed; answers { reference }
 *   GET    /api/admin/support-logs?before=&limit=    super admins (lib/manageApi.js);
 *          a page naming accounts is audited support_log.read
 *   GET    /api/admin/support-logs/:id/download      the .jsonl (audited support_log.read)
 *   DELETE /api/admin/support-logs/:id               audited support_log.delete
 *
 * The click log is read in the Activity tab (lib/activityLog.js `what`).
 * The account only from the request's own verified session; no IP stored
 * (the limits keep it in memory). Handlers answer { status, body } and never throw.
 */
import { randomInt } from 'node:crypto'
import { gzip as gzipCb, gunzip as gunzipCb } from 'node:zlib'
import { promisify } from 'node:util'
import { cleanData, createWindowCounter } from './errorTracker.js'

const gzip = promisify(gzipCb)
const gunzip = promisify(gunzipCb)

export const RETENTION_DAYS = 90
const DAY_MS = 24 * 60 * 60 * 1000

// POST /api/click-log
export const CLICK_MAX_LINES = 500
export const CLICK_MAX_BODY_BYTES = 512 * 1024
const CLICK_LINE_MAX_BYTES = 8 * 1024
// Lines one account may store a day: a match is about 2,500, a tournament day a few matches
export const CLICK_DAILY_CAP = 30000
const CLIENT_TS_MAX_AHEAD_MS = DAY_MS
/** The light log's kinds (frontend src/diagnostics/recorder.js LIGHT_KINDS). */
export const CLICK_KIND_RE = /^(ui\.(click|key)|dialog\.(open|close)|action\.[a-z_]{1,24}|page\.(load|hide|show|reload_request|error|rejection|resource_error))$/
const DATA_JSON_MAX = 3000

// POST /api/support/logs
export const SUPPORT_MAX_LINES = 20000
export const SUPPORT_MAX_TEXT_BYTES = 3 * 1024 * 1024
// JSON escaping of the text (every quote of a JSON line doubles) and the note
export const SUPPORT_MAX_BODY_BYTES = 7 * 1024 * 1024
const SUPPORT_LINE_MAX_BYTES = 64 * 1024
export const NOTE_MAX = 500
// Uploads (fixed windows, in memory): per address and per account; all
// uploads without a session together; and the stored volume's ceiling
export const SUPPORT_LIMITS = Object.freeze({
  ip: { max: 5, windowMs: 60 * 60 * 1000 },
  account: { max: 10, windowMs: 60 * 60 * 1000 },
  anonymous: { max: 60, windowMs: 60 * 60 * 1000 }
})
export const SUPPORT_MAX_STORE_BYTES = 1024 * 1024 * 1024
export const LIST_MAX = 100

const APPS = ['indoor', 'beach']
const TOOLS = ['scorer', 'manager']
const DEVICE_RE = /^[A-Za-z0-9_.:-]{1,64}$/
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+ ()-]{0,31}$/
const PLATFORM_RE = /^[a-z0-9_.-]{1,24}$/i
const SID_RE = /^[a-z0-9]{1,12}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// no 0/O, 1/I: read aloud or typed from a phone
const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

const answer = (status, data) => ({ status, body: { data, error: null } })
const fail = (status, code, message, details) => ({ status, body: { data: null, error: { message, code, ...(details ? { details } : {}) } } })
const invalid = (details) => fail(400, 'OV_INVALID_REQUEST', 'Invalid request', details)
const notFound = () => fail(404, 'OV_NOT_FOUND', 'Not found')
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const utf8Bytes = (s) => Buffer.byteLength(s, 'utf8')

/** The device's description of itself: { meta } or { error }. */
export function checkMeta(body) {
  const opt = (v, re) => (v == null || v === '' ? null : typeof v === 'string' && re.test(v) ? v : undefined)
  const meta = {
    device_id: opt(body.device_id, DEVICE_RE),
    app: body.app == null ? 'indoor' : APPS.includes(body.app) ? body.app : undefined,
    tool: body.tool == null ? 'scorer' : TOOLS.includes(body.tool) ? body.tool : undefined,
    app_version: opt(body.app_version, VERSION_RE),
    platform: opt(body.platform, PLATFORM_RE)
  }
  const bad = Object.keys(meta).find((k) => meta[k] === undefined)
  return bad ? { error: invalid(bad) } : { meta }
}

/**
 * One line of the light log as it is stored, or null (not a line of it, too
 * old, too big). `d` is masked again (errorTracker cleanData: PINs and long
 * digit runs, addresses, dates, tokens, denied keys), whatever the device did.
 */
export function checkClickLine(raw, { now = Date.now() } = {}) {
  if (typeof raw !== 'string' || !raw || raw.length > CLICK_LINE_MAX_BYTES) return null
  let o
  try { o = JSON.parse(raw) } catch { return null }
  if (!isPlainObject(o)) return null
  if (typeof o.k !== 'string' || !CLICK_KIND_RE.test(o.k)) return null
  if (typeof o.sid !== 'string' || !SID_RE.test(o.sid)) return null
  if (!Number.isInteger(o.seq) || o.seq < 0 || o.seq > 2147483647) return null
  const act = Number.isInteger(o.a) && o.a >= 0 && o.a <= 2147483647 ? o.a : 0
  const sent = typeof o.ts === 'string' && o.ts.length <= 40 ? Date.parse(o.ts) : NaN
  if (!Number.isFinite(sent)) return null
  if (sent < now - RETENTION_DAYS * DAY_MS) return null
  const ts = Math.min(sent, now + CLIENT_TS_MAX_AHEAD_MS)
  let data = isPlainObject(o.d) ? cleanData(o.d, { depth: 3, keys: 30 }) : {}
  if (JSON.stringify(data).length > DATA_JSON_MAX) data = { _truncated: true }
  return { client_ts: new Date(ts).toISOString(), sid: o.sid, seq: o.seq, act, kind: o.k, data }
}

/**
 * The text of a "Send to support" upload as it is kept: its newest lines,
 * at most `maxLines` and `maxBytes` (a line over 64 KB dropped), unparsed.
 * Returns { text, lines, bytes }.
 */
export function newestLines(text, { maxLines = SUPPORT_MAX_LINES, maxBytes = SUPPORT_MAX_TEXT_BYTES } = {}) {
  const all = String(text).split(/\r?\n/)
  const kept = []
  let bytes = 0
  for (let i = all.length - 1; i >= 0 && kept.length < maxLines; i--) {
    const line = all[i]
    if (!line.trim()) continue
    const n = utf8Bytes(line) + 1
    if (n > SUPPORT_LINE_MAX_BYTES) continue
    if (bytes + n > maxBytes) break
    kept.push(line)
    bytes += n
  }
  kept.reverse()
  return { text: kept.length ? kept.join('\n') + '\n' : '', lines: kept.length, bytes }
}

/** The person's note: one paragraph of text, at most NOTE_MAX characters, or null. */
export function cleanNote(v) {
  if (v == null || v === '') return null
  if (typeof v !== 'string') return undefined
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim()
  if (!s) return null
  return s.length > NOTE_MAX ? s.slice(0, NOTE_MAX) : s
}

/** "K7QF-3MXA": 8 characters of an alphabet without 0, O, 1 and I. */
export function newReference(pick = (n) => randomInt(n)) {
  let s = ''
  for (let i = 0; i < 8; i++) s += REF_ALPHABET[pick(REF_ALPHABET.length)]
  return `${s.slice(0, 4)}-${s.slice(4)}`
}

/**
 * @param {{ pool: import('pg').Pool, audit?: Function, log?: Console, now?: () => number,
 *           limits?: object, maxStoreBytes?: number, clickDailyCap?: number }} deps
 */
export function createSupportLogs({ pool, audit = null, log = console, now = Date.now, limits = SUPPORT_LIMITS, maxStoreBytes = SUPPORT_MAX_STORE_BYTES, clickDailyCap = CLICK_DAILY_CAP } = {}) {
  const lim = { ...SUPPORT_LIMITS, ...limits }
  const windows = {
    ip: createWindowCounter({ ...lim.ip, now }),
    account: createWindowCounter({ ...lim.account, now }),
    anonymous: createWindowCounter({ ...lim.anonymous, now })
  }
  const dbError = (where, err) => {
    log.warn?.(`[support-logs] ${where} failed: ${err?.code || ''} ${String(err?.message || err).slice(0, 200)}`)
    return fail(503, 'OV_DB_UNAVAILABLE', 'Service unavailable')
  }
  const tooMany = () => fail(429, 'OV_RATE_LIMITED', 'Too many uploads. Please try again later.')

  // ---------------------------------------------------------------- click log

  // Lines each account stored in the last day: counted from the table once
  // per account and day (so also after a restart), then kept here
  const stored = new Map() // account id -> { start, rows }
  async function storedToday(accountId, t) {
    const cur = stored.get(accountId)
    if (cur && t - cur.start < DAY_MS) return cur
    if (stored.size > 10000) for (const [k, v] of stored) if (t - v.start >= DAY_MS) stored.delete(k)
    const { rows: [c] } = await pool.query(
      `SELECT count(*)::int AS n FROM public.click_log WHERE account_id = $1::uuid AND at > $2::timestamptz - interval '1 day'`,
      [accountId, new Date(t).toISOString()])
    const again = stored.get(accountId)
    if (again && t - again.start < DAY_MS) return again
    const fresh = { start: t, rows: Number(c?.n) || 0 }
    stored.set(accountId, fresh)
    return fresh
  }

  /**
   * POST /api/click-log (signed in): the lines of the light log. A line that
   * is not one (another kind, a bad field, older than the retention) is
   * dropped and counted; so are those past the account's daily cap. The
   * device drops what it sent once answered 200, whatever was taken.
   */
  async function ingestClicks({ accountId, body }) {
    if (!UUID_RE.test(String(accountId || ''))) return fail(401, 'OV_UNAUTHORIZED', 'Sign in first')
    if (!isPlainObject(body) || !Array.isArray(body.lines)) return invalid('lines must be an array')
    if (body.lines.length > CLICK_MAX_LINES) return invalid(`at most ${CLICK_MAX_LINES} lines`)
    const m = checkMeta(body)
    if (m.error) return m.error
    const t = now()
    const rows = []
    let dropped = 0
    for (const raw of body.lines) {
      const r = checkClickLine(raw, { now: t })
      if (r) rows.push({ ...r, ...m.meta })
      else dropped++
    }
    if (!rows.length) return answer(200, { taken: 0, dropped })
    let quota = null
    let reserved = 0
    try {
      quota = await storedToday(accountId, t)
      const room = Math.max(0, clickDailyCap - quota.rows)
      const keep = rows.length > room ? rows.slice(0, room) : rows
      dropped += rows.length - keep.length
      if (keep.length < rows.length) log.warn?.(`[click-log] an account reached the daily cap of ${clickDailyCap} lines`)
      if (!keep.length) return answer(200, { taken: 0, dropped })
      reserved = keep.length
      quota.rows += reserved
      const ins = await pool.query(
        `INSERT INTO public.click_log (client_ts, account_id, device_id, app, tool, app_version, platform, sid, seq, act, kind, data)
         SELECT r.client_ts, $2::uuid, r.device_id, r.app, r.tool, r.app_version, r.platform, r.sid, r.seq, r.act, r.kind, coalesce(r.data, '{}'::jsonb)
           FROM jsonb_to_recordset($1::jsonb) AS r(client_ts timestamptz, device_id text, app text, tool text, app_version text,
                platform text, sid text, seq integer, act integer, kind text, data jsonb)
         ON CONFLICT (account_id, sid, seq) DO NOTHING`,
        [JSON.stringify(keep), accountId])
      const taken = Number(ins?.rowCount) || 0
      // lines sent again (an answer lost on the way) are no new rows
      quota.rows -= reserved - taken
      reserved = 0
      return answer(200, { taken, dropped })
    } catch (err) {
      if (quota) quota.rows -= reserved
      return dbError('click ingest', err)
    }
  }

  // ---------------------------------------------------------------- send to support

  let storeFullUntil = 0
  async function storeFull() {
    if (!(maxStoreBytes > 0)) return false
    if (now() < storeFullUntil) return true
    const { rows: [r] } = await pool.query('SELECT coalesce(sum(octet_length(lines_gz)), 0)::bigint AS bytes FROM public.support_logs')
    const full = Number(r?.bytes || 0) >= maxStoreBytes
    // checked again in 5 minutes (a delete or the purge makes room)
    if (full) {
      storeFullUntil = now() + 5 * 60 * 1000
      log.warn?.('[support-logs] the store is at its ceiling: uploads are refused')
    }
    return full
  }

  /** POST /api/support/logs (signed in or not; the account from the session only). */
  async function upload({ body, accountId = null, ipKey = null }) {
    if (!isPlainObject(body) || typeof body.text !== 'string') return invalid('text must be a string')
    const m = checkMeta(body)
    if (m.error) return m.error
    const note = cleanNote(body.note)
    if (note === undefined) return invalid('note')
    const kept = newestLines(body.text)
    if (!kept.lines) return invalid('text holds no lines')
    const account = UUID_RE.test(String(accountId || '')) ? accountId : null
    // the caller's own windows first, then the shared one
    if (ipKey && !windows.ip.take(String(ipKey))) return tooMany()
    if (account ? !windows.account.take(account) : !windows.anonymous.take('all')) return tooMany()
    try {
      if (await storeFull()) return fail(507, 'OV_SUPPORT_FULL', 'Support logs cannot be taken right now. Please try again later.')
      const gz = await gzip(Buffer.from(kept.text, 'utf8'))
      for (let attempt = 0; attempt < 5; attempt++) {
        const reference = newReference()
        try {
          await pool.query(
            `INSERT INTO public.support_logs (reference, account_id, device_id, app, tool, app_version, platform, note, line_count, bytes, lines_gz)
             VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [reference, account, m.meta.device_id, m.meta.app, m.meta.tool, m.meta.app_version, m.meta.platform, note, kept.lines, kept.bytes, gz])
          return answer(200, { reference, lines: kept.lines })
        } catch (err) {
          if (err?.code !== '23505') throw err // a reference taken already: draw again
        }
      }
      throw new Error('no free reference')
    } catch (err) {
      return dbError('upload', err)
    }
  }

  const LIST_COLUMNS = `s.id, s.created_at, s.reference, s.account_id, u.email AS account_email, s.device_id, s.app, s.tool,
    s.app_version, s.platform, s.note, s.line_count, s.bytes`

  /** GET /api/admin/support-logs?before=<iso>&limit= : newest first. */
  async function list({ actorId = null, query } = {}) {
    const get = (k) => {
      const v = typeof query?.get === 'function' ? query.get(k) : query?.[k]
      return v == null || v === '' ? null : String(v)
    }
    const n = Number(get('limit'))
    const limit = Number.isInteger(n) && n > 0 ? Math.min(n, LIST_MAX) : LIST_MAX
    const before = get('before')
    const values = [limit]
    let where = ''
    if (before) {
      const ms = Date.parse(before)
      if (!Number.isFinite(ms) || before.length > 40) return invalid('before')
      values.push(new Date(ms).toISOString())
      where = 'WHERE s.created_at < $2::timestamptz'
    }
    try {
      const { rows } = await pool.query(
        `SELECT ${LIST_COLUMNS} FROM public.support_logs s LEFT JOIN auth.users u ON u.id = s.account_id
          ${where} ORDER BY s.created_at DESC, s.id DESC LIMIT $1`, values)
      const named = rows.filter((r) => r.account_id).length
      // a page that names accounts (their addresses) is on record before it is sent
      if (named && audit) await audit(null, { actorId, action: 'support_log.read', details: { list: true, rows: rows.length, accounts: named } })
      const last = rows[rows.length - 1]
      const next = rows.length === limit && last ? new Date(last.created_at).toISOString() : null
      return answer(200, { logs: rows, next })
    } catch (err) {
      return dbError('list', err)
    }
  }

  /** GET /api/admin/support-logs/:id/download : the .jsonl (audited). */
  async function download({ actorId = null, id }) {
    if (!UUID_RE.test(String(id || ''))) return notFound()
    try {
      const { rows: [r] } = await pool.query(
        'SELECT reference, account_id, created_at, line_count, lines_gz FROM public.support_logs WHERE id = $1::uuid', [id])
      if (!r) return notFound()
      const data = await gunzip(r.lines_gz)
      if (audit) {
        await audit(null, { actorId, action: 'support_log.read', targetUserId: r.account_id || null, details: { id, reference: r.reference, lines: r.line_count } })
      }
      const day = new Date(r.created_at).toISOString().slice(0, 10)
      return {
        status: 200,
        file: { contentType: 'application/x-ndjson; charset=utf-8', data, filename: `openvolley-support-${day}-${r.reference}.jsonl`, disposition: 'attachment' }
      }
    } catch (err) {
      return dbError('download', err)
    }
  }

  /** DELETE /api/admin/support-logs/:id (audited). */
  async function remove({ actorId = null, id }) {
    if (!UUID_RE.test(String(id || ''))) return notFound()
    try {
      const { rows: [r] } = await pool.query(
        'DELETE FROM public.support_logs WHERE id = $1::uuid RETURNING reference, account_id, line_count', [id])
      if (!r) return notFound()
      storeFullUntil = 0
      if (audit) {
        await audit(null, { actorId, action: 'support_log.delete', targetUserId: r.account_id || null, details: { id, reference: r.reference, lines: r.line_count } })
      }
      return answer(200, { deleted: 1 })
    } catch (err) {
      return dbError('delete', err)
    }
  }

  /**
   * Retention (daily): click lines RETENTION_DAYS after they happened on the
   * device, support logs RETENTION_DAYS after the upload. The click log goes
   * in chunks (no long statement). Returns the counts.
   */
  async function purge({ at = new Date(now()), chunk = 50000, maxChunks = 40 } = {}) {
    const cutoff = new Date(at.getTime() - RETENTION_DAYS * DAY_MS).toISOString()
    let clicks = 0
    for (let i = 0; i < maxChunks; i++) {
      const r = await pool.query(
        `DELETE FROM public.click_log WHERE id IN (SELECT id FROM public.click_log WHERE client_ts < $1::timestamptz ORDER BY client_ts LIMIT $2)`,
        [cutoff, chunk])
      clicks += r.rowCount
      if (r.rowCount < chunk) break
    }
    const s = await pool.query('DELETE FROM public.support_logs WHERE created_at < $1::timestamptz', [cutoff])
    if (s.rowCount) storeFullUntil = 0
    return { clicks, supportLogs: s.rowCount }
  }

  return { ingestClicks, upload, list, download, remove, purge, CLICK_MAX_BODY_BYTES, SUPPORT_MAX_BODY_BYTES }
}
