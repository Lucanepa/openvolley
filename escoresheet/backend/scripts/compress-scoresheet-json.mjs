#!/usr/bin/env node
/**
 * Gzip the scoresheet JSON files stored before the backend did it on upload
 * (lib/storage.js: JSON of the scoresheets bucket is gzipped at rest and
 * unpacked on every read, so old plain files and new gzipped ones both work;
 * this only frees the space, about 16x on a match record).
 *
 * Dry run unless --apply: counts the plain .json files and what gzip would
 * save. --apply rewrites each one in place: gzip, check that it unpacks to
 * the same bytes (a file that does not is left as it was), write a temp file
 * beside it, fsync, rename over the original (atomic), keep its mode and
 * times (the listing's created_at comes from them). Files that would not get
 * smaller, symlinks and dot-folders (.owners, .tmp) are skipped. PDFs are not
 * touched: their SHA-256 is recorded in match_scoresheets.
 *
 * Usage (in the backend container, STORAGE_ROOT / STORAGE_DIR = the storage
 * root, default /data/storage; from the production folder of the compose file):
 *   docker compose exec ov-backend node scripts/compress-scoresheet-json.mjs           # dry run
 *   docker compose exec ov-backend node scripts/compress-scoresheet-json.mjs --apply   # rewrite
 *
 * Exit codes: 0 done, 1 error, 2 usage.
 */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'

const USAGE = 'Usage: node scripts/compress-scoresheet-json.mjs [--apply]\nStorage root from STORAGE_ROOT / STORAGE_DIR (default /data/storage), the backend\'s.'

export async function compressScoresheetJson(root, { apply = false, log = console.log } = {}) {
  const totals = { files: 0, before: 0, after: 0, skipped: 0 }
  async function walk(dir) {
    for (const d of await fsp.readdir(dir, { withFileTypes: true })) {
      if (d.name.startsWith('.')) continue
      const full = path.join(dir, d.name)
      if (d.isDirectory()) await walk(full)
      else if (d.isFile() && d.name.toLowerCase().endsWith('.json')) await one(full)
    }
  }
  async function one(full) {
    const plain = await fsp.readFile(full)
    if (plain[0] === 0x1f && plain[1] === 0x8b) return // already gzipped
    const z = zlib.gzipSync(plain)
    if (z.length >= plain.length || !zlib.gunzipSync(z).equals(plain)) { totals.skipped++; return }
    totals.files++
    totals.before += plain.length
    totals.after += z.length
    if (!apply) return
    const st = await fsp.stat(full)
    const tmp = path.join(path.dirname(full), `.${crypto.randomUUID()}.part`)
    try {
      const fh = await fsp.open(tmp, 'wx', st.mode & 0o777)
      try { await fh.writeFile(z); await fh.sync() } finally { await fh.close() }
      await fsp.utimes(tmp, st.atime, st.mtime)
      await fsp.rename(tmp, full)
    } finally {
      await fsp.rm(tmp, { force: true }).catch(() => {})
    }
  }
  await walk(path.join(root, 'scoresheets'))
  const mb = (n) => (n / 1048576).toFixed(1)
  log(`${apply ? 'compressed' : 'would compress'} ${totals.files} JSON files: ${mb(totals.before)} MB -> ${mb(totals.after)} MB (${totals.skipped} skipped)`)
  return totals
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2)
  if (args.some((a) => a !== '--apply')) { console.error(USAGE); process.exit(2) }
  const root = process.env.STORAGE_ROOT || process.env.STORAGE_DIR || '/data/storage'
  compressScoresheetJson(root, { apply: args.includes('--apply') }).catch((e) => { console.error(e); process.exit(1) })
}
