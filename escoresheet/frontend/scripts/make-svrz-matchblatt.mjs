#!/usr/bin/env node
/**
 * Turns SVRZ's flat «Matchblatt E-Scoring» (A4, made from Excel, no form
 * fields) into the fillable PDF the app fills: src/assets/svrz/matchblatt-e-scoring.pdf.
 * The page stays SVRZ's own; only form fields are added on top.
 *
 *   node scripts/make-svrz-matchblatt.mjs <SVRZ's Matchblatt_E-Scoring.pdf>
 *
 * When SVRZ changes the form: run this on their new file, render it
 * (pdftoppm -r 100) and move the boxes below if the lines moved.
 * Boxes are in points from the TOP left (pdftotext -bbox units).
 */
import { readFile, writeFile } from 'node:fs/promises'
import * as lib from 'pdf-lib'
import { crossAppearance } from '../src/domain/svrzMatchblatt.js'

const { PDFDocument, StandardFonts } = lib

const OUT = new URL('../src/assets/svrz/matchblatt-e-scoring.pdf', import.meta.url)

// [name, x0, top, x1, bottom, fontSize]: the app shrinks a value too long for its box (domain/svrzMatchblatt.js)
const TEXT = [
  ['liga', 60, 160, 143, 175, 11],
  ['datum', 200, 160, 278, 175, 11],
  ['zeit', 318, 160, 383, 175, 11],
  ['spiel_nr', 456, 160, 571, 175, 11],
  ['mannschaft_heim', 122, 212, 318, 226, 11],
  ['mannschaft_gast', 334, 212, 571, 226, 11],
  ['halle_ort', 96, 236, 571, 250, 11],
  ['heim', 84, 265, 287, 290, 12],
  ['gast', 366, 265, 570, 290, 12],
  ['schreiber', 125, 362, 236, 386, 10],
  ['captain_heim', 125, 388, 236, 412, 10],
  ['captain_gast', 125, 414, 236, 437, 10],
  ['sr1', 125, 439, 236, 463, 10],
  ['sr2', 125, 465, 236, 489, 10],
  ...[1, 2, 3, 4, 5].flatMap((n, i) => {
    const top = [362, 388, 414, 439, 465][i]
    return [[`satz${n}_heim`, 417, top, 465, top + 24, 12], [`satz${n}_gast`, 469, top, 517, top + 24, 12], [`satz${n}_dauer`, 521, top, 570, top + 24, 12]]
  }),
  ['total_heim', 417, 492, 465, 517, 12],
  ['total_gast', 469, 492, 517, 517, 12],
  ['total_dauer', 521, 492, 570, 517, 12],
  // one field per printed line (the first two end at the Resultat table)
  ...[533, 546.5, 560, 574.5, 588, 602, 616, 630, 644.5, 658, 672.5].map((bottom, i) =>
    [`bemerkungen_${i + 1}`, 31, bottom - 13, i < 2 ? 352 : 571, bottom - 0.5, 10]),
  ['gewinner', 135, 692, 503, 712, 12],
  ['gewinner_saetze', 541, 692, 568, 712, 14]
]

// The printed «O» circles: [name, centre x, centre y]
const CHECK = [
  ['meisterschaft', 130.3, 194.2], ['cup', 182.5, 194.2],
  ['national', 297.3, 194.2], ['regional', 380.8, 194.2],
  ['frauen', 485.2, 194.2], ['maenner', 558.3, 194.2]
]

const src = process.argv[2]
if (!src) { console.error('usage: make-svrz-matchblatt.mjs <Matchblatt_E-Scoring.pdf>'); process.exit(1) }

const doc = await PDFDocument.load(await readFile(src))
const page = doc.getPage(0)
// SVRZ's page box does not start at 0,0 (Excel export): offset every box by it
const box = page.getMediaBox()
const X = (x) => box.x + x
const Y = (top) => box.y + box.height - top
const font = await doc.embedFont(StandardFonts.Helvetica)
const form = doc.getForm()

for (const [name, x0, top, x1, bottom, size] of TEXT) {
  const f = form.createTextField(name)
  f.addToPage(page, { x: X(x0), y: Y(bottom), width: x1 - x0, height: bottom - top, borderWidth: 0, borderColor: undefined, backgroundColor: undefined, font })
  f.setFontSize(size)
  // centred in its box (owner 18.12); the remark lines are running text, left
  if (!name.startsWith('bemerkungen')) f.setAlignment(lib.TextAlignment.Center)
}
const S = 9
const cross = crossAppearance(lib)
for (const [name, cx, cy] of CHECK) {
  const box = form.createCheckBox(name)
  box.addToPage(page, { x: X(cx - S / 2), y: Y(cy + S / 2), width: S, height: S, borderWidth: 0, borderColor: undefined, backgroundColor: undefined })
  box.updateAppearances(cross)
}
form.updateFieldAppearances(font)
doc.setTitle('Matchblatt E-Scoring (SVRZ)')
await writeFile(OUT, await doc.save())
console.log('wrote', OUT.pathname)
