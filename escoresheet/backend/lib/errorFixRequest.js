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
 * What leaves this server (Anthropic, USA) is anonymous, and made so here
 * (owner, 2026-12-27: the real data stays in Switzerland). Nothing written by
 * a person or a device is passed on as text: every field is read against a
 * fixed form, and what does not match is left out, never masked. So of an
 * error message only what a JavaScript engine or Postgres itself says goes
 * (safeMessage), with the names the program uses; any other message is only
 * the error's name and a note that the message stays here, where the owner
 * reads it in the Errors tab. Never looked at: the account, roles, clubs,
 * device or visit id, match, request id, page, breadcrumbs, extra data.
 * It is untrusted all the same (anyone may report an error): the task's own
 * prompt says so.
 *
 * A failed request is logged and not repeated (each one starts a new run);
 * the mail, the push and the bell have told the owner already.
 */
import { CLIENT_KINDS, PRODUCTS, RUNS_AS, SERVER_KINDS, TOOLS } from './errorTracker.js'

export const MAX_PER_DAY = 10
export const MAX_GROUPS = 5
const TIMEOUT_MS = 10000
// The token goes to this address only, whatever the env file says
const FIRE_URL_RE = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]+\/fire$/
const NOT_A_BUG = new Set(['net.fail', 'chunk.stale', 'resource.error'])

// A name of the program: ASCII, starts small (a capital first letter may be a
// person's name), no longer run of digits. With a capital: the browser's own.
const NAME_RE = /^[a-z_$][A-Za-z0-9_$]{0,39}$/
const GLOBALS = new Set(['AbortController', 'AbortSignal', 'AggregateError', 'Array', 'ArrayBuffer', 'Audio', 'AudioContext', 'BigInt', 'Blob', 'Boolean', 'BroadcastChannel',
  'ClipboardItem', 'CompressionStream', 'CSS', 'CustomEvent', 'DOMException', 'DOMParser', 'Date', 'DecompressionStream', 'Element', 'Error', 'Event', 'EventSource', 'File',
  'FileReader', 'FinalizationRegistry', 'FormData', 'Function', 'Headers', 'HTMLElement', 'Image', 'IntersectionObserver', 'Intl', 'JSON', 'Map', 'Math', 'MediaRecorder',
  'MessageChannel', 'MutationObserver', 'Node', 'Notification', 'Number', 'Object', 'OffscreenCanvas', 'Path2D', 'PerformanceObserver', 'PointerEvent', 'Promise', 'Proxy',
  'ReadableStream', 'Reflect', 'RegExp', 'Request', 'ResizeObserver', 'Response', 'Set', 'SharedWorker', 'String', 'Symbol', 'TextDecoder', 'TextEncoder', 'TransformStream',
  'URL', 'URLSearchParams', 'Uint8Array', 'WeakMap', 'WeakRef', 'WeakSet', 'WebAssembly', 'WebSocket', 'Worker', 'XMLHttpRequest'])
const ERROR_NAMES = new Set(['AbortError', 'AggregateError', 'ConstraintError', 'DOMException', 'DataCloneError', 'DataError', 'DatabaseClosedError', 'DexieError', 'Error', 'EvalError',
  'InvalidAccessError', 'InvalidStateError', 'NetworkError', 'NotAllowedError', 'NotFoundError', 'NotReadableError', 'NotSupportedError', 'OpenFailedError', 'OperationError',
  'QuotaExceededError', 'RangeError', 'ReadOnlyError', 'ReferenceError', 'SecurityError', 'SyntaxError', 'TimeoutError', 'TransactionInactiveError', 'TypeError', 'URIError',
  'UnknownError', 'VersionError', 'error'])
export const KEPT = '(message kept on the server)'

