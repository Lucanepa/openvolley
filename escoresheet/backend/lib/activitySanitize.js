/**
 * activitySanitize — the activity log's catalog and sanitizer, server side.
 * A copy of the scorer app's (escoresheet/frontend/src/domain/activitySummary.js):
 * every entry uploaded to POST /api/activity runs through it again here, so
 * a modified client cannot store more than the app would.
 * tests/activityLog.e2e.test.js checks that the catalogs and results match.
 *
 * OpenBeach (app 'beach') uses this same catalog (its
 * src_beach/utils_beach/activitySummary_beach.js is a copy): its set entries
 * carry team 1's points as `home` and team 2's as `away`, as its result key
 * for approvals and the beach sets' team1 / team2 columns do (team 1 is the
 * "home" side). There are no team1 / team2 keys; the console shows "set N
 * home:away" for both apps, which reads right for beach too.
 */

export const ACTIVITY_DATA_MAX_BYTES = 4096
export const ACTIVITY_STRING_MAX = 200
const MAX_DEPTH = 3
const MAX_ARRAY = 20

// kind -> { cat, keys } : category (UI filter) and the data keys it may carry
export const ACTIVITY_KINDS = Object.freeze({
  'event.add': { cat: 'scoring', keys: ['type', 'seq', 'set', 'team', 'playerIn', 'playerOut', 'player', 'sanction', 'libero', 'scoreA', 'scoreB'] },
  'event.bulk_add': { cat: 'scoring', keys: ['count', 'types'] },
  'event.undo': { cat: 'correction', keys: ['type', 'seq', 'set', 'reason', 'revUid', 'actionId'] },
  'event.delete': { cat: 'correction', keys: ['type', 'seq', 'set', 'reason', 'revUid', 'actionId'] },
  'event.edit': { cat: 'correction', keys: ['type', 'seq', 'set', 'reason', 'revUid', 'actionId', 'changed'] },
  'event.restore': { cat: 'correction', keys: ['type', 'seq', 'set', 'reason', 'revUid', 'actionId'] },
  'set.start': { cat: 'scoring', keys: ['set', 'home', 'away'] },
  'set.end': { cat: 'scoring', keys: ['set', 'home', 'away'] },
  'set.reopen': { cat: 'correction', keys: ['set', 'home', 'away'] },
  'set.delete': { cat: 'correction', keys: ['set', 'home', 'away'] },
  'match.create': { cat: 'match', keys: ['status', 'test'] },
  'match.status': { cat: 'match', keys: ['from', 'to'] },
  'match.close': { cat: 'match', keys: ['from', 'to'] },
  'match.coin_toss': { cat: 'match', keys: ['keys', 'confirmed'] },
  // action: a technical remark's kind (category 'technical': technicalRemark,
  // signaturesCleared, resigned; frontend domain/technicalRemarks.js), never its text
  'match.manual_change': { cat: 'correction', keys: ['category', 'field', 'before', 'after', 'action'] },
  'match.signature': { cat: 'match', keys: ['role', 'signed'] },
  'match.approval': { cat: 'match', keys: ['role', 'method', 'approved'] },
  'match.remarks': { cat: 'match', keys: ['length'] },
  'match.forfeit': { cat: 'correction', keys: ['team', 'forfeit', 'stopped'] },
  'match.roster': { cat: 'match', keys: ['team', 'number', 'fields', 'op'] },
  // removed from this device (Close match, Home's remove): local clean-up
  'match.local_remove': { cat: 'match', keys: ['sets', 'players'] },
  'sync.error': { cat: 'sync', keys: ['resource', 'action', 'status', 'code', 'requestId', 'attempt'] },
  'sync.dropped': { cat: 'sync', keys: ['resource', 'action', 'status', 'code', 'requestId', 'attempt'] },
  'sync.state': { cat: 'sync', keys: ['from', 'to'] },
  'sync.summary': { cat: 'sync', keys: ['sent', 'failed', 'pending'] },
  'app.start': { cat: 'app', keys: ['version', 'previous', 'platform', 'persisted'] },
  // atStart: applied on its own as the app started (useServiceWorker checkVersionAtStart)
  'app.update': { cat: 'app', keys: ['version', 'previous', 'platform', 'persisted', 'atStart'] },
  'app.quit': { cat: 'app', keys: [] },
  'app.error': { cat: 'error', keys: ['message', 'frames', 'source', 'repeats'] },
  'backup.error': { cat: 'error', keys: ['message'] },
  // the match-end scoresheet PDF: asked for, received, failed, approved without it (utils/scoresheetPdfLog)
  'scoresheet.pdf': { cat: 'match', keys: ['step', 'purpose', 'attempt', 'reason', 'bytes', 'ms'] },
  // a photo of an Einsatzliste read in Match Setup (utils/rosterPhoto/photoReadLog): counts
  // and timings only, typed (ACTIVITY_TYPES)
  'photo.read': { cat: 'match', keys: ['ms', 'outcome', 'rows', 'toCheck', 'struck', 'cores', 'memory', 'workers', 'turned', 'msEngine', 'msPage', 'msHand', 'msRest', 'marksBy', 'lang'] },
  'auth.sign_in': { cat: 'app', keys: [] },
  'auth.sign_out': { cat: 'app', keys: [] },
  'activity.overflow': { cat: 'app', keys: ['dropped'] }
})

