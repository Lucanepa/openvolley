/**
 * globalLookup — find a guest or Global match's cloud backup by its MATCH
 * NUMBER and GAME PIN (owner 18.12.2026, chaos test A5-F1: grandma's tablet
 * died and all she had was the number and the PIN on the match sheet; the
 * 22-character backup code was only under Match setup › Backups).
 *
 *   POST /api/global/lookup-save { number, key, pin, wrap }  the scoring device, after each backup
 *   POST /api/global/lookup      { number, pin }             a new device: -> { matches: [{ wrap, at }] }
 *   POST /api/global/delete      { number, key }             the match was deleted (the backup files go too)
 *
 * The backup itself stays where it is (lib/globalStore.js, under the match's
 * random key). An entry holds, per match:
 *   - `verifier`: scrypt(HMAC-SHA256(pepper, number \0 PIN), salt): a slow
 *     hash, checked here under the PIN budgets of every other PIN check
 *     (server.js: per guessing range, per number, alert across callers);
 *   - `wrap`: the backup key wrapped ON THE DEVICE with a key derived from the
 *     game PIN (argon2id, frontend utils/globalLookup.js). This server never
 *     sees the backup key in a lookup entry and cannot unwrap it.
 * Nothing else: no team, no name, no score, no address.
 *
 * What the server's disk gives an attacker (privacy text): per match, the
 * number, the scrypt verifier and the argon2id-wrapped key. The game PIN has
 * 900,000 values, so an offline search per match costs about 900,000 argon2id
 * derivations (32 MiB, 3 passes; roughly 14 to 28 CPU-hours, about an hour on
 * a 32-core machine), and with the backup files of the same disk it then
 * reads that match's backup (names, numbers, line-ups, events). The pepper
 * (OV_PIN_SECRET) makes the verifier useless without the server's
 * environment; the wrapped key does not depend on it.
 *
 * Same answer for an unknown number and a wrong PIN (an empty list); an
 * unknown number still runs one scrypt, so the time does not tell either.
 *
 * Layout: {root}/global-lookup/{sha256(number)[0..32]}/{sha256(key)[0..32]}.json,
 * written atomically. Entries untouched for retentionDays go (as the backups
 * do: the device refreshes its entry with every backup).
 * Node built-ins only; pure apart from the file system and the injected clock.
 */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const LOOKUP_DEFAULTS = Object.freeze({
  retentionDays: 180,
  // entries one number holds (several guest matches may share a number: the
  // PIN decides); a full number gives a new match the place of the entry
  // refreshed longest ago
  maxPerNumber: 20,
  // new entries one network (IPv6 /48, IPv4 /24) may hold under one number:
  // one attacker cannot fill a predictable number before the real match
  // registers (counted in memory only: no address is ever stored)
  perNetPerNumber: 3,
  // scrypt of the verifier: about 30 ms here, run in the thread pool
  scrypt: Object.freeze({ N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }),
  sweepEveryMs: 60 * 60 * 1000
})
const KEY_RE = /^[A-Za-z0-9_-]{22,64}$/
const PIN_RE = /^\d{6}$/
const B64_RE = /^[A-Za-z0-9+/_-]+={0,2}$/
const NUMBER_RE = /^[0-9A-Za-z._-]{1,20}$/

/** The match number as people type it: trimmed; null when it cannot be one. */
export function normalizeNumber(raw) {
  const s = typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : typeof raw === 'string' ? raw.trim() : ''
  return NUMBER_RE.test(s) ? s : null
}

/** A device's wrap: { v: 1, kdf: { alg: 'argon2id', memoryKiB, iterations, parallelism, salt }, iv, ct } */
export function isWrap(w) {
  if (!w || typeof w !== 'object' || Array.isArray(w) || w.v !== 1) return false
  const k = w.kdf
  if (!k || typeof k !== 'object' || k.alg !== 'argon2id') return false
  if (![k.memoryKiB, k.iterations, k.parallelism].every((n) => Number.isInteger(n) && n > 0 && n <= 1048576)) return false
  const b64 = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max && B64_RE.test(s)
  return b64(k.salt, 64) && b64(w.iv, 64) && b64(w.ct, 512) && Object.keys(w).every((x) => ['v', 'kdf', 'iv', 'ct'].includes(x))
}