const nameOf = (v) => (/\d{3}/.test(v) ? null : NAME_RE.test(v) || GLOBALS.has(v) ? v : null)
/** "navigator.serviceWorker.getRegistration", each part checked; else "[name]". */
const pathOf = (v) => {
  const parts = String(v).replace(/^\(intermediate value\)/, 'value').replace(/\(\.{3}\)/g, '').replace(/\?\./g, '.').split('.')
  return parts.length <= 6 && parts.every(nameOf) ? parts.join('.') : '[name]'
}
const EXPR = '([^\\s\'"`]{1,160}|\\(intermediate value\\)[^\\s\'"`]{0,120})'
const NIL = '(undefined|null)'
// What engines say (V8, SpiderMonkey, JavaScriptCore), React and Postgres.
// Each has to match the whole message; what a "(…)" caught is checked above.
const SAYS = [
  [`${EXPR} is not (a function|a constructor|iterable|defined|an object)`, (m) => `${pathOf(m[1])} is not ${m[2]}`],
  [`${EXPR} is not a function\\. \\(In .*\\)`, (m) => `${pathOf(m[1])} is not a function`],
  [`${NIL} is not an object \\(evaluating .*\\)`, (m) => `${m[1]} is not an object`],
  [`Cannot (read|set) propert(?:y|ies) of ${NIL} \\((?:reading|setting) '([^']*)'\\)`, (m) => `Cannot ${m[1]} properties of ${m[2]} (${m[1] === 'read' ? 'reading' : 'setting'} '${nameOf(m[3]) || '[name]'}')`],
  [`Cannot destructure property '([^']*)' of .* as it is ${NIL}\\.`, (m) => `Cannot destructure property '${nameOf(m[1]) || '[name]'}' as it is ${m[2]}`],
  [`can't access property "([^"]*)", .* is ${NIL}`, (m) => `can't access property '${nameOf(m[1]) || '[name]'}' of ${m[2]}`],
  [`${EXPR} is ${NIL}`, (m) => `${pathOf(m[1])} is ${m[2]}`],
  ['Can\'t find variable: (\\S{1,160})', (m) => `${pathOf(m[1])} is not defined`],
  [`Cannot access '([^']*)' before initialization`, (m) => `Cannot access '${nameOf(m[1]) || '[name]'}' before initialization`],
  ['Cannot convert undefined or null to object', (m) => m[0]],
  ['Assignment to constant variable\\.', (m) => m[0]],
  ['Maximum call stack size exceeded|too much recursion', () => 'Maximum call stack size exceeded'],
  ['Invalid (array length|time value|regular expression flags)', (m) => m[0]],
  ['Unexpected end of (?:JSON )?input|JSON\\.parse: .*|.* is not valid JSON|Unexpected token .*|JSON Parse error: .*', () => 'invalid JSON or code'],
  ['Converting circular structure to JSON[^]*', () => 'Converting circular structure to JSON'],
  ['Failed to execute \'([A-Za-z]{1,40})\' on \'([A-Za-z]{1,40})\'[^]*', (m) => `Failed to execute '${nameOf(m[1]) || '[name]'}' on '${GLOBALS.has(m[2]) || /^(?:IDB|HTML|Canvas|Service|Storage|Window|Document|Crypto|Subtle)[A-Za-z]*$/.test(m[2]) ? m[2] : '[name]'}'`],
  ['Minified React error #(\\d{1,4});[^]*', (m) => `Minified React error #${m[1]}`],
  ['Rendered (more|fewer) hooks than (?:during the previous render|expected)[^]*', (m) => `Rendered ${m[1]} hooks than before`],
  ['Too many re-renders\\.[^]*', () => 'Too many re-renders'],
  ['(?:column|relation|function|table) "?([^" ]{1,80})"? does not exist', (m) => `${pathOf(m[1])} does not exist (database)`],
  ['duplicate key value violates unique constraint "([^"]*)"', (m) => `duplicate key, constraint ${pathOf(m[1])}`],
  ['null value in column "([^"]*)" of relation "([^"]*)" violates not-null constraint', (m) => `null in ${pathOf(m[2])}.${pathOf(m[1])}`],
  ['canceling statement due to (statement timeout|lock timeout|user request)', (m) => m[0]],
  ['deadlock detected', (m) => m[0]]
].map(([re, say]) => [new RegExp(`^(?:${re})$`), say])

/** An error's title without anything a person or a match may have put into it. */
export function safeMessage(title) {
  let rest = String(title ?? '').slice(0, 300).trim()
  let name = ''
  const m = /^(?:Uncaught (?:\(in promise\) )?)?([A-Za-z]{3,40}): /.exec(rest)
  if (m && ERROR_NAMES.has(m[1])) { name = m[1]; rest = rest.slice(m[0].length) }
  let text = KEPT
  for (const [re, say] of SAYS) {
    const hit = re.exec(rest)
    if (hit) { text = say(hit); break }
  }
  return name ? `${name}: ${text}` : text
}

