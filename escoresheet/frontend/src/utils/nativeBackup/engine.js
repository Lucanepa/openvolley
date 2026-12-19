/**
 * Native auto-backup engine: writes one backup file per scoring event.
 *
 * notify(matchId) is called after every committed write of the match (event,
 * set, match row, players). It never blocks the caller: the work runs in the
 * background, one match backup at a time.
 *
 *  - Quiet window: a backup starts only once the match has had no write for
 *    quietMs (re-armed by every notify), and at the latest maxWaitMs after the
 *    first one. A point is several writes (event, its snapshot, the set score)
 *    that can be spread over more than 100 ms on a slow tablet: they make ONE
 *    file of the finished state, never a half-written one.
 *  - Then it waits for an idle moment (requestIdleCallback) before reading
 *    IndexedDB and serializing, so the scorer's next tap goes first.
 *  - A state equal to the last one written (ignoring heartbeats, sessions and
 *    sync stamps) is skipped.
 *  - So is a match skipMatch(match) names (index.js: a copy another device
 *    went on with, matchReopen.isContinuedElsewhere), read from the state
 *    the file would hold. backupNow, the scorer's own "Back up now", still
 *    writes it.
 *  - The file is encrypted with the match's game PIN and referee PIN
 *    (utils/backupCrypto: either one opens it; the key of each PIN is derived
 *    once per match and session, in a worker); a match with neither (test
 *    matches) is written plain. Coalescing compares the plain state. The
 *    first notify of a match derives its PIN keys at once (warm, from
 *    readMatch), so its first file, maybe the last before the app quits,
 *    does not wait for them.
 *  - Rotation of older backups runs once per session, in small chunks on
 *    idle: at app start (cleanup(), nativeBackup startNativeFileHousekeeping)
 *    or after the first file of the session is written, whichever is first.
 *
 * Errors are logged and reported as status, never thrown or alerted.
 */

import {
  DEFAULT_IDLE_AFTER_HOURS,
  DEFAULT_IDLE_KEEP,
  DEFAULT_MAX_AGE_DAYS,
  DEFAULT_MAX_BYTES_PER_MATCH,
  DEFAULT_MAX_PER_MATCH,
  eventFileName,
  isEventFile,
  latestEventSeq,
  matchFolderName,
  planMatchRotation
} from './rotation'
import { redactMatch, stableMatch, SECRETS_REMOVED } from './redact'
import { emitActivity } from '../activity/bus'
import { createBackupSealer } from '../backupCrypto/sealer'

const REMOVE_CHUNK = 20

/**
 * The file text and the coalescing key of a backup, each top-level part
 * serialized once (the events are the bulk of it). The file has the
 * exportMatchData/downloadMatchBackup format without the match PINs, with
 * `secretsRemoved` and `lastUpdated` added (the sealer encrypts it when the
 * match has a PIN). The key leaves out lastUpdated and the match's
 * bookkeeping fields.
 */
export function serializeBackup(data) {
  const parts = []
  const keyParts = []
  for (const [k, v] of Object.entries(data || {})) {
    if (k === 'lastUpdated' || k === SECRETS_REMOVED) continue
    const value = k === 'match' ? redactMatch(v) : v
    const json = JSON.stringify(value)
    if (json === undefined) continue
    const prop = `${JSON.stringify(k)}:${json}`
    parts.push(prop)
    keyParts.push(k === 'match' ? `${JSON.stringify(k)}:${JSON.stringify(stableMatch(value))}` : prop)
  }
  return {
    key: `{${keyParts.join(',')}}`,
    build: (iso) => `{${[...parts, `"${SECRETS_REMOVED}":true`, `"lastUpdated":${JSON.stringify(iso)}`].join(',')}}`
  }
}

const defaultIdle = (fn) => {
  if (typeof globalThis.requestIdleCallback === 'function') {
    globalThis.requestIdleCallback(() => fn(), { timeout: 1000 })
  } else {
    setTimeout(fn, 0)
  }
}