// How a photo reading ended: 'ok' (the check screen) or the error the scorer saw
// (utils/rosterPhoto/ocr.js codes; 'other' for any other)
export const PHOTO_READ_OUTCOMES = Object.freeze(['ok', 'ocr-load', 'ocr-timeout', 'ocr-empty', 'ocr-blurry', 'other'])
// Which reader read the handwritten marks: the handwriting reader (ONNX) or Tesseract
export const PHOTO_READ_MARKS_BY = Object.freeze(['onnx', 'tesseract'])
// The list's language the scorer picked before the photo
export const PHOTO_READ_LANGS = Object.freeze(['de', 'fr', 'it', 'other'])

// Kinds whose keys are typed: 'int' (rounded) and 'num' (2 decimals) are numbers
// clamped to min..max, 'bool' a boolean, 'oneOf' one of `values`; a null only where
// `nullable`. Any other value (a string where a number belongs, a name, a text read
// from a photo) is dropped, so nothing else passes.
const countType = (max, nullable = false) => Object.freeze({ type: 'int', min: 0, max, nullable })
export const ACTIVITY_TYPES = Object.freeze({
  'photo.read': Object.freeze({
    ms: countType(3600000),
    outcome: Object.freeze({ type: 'oneOf', values: PHOTO_READ_OUTCOMES }),
    rows: countType(99),
    toCheck: countType(999),
    struck: countType(99),
    cores: countType(256, true),
    memory: Object.freeze({ type: 'num', min: 0, max: 1024, nullable: true }),
    workers: countType(16),
    turned: Object.freeze({ type: 'bool' }),
    // where the time went: waiting for the recognition, the page, the handwriting, the rest
    msEngine: countType(3600000),
    msPage: countType(3600000),
    msHand: countType(3600000),
    msRest: countType(3600000),
    marksBy: Object.freeze({ type: 'oneOf', values: PHOTO_READ_MARKS_BY }),
    lang: Object.freeze({ type: 'oneOf', values: PHOTO_READ_LANGS })
  })
})

function typedValue(type, value) {
  if (value === null || value === undefined) return type.nullable ? null : undefined
  if (type.type === 'bool') return typeof value === 'boolean' ? value : undefined
  if (type.type === 'oneOf') return typeof value === 'string' && type.values.includes(value) ? value : undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const v = type.type === 'int' ? Math.round(value) : Math.round(value * 100) / 100
  return Math.min(type.max, Math.max(type.min, v))
}

export const ACTIVITY_KIND_RE = /^[a-z_]+(\.[a-z_]+)+$/
export const ACTIVITY_LEVELS = Object.freeze(['info', 'warn', 'error'])

