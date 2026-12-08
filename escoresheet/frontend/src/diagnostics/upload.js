/**
 * The background upload of the always-on technical log (owner 2026-12-08:
 * signed-in devices only; backend POST /api/click-log, lib/supportLogs.js,
 * kept 90 days, read in the manager's Activity tab).
 *
 * The recorder hands every LIGHT_KINDS line here (setDiagTap). A line is kept
 * only while a session is stored on the device, and goes with that account:
 *   - in memory, written to IndexedDB (QUEUE_DB) every PERSIST_MS, at most
 *     QUEUE_MAX lines (the oldest go), so an offline hall tablet catches up later;
 *   - sent every SEND_MS, or as soon as SEND_LINES wait, a batch of at most
 *     BATCH lines / BATCH_BYTES a request;
 *   - on page hide: the lines still in memory by fetch keepalive as well (its
 *     answer may never come: they stay queued and go again; the server takes
 *     a line once, by account, page load and line number);
 *   - offline, 429 or 5xx: again later, the wait doubling up to MAX_BACKOFF_MS;
 *   - taken, or refused for good (400, 401, 403, 413): dropped;
 *   - signed out: the queue is emptied; another account's lines are dropped.
 * Never throws into the app.
 */
import Dexie from 'dexie'

export const QUEUE_DB = 'openvolley-click-queue'
export const QUEUE_MAX = 5000
export const BATCH = 500
export const BATCH_BYTES = 384 * 1024
export const SEND_LINES = 200
export const SEND_MS = 60 * 1000
export const PERSIST_MS = 5000
export const MAX_BACKOFF_MS = 30 * 60 * 1000
// what a keepalive request may carry (the browser allows 64 KB in flight)
const HIDE_MAX_BYTES = 56 * 1024

/**
 * @param {{ url: () => string|null, session: () => ({ id: string, token: string }|null), meta: () => object,
 *           fetchImpl?: Function, indexedDB?: any, IDBKeyRange?: any, setTimer?: Function, clearTimer?: Function }} deps
 */
export function createClickUpload({ url, session, meta, fetchImpl = (...a) => globalThis.fetch(...a), indexedDB, IDBKeyRange, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (t) => clearTimeout(t) } = {}) {
  const db = new Dexie(QUEUE_DB, indexedDB ? { indexedDB, IDBKeyRange } : undefined)
  db.version(1).stores({ lines: '++id, account' })
  let memory = [] // { account, line } not in IndexedDB yet
  let persistTimer = null
  let sendTimer = null
  let backoff = 0
  let sending = null
  let disabled = false

  const post = (target, s, lines, extra = {}) => fetchImpl(target, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.token}` },
    body: JSON.stringify({ ...meta(), lines }),
    ...extra
  })

  function scheduleSend(ms = backoff || SEND_MS) {
    if (sendTimer || disabled) return
    sendTimer = setTimer(() => { sendTimer = null; void flush() }, ms)
  }

  /** One line of the light log (the recorder's tap). */
  function add(line) {
    if (disabled || typeof line !== 'string') return
    const s = session()
    if (!s) return // a device without an account sends nothing
    memory.push({ account: s.id, line })
    if (memory.length > QUEUE_MAX) memory.splice(0, memory.length - QUEUE_MAX)
    if (!persistTimer) persistTimer = setTimer(() => { persistTimer = null; void persist() }, PERSIST_MS)
    if (memory.length >= SEND_LINES && !backoff) void flush()
    else scheduleSend()
  }

  /** The lines in memory into IndexedDB (the queue kept at QUEUE_MAX). */
  async function persist() {
    if (!memory.length) return
    const rows = memory
    memory = []
    try {
      await db.lines.bulkAdd(rows)
      const n = await db.lines.count()
      if (n > QUEUE_MAX) await db.lines.bulkDelete(await db.lines.orderBy('id').limit(n - QUEUE_MAX).primaryKeys())
    } catch {
      // IndexedDB unusable (private mode, quota): they stay in memory
      memory = rows.concat(memory).slice(-QUEUE_MAX)
      throw new Error('queue unavailable')
    }
  }

  const retryLater = () => {
    backoff = Math.min(Math.max(backoff * 2, SEND_MS), MAX_BACKOFF_MS)
  }

  async function sendQueued() {
    try {
      await persist()
    } catch {
      return
    }
    const s = session()
    if (!s) {
      await db.lines.clear()
      return
    }
    await db.lines.where('account').notEqual(s.id).delete()
    for (;;) {
      const rows = []
      let bytes = 0
      for (const r of await db.lines.orderBy('id').limit(BATCH).toArray()) {
        bytes += r.line.length + 4
        if (rows.length && bytes > BATCH_BYTES) break
        rows.push(r)
      }
      if (!rows.length) {
        backoff = 0
        return
      }
      const target = url()
      if (!target) return
      let res
      try {
        res = await post(target, s, rows.map((r) => r.line))
      } catch {
        retryLater()
        return
      }
      if (res.status === 404) {
        // no such route (a venue's own relay): nothing to send this page load
        disabled = true
        await db.lines.clear()
        return
      }
      if (res.status === 429 || res.status >= 500) {
        retryLater()
        return
      }
      await db.lines.bulkDelete(rows.map((r) => r.id))
      backoff = 0
      if (res.status === 401 || res.status === 403) return
    }
  }

  /** Sends what is queued now (one run at a time). */
  function flush() {
    if (disabled) return Promise.resolve()
    if (sendTimer) {
      clearTimer(sendTimer)
      sendTimer = null
    }
    sending ??= sendQueued()
      .catch(() => { retryLater() })
      .finally(() => {
        sending = null
        if (!disabled) scheduleSend()
      })
    return sending
  }

  /** Page hide: the newest lines in memory by keepalive, then everything into the queue. */
  function hide() {
    if (disabled) return
    const s = session()
    const target = url()
    if (s && target && memory.length) {
      const lines = []
      let bytes = 2
      for (let i = memory.length - 1; i >= 0; i--) {
        const r = memory[i]
        if (r.account !== s.id) continue
        bytes += r.line.length + 3
        if (bytes > HIDE_MAX_BYTES) break
        lines.unshift(r.line)
      }
      if (lines.length) {
        try { void post(target, s, lines, { keepalive: true }).catch(() => {}) } catch { /* the page is going */ }
      }
    }
    void persist().catch(() => {})
  }

  return {
    add,
    flush,
    hide,
    /** Lines waiting (memory and queue). */
    pending: async () => memory.length + (await db.lines.count().catch(() => 0)),
    /** A session ended: nothing of it is sent under the next one. */
    async discard() {
      memory = []
      await db.lines.clear().catch(() => {})
    },
    close() {
      if (persistTimer) clearTimer(persistTimer)
      if (sendTimer) clearTimer(sendTimer)
      persistTimer = null
      sendTimer = null
      disabled = true
      db.close()
    }
  }
}