export function createNativeBackupEngine({
  store,
  exportMatch,
  now = () => new Date(),
  clock = () => Date.now(),
  quietMs,
  settleMs, // older name of quietMs
  maxWaitMs = 1500,
  idle = defaultIdle,
  maxPerMatch = DEFAULT_MAX_PER_MATCH,
  maxAgeDays = DEFAULT_MAX_AGE_DAYS,
  maxBytesPerMatch = DEFAULT_MAX_BYTES_PER_MATCH,
  idleKeep = DEFAULT_IDLE_KEEP,
  idleAfterHours = DEFAULT_IDLE_AFTER_HOURS,
  skipMatch = () => false,
  // (matchId) -> the match row with its PINs, read cheaply (warm); none: no warm
  readMatch = null,
  // { seal(matchId, data, plainText, lastUpdated) -> { text, encrypted }, warm(matchId, match) } (backupCrypto)
  sealer = createBackupSealer(),
  // (matchId, { dir, name, at }) after each file is written: the USB stick copy. Never awaited, never throws into the engine.
  onWritten = null,
  log = console
}) {
  const quiet = quietMs ?? settleMs ?? 150
  const rotation = { maxPerMatch, maxAgeDays, maxBytesPerMatch, idleKeep, idleAfterHours }
  const pending = new Map() // matchId -> { force }
  const lastKey = new Map() // matchId -> coalescing key of the last file written
  const known = new Map() // matchDir -> [{ name, size }] event files on disk
  const writtenDirs = new Set() // folders this session writes (rotated after each write)
  const plainNoted = new Set() // matches whose files are plain (no PIN), logged once
  const warmed = new Map() // matchId -> warm(): its PIN keys derived ahead of its first file
  const lastWritten = new Map() // matchId -> { dir, name, at } of its newest file this session
  const listeners = new Set()
  let running = null
  let timer = null
  let batchStart = null // clock() of the first notify not yet picked up
  let lastStamp = 0
  let cleanup = null // the session's rotation of older folders (started after the first write)
  let settled = null
  let resolveSettled = null

  let status = { folder: null, lastBackup: null, lastFile: null, error: null, count: 0 }
  const setStatus = (patch) => {
    status = { ...status, ...patch }
    for (const l of listeners) {
      try { l(status) } catch { /* listener errors never reach the engine */ }
    }
  }

  const idleMoment = () => new Promise(resolve => {
    try { idle(resolve) } catch { resolve() }
  })
  // The backups' idle moment: none while hurried (flush({ writesOnly })), also
  // for one already waited for. A hidden Android WebView often gets its idle
  // callback only at the 1000 ms timeout.
  let hurry = false
  const idleWaits = new Set()
  const nextIdle = () => new Promise(resolve => {
    if (hurry) return resolve()
    const done = () => {
      idleWaits.delete(done)
      resolve()
    }
    idleWaits.add(done)
    try { idle(done) } catch { done() }
  })

  function busy() {
    if (!settled) settled = new Promise(r => { resolveSettled = r })
  }
  let writeWaiters = [] // backupNow callers: resolved once the queued files are written
  function maybeSettled() {
    if (timer || running || pending.size) return
    hurry = false
    for (const resolve of writeWaiters.splice(0)) resolve()
    if (cleanup && !cleanup.done) return
    const r = resolveSettled
    settled = null
    resolveSettled = null
    r?.()
  }

  function addKnown(dir, files) {
    const byName = new Map((known.get(dir) || []).map(f => [f.name, f]))
    for (const f of files) if (isEventFile(f.name) && !byName.has(f.name)) byName.set(f.name, f)
    known.set(dir, [...byName.values()])
  }
  function dropKnown(dir, names) {
    const gone = new Set(names)
    known.set(dir, (known.get(dir) || []).filter(f => !gone.has(f.name)))
  }

  async function removeInChunks(dir, names) {
    for (let i = 0; i < names.length; i += REMOVE_CHUNK) {
      await store.remove(dir, names.slice(i, i + REMOVE_CHUNK))
      if (i + REMOVE_CHUNK < names.length) await idleMoment()
    }
  }

  // Once per session, at app start or after the first file is written: list every folder,
  // rotate the ones this session does not write (age, count, size, idle
  // thinning) and learn the files already in the ones it does. Always on
  // idle moments, also while the backups are hurried: it never competes with
  // the last file for the disk.
  function startCleanup() {
    if (cleanup) return
    const job = { done: false }
    cleanup = job
    job.promise = (async () => {
      await idleMoment()
      try {
        const dirs = await store.list()
        let removed = 0
        for (const d of dirs) {
          const files = (d.files || []).map(f => (typeof f === 'string' ? { name: f, size: 0 } : { name: f.name, size: f.size || 0 }))
          addKnown(d.dir, files)
          if (writtenDirs.has(d.dir)) continue // rotated by its next backup
          const names = planMatchRotation(known.get(d.dir), { now: now().getTime(), ...rotation })
          if (!names.length) continue
          dropKnown(d.dir, names)
          await idleMoment()
          await removeInChunks(d.dir, names)
          removed += names.length
        }
        if (removed) log.info?.(`[NativeBackup] rotation removed ${removed} old backup file(s)`)
      } catch (e) {
        log.warn?.('[NativeBackup] rotation skipped:', e?.message || e)
      } finally {
        job.done = true
        maybeSettled()
      }
    })()
  }

  // The match's PIN keys, derived now (in the KDF worker), not on its first
  // file's path. Writes nothing; a copy skipMatch names gets no keys.
  function warm(matchId) {
    if (!readMatch || typeof sealer.warm !== 'function') return Promise.resolve(false)
    if (!warmed.has(matchId)) {
      warmed.set(matchId, (async () => {
        const match = await readMatch(matchId)
        if (!match || skipMatch(match)) return false
        return sealer.warm(matchId, match)
      })().catch((e) => {
        log.warn?.('[NativeBackup] could not prepare the encryption:', e?.message || e)
        return false
      }))
    }
    return warmed.get(matchId)
  }

  function nextStamp() {
    // strictly increasing, so two backups in the same millisecond never collide
    const t = Math.max(now().getTime(), lastStamp + 1)
    lastStamp = t
    return new Date(t)
  }

  async function backupOnce(matchId, { force = false } = {}) {
    let data
    try {
      data = await exportMatch(matchId)
    } catch (e) {
      // The match left this device while its backup waited (approved and
      // cleared, or deleted): nothing to back up, not an error (22.11.2026,
      // backup.error "Match not found" in the same second as match.local_remove)
      if (readMatch && !(await Promise.resolve(readMatch(matchId)).catch(() => null))) return null
      throw e
    }
    if (!data?.match) return null
    if (!force && skipMatch(data.match)) return null
    const { key, build } = serializeBackup(data)
    if (!force && lastKey.get(matchId) === key) return null // same scoring state: coalesced

    const stamp = nextStamp()
    const dir = matchFolderName(data.match, matchId)
    const name = eventFileName(stamp, latestEventSeq(data))
    const iso = stamp.toISOString()
    // Read with the match's PINs (data), written without them (build)
    const { text, encrypted } = await sealer.seal(matchId, data, build(iso), iso)
    if (!encrypted && !plainNoted.has(matchId)) {
      plainNoted.add(matchId)
      log.info?.(`[NativeBackup] ${dir} has no game PIN and no referee PIN: its backups are not encrypted`)
    }
    const result = await store.write(dir, name, text, { latest: true })
    if (result?.warning) log.warn?.('[NativeBackup]', result.warning)
    lastKey.set(matchId, key)
    lastWritten.set(matchId, { dir, name, at: stamp })
    if (onWritten) {
      try { Promise.resolve(onWritten(matchId, { dir, name, at: stamp })).catch(() => {}) } catch { /* a hook never breaks a backup */ }
    }
    writtenDirs.add(dir)
    addKnown(dir, [{ name, size: text.length }])

    const doomed = planMatchRotation(known.get(dir), { now: stamp.getTime(), ...rotation })
    if (doomed.length) {
      dropKnown(dir, doomed)
      try {
        await store.remove(dir, doomed)
      } catch (e) {
        log.warn?.('[NativeBackup] could not delete old backups:', e?.message || e)
      }
    }
    startCleanup()
    return { dir, name, at: stamp }
  }

  // The matches queued when the quiet window ended; writes that land while
  // they are exported start a new quiet window (start().finally).
  async function drain() {
    const batch = [...pending]
    pending.clear()
    for (const [matchId, opts] of batch) {
      try {
        const written = await backupOnce(matchId, opts)
        if (written) {
          let folder = status.folder
          if (!folder) {
            try { folder = (await store.info())?.folder || null } catch { /* label only */ }
          }
          setStatus({ folder, lastBackup: written.at, lastFile: `${written.dir}/${written.name}`, error: null, count: status.count + 1 })
        }
      } catch (e) {
        log.error?.('[NativeBackup] backup failed:', e)
        emitActivity('backup.error', { message: e?.message || String(e) }, { level: 'error', matchId })
        setStatus({ error: e?.message || String(e) })
      }
    }
  }

  function start() {
    timer = null
    if (running) return
    batchStart = null
    running = (async () => {
      await nextIdle() // the scorer's own work first (at once while hurried)
      await drain()
    })().finally(() => {
      running = null
      if (pending.size) schedule()
      else maybeSettled()
    })
  }

  // (Re)arm the quiet window; a backup already exporting picks the next
  // notify up when it ends. Hurried: no quiet window, not even a 0 ms timer
  // (a hidden page's timers can be held back by a second).
  function schedule() {
    if (running) return
    if (timer) clearTimeout(timer)
    if (hurry) return start()
    const waited = batchStart == null ? 0 : clock() - batchStart
    timer = setTimeout(start, Math.max(0, Math.min(quiet, maxWaitMs - waited)))
  }

  return {
    /** A write of this match was committed: back it up (in the background). */
    notify(matchId, { force = false } = {}) {
      if (matchId == null) return
      warm(matchId)
      busy()
      if (batchStart == null) batchStart = clock()
      const prev = pending.get(matchId)
      pending.set(matchId, { force: force || !!prev?.force })
      schedule()
    },
    /** Write a backup now, even when the state did not change. Resolves when written (not waiting for rotation). */
    async backupNow(matchId) {
      const written = new Promise(resolve => writeWaiters.push(resolve))
      this.notify(matchId, { force: true })
      await written
      return status
    },
    /**
     * Resolves once every queued backup is written and the rotation is done
     * (tests). writesOnly: once the queued backups are written, without
     * waiting for the rotation of older folders (the app quitting or, on
     * Android, going to the background: flushNativeBackups). Until then the
     * backups are hurried: the queued one starts at once, not at the end of
     * its quiet window or on an idle moment (also one already waited for),
     * and so does a write that lands while one is written. The app may be
     * gone by then.
     */
    async flush({ writesOnly = false } = {}) {
      if (!writesOnly) {
        while (settled) await settled
        return
      }
      if (!timer && !running && !pending.size) return
      const written = new Promise(resolve => writeWaiters.push(resolve))
      hurry = true
      for (const done of [...idleWaits]) done()
      if (timer) {
        clearTimeout(timer)
        start()
      }
      await written
    },
    /** Derives the match's PIN keys ahead of its first file (notify does, once per match). Resolves to true when it did. */
    warm,
    /**
     * The session's rotation of the backup folders, now (app start), without
     * waiting for a first file; once per session (the first file starts it
     * otherwise). Resolves when it is done; never throws.
     */
    cleanup() {
      startCleanup()
      return cleanup.promise
    },
    /**
     * A fresh backup of the match as it leaves the app's own folder (USB stick,
     * Documents export): sealed like the others, but without the readable header
     * (owner 19.12.2026: no file outside the app shows teams or scores before the
     * PIN). Resolves to the text.
     */
    async sealedForExport(matchId) {
      const data = await exportMatch(matchId)
      if (!data?.match) throw new Error('Match not found')
      const iso = now().toISOString()
      const { text } = await sealer.seal(matchId, data, serializeBackup(data).build(iso), iso, { hideReadable: true })
      return text
    },
    /**
     * sealedForExport written into the match's folder under a name of its own,
     * for a copy that reads a file of the app folder (the stick). Resolves to
     * { dir, name }; remove it with removeExportCopy once copied.
     */
    async writeExportCopy(matchId) {
      const data = await exportMatch(matchId)
      if (!data?.match) throw new Error('Match not found')
      const dir = matchFolderName(data.match, matchId)
      const name = `export-${Math.random().toString(36).slice(2, 10)}.json`
      await store.write(dir, name, await this.sealedForExport(matchId), { latest: false })
      return { dir, name }
    },
    /**
     * The match was deleted on this device (owner 19.12.2026): its backup files
     * in the app folder go too, so "Saved on this device" no longer lists it.
     * Files the user exported elsewhere (USB stick, Documents, downloads) stay.
     * Waits for a write in flight, so none lands after the removal. Never throws.
     * @param {object} match the match row as it was before the delete
     */
    async removeMatchBackups(match, matchId) {
      try {
        pending.delete(matchId)
        lastKey.delete(matchId)
        lastWritten.delete(matchId)
        warmed.delete(matchId)
        if (running) await Promise.resolve(running).catch(() => {})
        const dir = matchFolderName(match, matchId)
        known.delete(dir)
        writtenDirs.delete(dir)
        const found = (await store.list()).find(d => d.dir === dir)
        if (found?.files?.length) await store.remove(dir, found.files.map(f => f.name))
        return true
      } catch (e) {
        log.warn?.('[NativeBackup] could not remove the backups of a deleted match:', e?.message || e)
        return false
      }
    },
    /** Every match's backup files in the app folder (sign-out with "Remove this device's matches"). Never throws. */
    async removeAllBackups() {
      try {
        pending.clear(); lastKey.clear(); lastWritten.clear(); warmed.clear(); known.clear(); writtenDirs.clear()
        if (running) await Promise.resolve(running).catch(() => {})
        for (const d of await store.list()) {
          if (d.files?.length) await store.remove(d.dir, d.files.map(f => f.name))
        }
        return true
      } catch (e) {
        log.warn?.('[NativeBackup] could not remove the backups:', e?.message || e)
        return false
      }
    },
    async removeExportCopy({ dir, name }) {
      try { await store.remove(dir, [name]) } catch { /* an unknown file is never rotated */ }
    },
    getStatus: () => status,
    /** The newest file this session wrote for the match: { dir, name, at } | null (the USB stick copy). */
    lastWrittenOf: (matchId) => lastWritten.get(matchId) || null,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    /** Resolve the folder label without writing anything (Options UI). */
    async loadFolder() {
      try {
        const folder = (await store.info())?.folder || null
        if (folder !== status.folder) setStatus({ folder })
        return folder
      } catch (e) {
        setStatus({ error: e?.message || String(e) })
        return null
      }
    },
    store
  }
}
