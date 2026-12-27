/**
 * errorFixRequest — hands new errors to Claude Code, which prepares a fix as
 * a pull request (docs/error-autofix.md). Off unless both are set:
 *   ERROR_FIX_URL    the scheduled task's Fire URL (https://api.anthropic.com/v1/claude_code/routines/trig_…/fire)
 *   ERROR_FIX_TOKEN  its token (secret); it can start that one task, nothing else
 *
 * lib/errorAlerts.js calls request() after a digest went out, so its limits
 * (debounce, cooldown, digests an hour, the smaller share of guests' groups)
 * hold here too. On top: only new errors and regressions, no kinds that are
 * the network or a stale tab, and MAX_PER_DAY requests in 24 hours (counted
 * from the audit log, so also across a restart).
 *
 * Anyone may report an error, so its text is untrusted: it is sent as JSON
 * data, one line and cut, and the task's own prompt says to treat it so.
 * Sent: what went wrong and where in the program. Never sent: the account,
 * roles, clubs, device or visit id, match, request id, breadcrumbs, extra data.
 *
 * A failed request is logged and not repeated (each one starts a new run);
 * the mail, the push and the bell have told the owner already.
 */
export const MAX_PER_DAY = 10
export const MAX_GROUPS = 5
const TIMEOUT_MS = 10000
// The token goes to this address only, whatever the env file says
const FIRE_URL_RE = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]+\/fire$/
const NOT_A_BUG = new Set(['net.fail', 'chunk.stale', 'resource.error'])

const line = (v, max) => {
  if (v == null) return null
  // eslint-disable-next-line no-control-regex
  const s = String(v).replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ')
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

/** Whether an alert is worth a fix: new or back, and an error of the program. */
export function isFixable(a) {
  return (a?.reason === 'new' || a?.reason === 'regression') && !NOT_A_BUG.has(a.group?.kind)
}

/** What is sent of an alert: a fixed list of fields, nothing about a person or a match. */
export function fixReport(a) {
  const g = a.group
  const e = a.last || {}
  const frames = Array.isArray(e.frames) ? e.frames.slice(0, 10) : []
  return {
    group_id: line(g.id, 40),
    reason: a.reason,
    product: line(g.product, 20),
    source: line(g.source, 20),
    kind: line(g.kind, 40),
    title: line(g.title, 300),
    count: a.count,
    devices: a.devices,
    guests_only: g.anonymous === true,
    tools: (a.tools || []).slice(0, 10).map((t) => line(t, 20)),
    versions: (a.versions || []).slice(0, 10).map((v) => line(v, 32)),
    build: line(e.build, 40),
    os: line([e.os_name, e.os_version].filter(Boolean).join(' '), 50),
    browser: line([e.browser, e.browser_version].filter(Boolean).join(' '), 60),
    runs_as: line(e.runs_as, 20),
    // readable where a source map gave the place (lib/sourceMaps.js)
    stack: frames.map((f, i) => line((Array.isArray(e.frames_source) && e.frames_source[i]) || f, 200))
  }
}

/**
 * @param {{ url?: string, token?: string, pool: import('pg').Pool, audit?: Function, log?: Console, fetchImpl?: Function, maxPerDay?: number }} deps
 */
export function createErrorFixRequest({ url = '', token = '', pool, audit = null, log = console, fetchImpl = globalThis.fetch, maxPerDay = MAX_PER_DAY } = {}) {
  const enabled = FIRE_URL_RE.test(url) && Boolean(token) && typeof audit === 'function'
  if (url && !enabled) log.warn?.('[errors] fix requests off: ERROR_FIX_URL is not a Fire URL, or ERROR_FIX_TOKEN is missing')

  /** One request for the fixable groups of a digest. Never throws. */
  async function request(alerts) {
    if (!enabled) return { skipped: 'off' }
    try {
      const groups = alerts.filter(isFixable).slice(0, MAX_GROUPS)
      if (!groups.length) return { skipped: 'none' }
      const { rows: [c] } = await pool.query(
        `SELECT count(*)::int AS n FROM public.audit_log WHERE action = 'errors.fix_request' AND at > now() - interval '24 hours'`)
      if ((Number(c?.n) || 0) >= maxPerDay) {
        log.warn?.(`[errors] ${maxPerDay} fix requests in 24 hours: none for ${groups.length} kind(s)`)
        return { skipped: 'limit' }
      }
      // counted before it is sent: without the entry the limit would not hold
      await audit(null, { actorId: null, action: 'errors.fix_request', details: { groups: groups.map((a) => a.group.id) } })
      const res = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: `Bearer ${token}`, 'anthropic-version': '2026-10-21', 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: JSON.stringify({ errors: groups.map(fixReport) }) }),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      })
      await res.body?.cancel?.()
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      log.log?.(`[errors] fix requested for ${groups.length} kind(s)`)
      return { requested: groups.length }
    } catch (err) {
      log.warn?.(`[errors] fix request failed: ${String(err?.message || err).slice(0, 120)}`)
      return { failed: true }
    }
  }

  return { request, enabled }
}