// Keys whose values are never kept, whatever the kind
export const DENIED_KEY = /pin|password|passwd|token|secret|signature|image|dataurl|dob|birth|email|phone|licen[cs]e/i
const DATA_URL = /^data:[^,]{0,100},/i
const JWT = /^[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/
// A manual change of one of these fields says "changed", never the values
const SENSITIVE_FIELD = /dob|birth|pin|password|email|phone|licen[cs]e|signature/i
// A roster correction (category 'player') keeps no player's name: a player
// taken off or added is its shirt number ("#7"), a first or last name only
// "changed"
const PLAYER_ENTRY_FIELD = /^(removed|added)$/
const PLAYER_NAME_FIELD = /name/i
const SHIRT = /^\s*#?\s*(\d{1,3})(?!\d)/
const shirtOnly = (v) => {
  if (v == null) return v
  const m = SHIRT.exec(String(v))
  return m ? `#${m[1]}` : 'changed'
}

// Free text (an error message, a stack frame, a manual change's before /
// after) keeps no PIN or long number: runs of 6 or more digits, and 4 to 8
// digits next to "pin", "code", "password", "Passwort" or "mot de passe",
// become [redacted]. No lookbehind: older Safari / WebKit cannot parse it.
export const FREE_TEXT_KEYS = Object.freeze(['message', 'frames', 'source', 'before', 'after'])
export const REDACTED = '[redacted]'
const PIN_WORD = '(?:pin|code|passwor[dt]|mot\\s+de\\s+passe)'
const NEAR = '[\\s:=#\'"-]{0,3}'
const PIN_THEN_DIGITS = new RegExp(`(${PIN_WORD}s?${NEAR})\\d{4,8}(?!\\d)`, 'gi')
const DIGITS_THEN_PIN = new RegExp(`(^|\\D)\\d{4,8}(${NEAR}${PIN_WORD})`, 'gi')
const LONG_DIGITS = /\d{6,}/g
// in a stack frame, ":line:column" numbers stay
const LONG_DIGITS_NOT_LINE_COL = /(^|[^:\d])\d{6,}/g

/** The text with PINs and long numbers redacted (see FREE_TEXT_KEYS). */
export function redactFreeText(text, { frame = false } = {}) {
  if (typeof text !== 'string') return text
  const out = text
    .replace(PIN_THEN_DIGITS, `$1${REDACTED}`)
    .replace(DIGITS_THEN_PIN, `$1${REDACTED}$2`)
  return frame ? out.replace(LONG_DIGITS_NOT_LINE_COL, `$1${REDACTED}`) : out.replace(LONG_DIGITS, REDACTED)
}

function redactDeep(value, frame, depth = 0) {
  if (typeof value === 'string') return redactFreeText(value, { frame })
  if (depth > MAX_DEPTH || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.slice(0, MAX_ARRAY).map(v => redactDeep(v, frame, depth + 1))
  const out = {}
  for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v, frame, depth + 1)
  return out
}

export const isKnownKind = (kind) => Object.prototype.hasOwnProperty.call(ACTIVITY_KINDS, kind)

function cleanValue(value, depth) {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    if (DATA_URL.test(value) || JWT.test(value.trim())) return undefined
    return value.length > ACTIVITY_STRING_MAX ? value.slice(0, ACTIVITY_STRING_MAX) : value
  }
  if (depth >= MAX_DEPTH) return undefined
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY).map(v => cleanValue(v, depth + 1)).filter(v => v !== undefined)
  }
  if (typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (DENIED_KEY.test(k)) continue
      const c = cleanValue(v, depth + 1)
      if (c !== undefined) out[k] = c
    }
    return out
  }
  return undefined
}

const byteLength = (s) => {
  try {
    return new TextEncoder().encode(s).length
  } catch {
    return s.length * 3
  }
}

/**
 * The data an entry of `kind` may carry: allowlisted keys, no denied key,
 * no data URL or JWT, no PIN or long number in free text (redactFreeText),
 * strings <= 200 characters, depth <= 3, <= 4 KB; a typed kind's keys only
 * with their type (ACTIVITY_TYPES).
 * Unknown kinds keep nothing. Never throws.
 */
export function sanitizeActivityData(kind, data) {
  const spec = ACTIVITY_KINDS[kind]
  if (!spec || !data || typeof data !== 'object' || Array.isArray(data)) return {}
  const types = ACTIVITY_TYPES[kind]
  const out = {}
  for (const key of spec.keys) {
    if (!(key in data) || DENIED_KEY.test(key)) continue
    if (types?.[key]) {
      const v = typedValue(types[key], data[key])
      if (v !== undefined) out[key] = v
      continue
    }
    const raw = FREE_TEXT_KEYS.includes(key) ? redactDeep(data[key], key === 'frames') : data[key]
    const v = cleanValue(raw, 1)
    if (v !== undefined) out[key] = v
  }
  if (kind === 'match.manual_change' && typeof out.field === 'string' && SENSITIVE_FIELD.test(out.field)) {
    if ('before' in out) out.before = 'changed'
    if ('after' in out) out.after = 'changed'
  }
  if (kind === 'match.manual_change' && out.category === 'player' && typeof out.field === 'string') {
    if (PLAYER_ENTRY_FIELD.test(out.field)) {
      if ('before' in out) out.before = shirtOnly(out.before)
      if ('after' in out) out.after = shirtOnly(out.after)
    } else if (PLAYER_NAME_FIELD.test(out.field)) {
      if ('before' in out) out.before = 'changed'
      if ('after' in out) out.after = 'changed'
    }
  }
  let json = JSON.stringify(out)
  if (byteLength(json) <= ACTIVITY_DATA_MAX_BYTES) return out
  // Too big: shorten the strings, then drop the largest keys
  for (const k of Object.keys(out)) {
    if (typeof out[k] === 'string' && out[k].length > 40) out[k] = out[k].slice(0, 40)
    else if (Array.isArray(out[k])) out[k] = out[k].slice(0, 5)
  }
  json = JSON.stringify(out)
  while (byteLength(json) > ACTIVITY_DATA_MAX_BYTES && Object.keys(out).length) {
    const largest = Object.keys(out).sort((a, b) => JSON.stringify(out[b]).length - JSON.stringify(out[a]).length)[0]
    delete out[largest]
    json = JSON.stringify(out)
  }
  return out
}
