#!/usr/bin/env node
/**
 * Watch and score: a Swiss Volley eScoresheet PDF to OpenVolley's own match
 * data (the "Download match data" / Restore match file).
 *
 *   node scripts/swiss-sheet.mjs <sheet.pdf> [--out <dir>] [--public <dir>]
 *
 * --out     writes <id>.sheet.json (WITH names: keep it on this machine),
 *           <id>.match.json (OpenVolley match data, names replaced by
 *           "Player <no.>" and roles) and prints the sheet's own checks.
 * --public  writes <id>.json, the sheet without names (anonymizeSheet), the
 *           only form that may be committed or published.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { parseSheet, anonymizeSheet, checkSheet } from '../src/domain/swissSheet.js'
import { sheetToMatchData } from '../src/domain/swissSheetMatch.js'

/** The page's words (split from pdfjs text runs) and curved paths, y down from the top. */
export async function readPdf (file) {
  const doc = await getDocument({ data: new Uint8Array(readFileSync(file)), verbosity: 0 }).promise
  const page = await doc.getPage(1)
  const H = page.view[3]
  const words = []
  for (const it of (await page.getTextContent()).items) {
    if (!it.str || !it.str.trim()) continue
    const [, , , size, x, y] = it.transform
    const per = it.width / it.str.length
    let i = 0
    // shortcut: a run's words get positions by character count (the sheet's font is near-monospaced for digits)
    for (const part of it.str.split(/(\s+)/)) {
      if (part.trim()) words.push({ x: x + i * per, y: H - y, w: part.length * per, h: size, t: part })
      i += part.length
    }
  }
  const paths = []
  const ops = await page.getOperatorList()
  ops.fnArray.forEach((fn, k) => {
    if (fn !== OPS.constructPath) return
    const [, [data], box] = ops.argsArray[k]
    const d = Array.from(data || [])
    let curve = false
    for (let j = 0; j < d.length;) {
      const c = d[j]
      if (c === 2) { curve = true; j += 7 } else if (c === 0 || c === 1) j += 3; else if (c === 3) j += 5; else j += 1
    }
    if (!curve || !box) return
    const b = Array.from(box)
    paths.push({ x: b[0], y: H - b[3], w: b[2] - b[0], h: b[3] - b[1] })
  })
  return { words, paths }
}

async function main () {
  const args = process.argv.slice(2)
  const file = args.find(a => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--'))
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null }
  if (!file) {
    console.error('usage: swiss-sheet.mjs <sheet.pdf> [--out <dir>] [--public <dir>]')
    process.exit(2)
  }
  const { words, paths } = await readPdf(file)
  const sheet = parseSheet(words, paths)
  const id = sheet.gameId || basename(file, '.pdf')
  const problems = checkSheet(sheet)
  const out = opt('--out')
  if (out) {
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, `${id}.sheet.json`), JSON.stringify(sheet, null, 1))
    writeFileSync(join(out, `${id}.match.json`), JSON.stringify(sheetToMatchData(anonymizeSheet(sheet)), null, 1))
  }
  const pub = opt('--public')
  if (pub) {
    mkdirSync(pub, { recursive: true })
    writeFileSync(join(pub, `${id}.json`), JSON.stringify(anonymizeSheet(sheet)) + '\n')
  }
  const res = sheet.results?.sets?.map(r => `${r.A.P}:${r.B.P}`).join(' ')
  console.log(`${id}: ${sheet.sets.length} sets (${res}), ${problems.length ? problems.length + ' problem(s)' : 'all checks pass'}`)
  for (const p of problems) console.log('  - ' + p)
  if (problems.length) process.exitCode = 1
}

if (import.meta.url === `file://${process.argv[1]}`) main()