const FN = '(?:([A-Za-z_$][\\w$.]{0,79})@)?'
// lib/sourceMaps.js found the place in our own published map: "src/x.jsx:12:5 (fn)"
const MAPPED_RE = /^((?:src|src_beach|node_modules|scoresheet_pdf|scoresheet_pdf_beach)\/[\w@./-]{1,160}\.[cm]?[jt]sx?):(\d{1,7}):(\d{1,7})(?: \(.*\))?$/
const BUILT_RE = new RegExp(`^${FN}/?(assets/[\\w.-]{1,70}-[\\w-]{8}\\.js|(?:lib|scripts|node_modules)/[\\w@./-]{1,120}\\.[cm]?js|server\\.js|node:[\\w/]{1,40}):(\\d{1,7})(?::(\\d{1,7}))?$`)
/**
 * A stack line that is a place in our program, else null. The function's name
 * goes along only for the server's own errors: a device's stack is what the
 * device says.
 */
export function safeFrame(raw, mapped, { server = false } = {}) {
  const own = typeof mapped === 'string' ? MAPPED_RE.exec(mapped) : null
  const built = !own && typeof raw === 'string' ? BUILT_RE.exec(raw) : null
  if (!own && !built) return null
  const [fn, file, row, col] = own ? [null, own[1], own[2], own[3]] : built.slice(1)
  if (file.includes('..')) return null
  const named = server && fn ? pathOf(fn) : '[name]'
  return `${named !== '[name]' ? `${named}@` : ''}${file}:${row}${col ? `:${col}` : ''}`
}

const oneOf = (v, list) => (list.includes(v) ? v : null)
const matching = (v, re) => (typeof v === 'string' && re.test(v) ? v : null)
const major = (name, version, list) => {
  const n = list.find((x) => x.toLowerCase() === String(name || '').toLowerCase())
  const v = /^\d{1,3}(?!\d)/.exec(String(version || ''))
  return n ? [n, v?.[0]].filter(Boolean).join(' ') : null
}
const SYSTEMS = ['Windows', 'macOS', 'Linux', 'Android', 'iOS', 'iPadOS', 'ChromeOS']
const BROWSERS = ['Chrome', 'Chrome WebView', 'Edge', 'Edge WebView2', 'Firefox', 'Opera', 'Safari', 'Samsung Internet', 'WebKit', 'WebKitGTK']
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VERSION_RE = /^\d{1,3}\.\d{1,3}\.\d{1,3}(?:-(?:rc|beta|dev)[.\d]{0,5})?$/

/** Whether an alert is worth a fix: new or back, and an error of the program. */
export function isFixable(a) {
  return (a?.reason === 'new' || a?.reason === 'regression') && !NOT_A_BUG.has(a.group?.kind)
}

/** What is sent of an alert: a fixed list of fields, each of a fixed form. */
export function fixReport(a) {
  const g = a.group
  const e = a.last || {}
  const frames = Array.isArray(e.frames) ? e.frames.slice(0, 20) : []
  return {
    group_id: matching(g.id, UUID_RE),
    reason: a.reason,
    product: oneOf(g.product, PRODUCTS),
    source: oneOf(g.source, ['client', 'server']),
    kind: oneOf(g.kind, [...CLIENT_KINDS, ...SERVER_KINDS]),
    title: safeMessage(g.title),
    count: Number(a.count) || 0,
    devices: Number(a.devices) || 0,
    guests_only: g.anonymous === true,
    tools: (a.tools || []).filter((t) => TOOLS.includes(t)),
    versions: (a.versions || []).filter((v) => matching(v, VERSION_RE)).slice(0, 10),
    // a commit; one of digits only would read like a number of somebody
    build: matching(e.build, /^(?=.*[a-f])[0-9a-f]{6,40}$/),
    os: major(e.os_name, e.os_version, SYSTEMS),
    browser: major(e.browser, e.browser_version, BROWSERS),
    runs_as: oneOf(e.runs_as, RUNS_AS),
    // readable where a source map gave the place (lib/sourceMaps.js)
    stack: frames.map((f, i) => safeFrame(f, Array.isArray(e.frames_source) ? e.frames_source[i] : null, { server: g.source === 'server' })).filter(Boolean).slice(0, 10)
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