const fail = (status, code, message) => ({ status, body: { data: null, error: { message, code } } })
const ok = (data) => ({ status: 200, body: { data, error: null } })
const hex = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 32)

// holds(key): does the Global store hold files under the key? An entry is
// taken only for a match whose backup is stored (S1-3: else anyone could
// fill any number, and "this number exists" at New match would lie).
export function createGlobalLookup({ root, pepper = '', now = Date.now, logger = console, holds = null, ...limits } = {}) {
  if (!root) throw new TypeError('globalLookup: root required')
  const o = { ...LOOKUP_DEFAULTS, ...limits }
  const base = path.join(root, 'global-lookup')
  const dirOf = (number) => path.join(base, hex(`n\0${number}`))
  const fileOf = (number, key) => path.join(dirOf(number), `${hex(`k\0${key}`)}.json`)
  let lastSweep = 0
  // `${number dir}\n${network}` -> Set of entry file names it created (memory only)
  const byNet = new Map()
  const netKey = (number, net) => `${path.basename(dirOf(number))}\n${net}`
  const forgetFile = (number, name) => { for (const [k, set] of byNet) if (k.startsWith(`${path.basename(dirOf(number))}\n`)) { set.delete(name); if (!set.size) byNet.delete(k) } }

  const secret = (number, pin) => crypto.createHmac('sha256', String(pepper)).update(`${number}\0${pin}`).digest()
  const scrypt = (pw, salt) => new Promise((resolve, reject) => {
    crypto.scrypt(pw, salt, 32, o.scrypt, (err, out) => (err ? reject(err) : resolve(out)))
  })

  async function sentinel() {
    try { await fsp.access(path.join(root, '.ovdata')); return true } catch { return false }
  }

  async function writeAtomic(file, text) {
    await fsp.mkdir(path.dirname(file), { recursive: true })
    const tmp = path.join(root, '.tmp')
    await fsp.mkdir(tmp, { recursive: true })
    const t = path.join(tmp, `lookup-${crypto.randomBytes(8).toString('hex')}`)
    await fsp.writeFile(t, text, { mode: 0o600, flag: 'wx' })
    await fsp.rename(t, file)
  }

  async function entriesOf(number) {
    const dir = dirOf(number)
    const names = await fsp.readdir(dir).catch(() => [])
    const out = []
    for (const n of names.filter((x) => x.endsWith('.json')).slice(0, o.maxPerNumber * 2)) {
      try { out.push({ file: path.join(dir, n), entry: JSON.parse(await fsp.readFile(path.join(dir, n), 'utf8')) }) } catch { /* torn or gone */ }
    }
    return out
  }

  /**
   * The scoring device saves (or refreshes) its match's entry. `net`: the
   * caller's network (server.js: the /48 or /24 of its address), for its
   * share of one number.
   */
  async function save(body, { net = null } = {}) {
    const number = normalizeNumber(body?.number)
    const { key, pin, wrap } = body || {}
    if (!number || typeof key !== 'string' || !KEY_RE.test(key) || typeof pin !== 'string' || !PIN_RE.test(pin) || !isWrap(wrap)) {
      return fail(400, 'OV_GLOBAL_INVALID', 'Invalid request')
    }
    if (!(await sentinel())) return fail(503, 'OV_GLOBAL_UNAVAILABLE', 'Storage unavailable')
    if (holds && !(await holds(key))) return fail(409, 'OV_GLOBAL_NO_BACKUP', 'Save the backup first')
    const file = fileOf(number, key)
    const exists = await fsp.access(file).then(() => true, () => false)
    const name = path.basename(file)
    if (!exists) {
      const mine = net ? byNet.get(netKey(number, net)) : null
      if (mine && mine.size >= o.perNetPerNumber) return fail(429, 'OV_GLOBAL_BUSY', 'Too many matches with this number from this network')
      const dir = dirOf(number)
      const names = (await fsp.readdir(dir).catch(() => [])).filter((n) => n.endsWith('.json'))
      if (names.length >= o.maxPerNumber) {
        // full: the entry refreshed longest ago gives way (never refuse a real match)
        let oldest = null
        for (const n of names) {
          const st = await fsp.stat(path.join(dir, n)).catch(() => null)
          if (st && (!oldest || st.mtimeMs < oldest.t)) oldest = { n, t: st.mtimeMs }
        }
        if (oldest) { await fsp.rm(path.join(dir, oldest.n), { force: true }); forgetFile(number, oldest.n) }
      }
    }
    const salt = crypto.randomBytes(16)
    const verifier = await scrypt(secret(number, pin), salt)
    await writeAtomic(file, JSON.stringify({ v: 1, salt: salt.toString('base64'), verifier: verifier.toString('base64'), wrap, at: new Date(now()).toISOString() }))
    if (!exists && net) {
      const k = netKey(number, net)
      if (!byNet.has(k)) byNet.set(k, new Set())
      byNet.get(k).add(name)
    }
    return ok({ saved: true })
  }

  /**
   * The entries of `number` whose verifier the PIN matches (newest first),
   * else none. `found` says whether any matched (the caller refunds the PIN
   * budget then).
   */
  async function find(body) {
    const number = normalizeNumber(body?.number)
    const pin = typeof body?.pin === 'string' ? body.pin.trim() : ''
    if (!number || !PIN_RE.test(pin)) return { ...fail(400, 'OV_GLOBAL_INVALID', 'Invalid request'), found: false }
    const all = await entriesOf(number)
    const pw = secret(number, pin)
    const matches = []
    if (all.length === 0) await scrypt(pw, crypto.randomBytes(16)) // the same time for an unknown number
    for (const { entry } of all.slice(0, o.maxPerNumber)) {
      try {
        const v = await scrypt(pw, Buffer.from(String(entry.salt), 'base64'))
        const want = Buffer.from(String(entry.verifier), 'base64')
        if (want.length === v.length && crypto.timingSafeEqual(v, want) && isWrap(entry.wrap)) matches.push({ wrap: entry.wrap, at: entry.at || null })
      } catch { /* a damaged entry is no match */ }
    }
    matches.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
    return { ...ok({ matches }), found: matches.length > 0 }
  }

  /** The match was deleted on its device: its entry goes (the key proves it is the match's). */
  async function remove(body) {
    const number = normalizeNumber(body?.number)
    const key = body?.key
    if (typeof key !== 'string' || !KEY_RE.test(key)) return fail(400, 'OV_GLOBAL_INVALID', 'Invalid request')
    if (number) {
      await fsp.rm(fileOf(number, key), { force: true })
      forgetFile(number, path.basename(fileOf(number, key)))
    }
    return ok({ deleted: true })
  }

  /** Is there any entry for this number (the New match duplicate check)? */
  async function known(number) {
    const n = normalizeNumber(number)
    if (!n) return false
    const names = await fsp.readdir(dirOf(n)).catch(() => [])
    return names.some((x) => x.endsWith('.json'))
  }

  /** Entries untouched for retentionDays go. Returns how many. */
  async function sweep() {
    lastSweep = now()
    const cutoff = now() - o.retentionDays * 86400_000
    let removed = 0
    for (const d of await fsp.readdir(base).catch(() => [])) {
      const dir = path.join(base, d)
      const names = await fsp.readdir(dir).catch(() => [])
      for (const n of names) {
        const st = await fsp.stat(path.join(dir, n)).catch(() => null)
        if (st && st.mtimeMs < cutoff) {
          await fsp.rm(path.join(dir, n), { force: true })
          removed++
          for (const [k, set] of byNet) if (k.startsWith(`${d}\n`)) { set.delete(n); if (!set.size) byNet.delete(k) }
        }
      }
      if ((await fsp.readdir(dir).catch(() => ['x'])).length === 0) await fsp.rmdir(dir).catch(() => {})
    }
    return removed
  }
  function maybeSweep() {
    if (now() - lastSweep <= o.sweepEveryMs) return Promise.resolve(null)
    return sweep().catch((e) => { logger.warn?.('[Global lookup] sweep failed:', e?.message); return null })
  }

  return { save, find, remove, known, sweep, maybeSweep }
}
