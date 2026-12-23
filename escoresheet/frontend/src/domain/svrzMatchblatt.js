/**
 * SVRZ's paper «Matchblatt E-Scoring» (test operation from January 2027): a
 * one-pager kept in parallel to the app in regional championship and Züri Cup
 * games of SVRZ, signed by hand and kept by the 1st referee. The app fills
 * the header and the names; results, remarks and signatures stay for the pen.
 *
 * The form is SVRZ's own page with form fields added
 * (scripts/make-svrz-matchblatt.mjs), so any PDF editor can fill it too.
 * pdf-lib and the form are loaded only when someone asks for the sheet.
 */

/** The schedule region whose games have the sheet (svrz_games.region). */
export const SVRZ_REGION = 'SVRZ'
const ZUERI_CUP = /^z(ü|ue|u)ri[\s-]?cup$/i

/**
 * SVRZ asks for the sheet in its regional championship and the Züri Cup only
 * (not the national leagues, not the Swiss cup).
 * @param {{ region?: string, championshipType?: string, type1?: string, league?: string }} game
 */
export function hasSvrzMatchblatt(game) {
  if (!game || String(game.region || '').trim().toUpperCase() !== SVRZ_REGION) return false
  if (String(game.championshipType || '').toLowerCase() !== 'regional') return false
  const type = String(game.type1 || '').toLowerCase()
  return type === 'championship' || (type === 'cup' && ZUERI_CUP.test(String(game.league || '').trim()))
}

const name = (first, last) => [first, last].map((x) => String(x ?? '').trim()).filter(Boolean).join(' ')

/** 'YYYY-MM-DD' (Match setup) or 'DD/MM/YYYY' (schedule) -> 'DD.MM.YYYY'; anything else as it is. */
export function swissDate(date) {
  const d = String(date || '')
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(d)
  if (iso) return `${iso[3]}.${iso[2]}.${iso[1]}`
  const dmy = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(d.trim())
  return dmy ? `${dmy[1].padStart(2, '0')}.${dmy[2].padStart(2, '0')}.${dmy[3]}` : d
}

const captainOf = (roster) => {
  const c = (Array.isArray(roster) ? roster : []).find((p) => p?.isCaptain || p?.is_captain || p?.captain)
  return c ? name(c.firstName ?? c.first_name, c.lastName ?? c.last_name) : ''
}

/**
 * The sheet's values from a match (Match setup's fields) or a schedule game
 * ({ league, date, time, gameN, type1, championshipType, type2, home, away,
 * hall, city, homeRoster?, awayRoster?, scorer?, ref1?, ref2? }).
 */
export function matchblattValues(g) {
  return {
    liga: g.league || '',
    datum: swissDate(g.date),
    zeit: String(g.time || '').slice(0, 5),
    spielNr: String(g.gameN ?? ''),
    cup: String(g.type1 || '').toLowerCase() === 'cup',
    national: String(g.championshipType || '').toLowerCase() === 'national',
    // unknown gender: no circle ticked rather than a wrong one
    gender: ['women', 'men'].includes(g.type2) ? g.type2 : '',
    heim: g.home || '',
    gast: g.away || '',
    halleOrt: [g.hall, g.city].map((x) => String(x || '').trim()).filter(Boolean).join(', '),
    schreiber: g.scorer || '',
    captainHeim: g.captainHome ?? captainOf(g.homeRoster),
    captainGast: g.captainAway ?? captainOf(g.awayRoster),
    sr1: g.ref1 || '',
    sr2: g.ref2 || ''
  }
}

export { name as personName }

/**
 * The sheet's values from a game of the Manager's lists (My Teams, Official
 * Games: the svrz_games columns), or null when the game has no SVRZ sheet.
 */
export function scheduleMatchblatt(g, { captainHome = '', captainAway = '' } = {}) {
  if (!hasSvrzMatchblatt({ region: g?.region, championshipType: g?.championship_type, type1: g?.match_type, league: g?.league })) return null
  return matchblattValues({
    league: g.league, date: g.date, time: g.time, gameN: g.game_number,
    type1: g.match_type, championshipType: g.championship_type, type2: g.gender,
    home: g.team_home, away: g.team_away, hall: g.hall, city: g.city,
    captainHome, captainAway, ref1: g.referees?.[0] || '', ref2: g.referees?.[1] || ''
  })
}

/** The names the dialog lets you change, in the form's order. */
export const MATCHBLATT_NAME_FIELDS = ['schreiber', 'captainHeim', 'captainGast', 'sr1', 'sr2']

/** A cross in the printed «O» (pdf-lib's default draws a box around a tick). */
export function crossAppearance(lib) {
  const { pushGraphicsState, popGraphicsState, setLineWidth, setStrokingRgbColor, moveTo, lineTo, stroke, setLineCap, LineCapStyle } = lib
  const cross = (w, h) => [
    pushGraphicsState(), setLineWidth(1.3), setLineCap(LineCapStyle.Round), setStrokingRgbColor(0, 0, 0),
    moveTo(w * 0.2, h * 0.2), lineTo(w * 0.8, h * 0.8), moveTo(w * 0.2, h * 0.8), lineTo(w * 0.8, h * 0.2), stroke(),
    popGraphicsState()
  ]
  return (_field, widget) => {
    const { width, height } = widget.getRectangle()
    return { normal: { on: cross(width, height), off: [] } }
  }
}

/**
 * The filled sheet as PDF bytes. `template`: the fillable form's bytes
 * (default: the one bundled with the app). Fields stay editable.
 */
export async function fillSvrzMatchblatt(values, { template } = {}) {
  const lib = await import('pdf-lib')
  const bytes = template ?? await loadTemplate()
  const doc = await lib.PDFDocument.load(bytes)
  const form = doc.getForm()
  const text = {
    liga: values.liga, datum: values.datum, zeit: values.zeit, spiel_nr: values.spielNr,
    mannschaft_heim: values.heim, mannschaft_gast: values.gast, halle_ort: values.halleOrt,
    heim: values.heim, gast: values.gast,
    schreiber: values.schreiber, captain_heim: values.captainHeim, captain_gast: values.captainGast,
    sr1: values.sr1, sr2: values.sr2
  }
  const font = await doc.embedFont(lib.StandardFonts.Helvetica)
  for (const [field, value] of Object.entries(text)) {
    const f = form.getTextField(field)
    const v = printable(font, value)
    f.setFontSize(fittingSize(font, v, f))
    f.setText(v)
  }
  const ticked = {
    meisterschaft: !values.cup, cup: !!values.cup,
    national: !!values.national, regional: !values.national,
    frauen: values.gender === 'women', maenner: values.gender === 'men'
  }
  const cross = crossAppearance(lib)
  for (const [field, on] of Object.entries(ticked)) {
    const box = form.getCheckBox(field)
    if (on) box.check(); else box.uncheck()
    box.updateAppearances(cross)
  }
  form.updateFieldAppearances(font)
  return doc.save()
}

/**
 * The field's size from the form (its /DA), smaller when the value is too
 * long for the box (2 pt padding each side, never under 6 pt).
 */
export function fittingSize(font, value, field) {
  const size = Number(/([\d.]+)\s+Tf/.exec(field.acroField.getDefaultAppearance() || '')?.[1]) || 10
  const width = field.acroField.getWidgets()[0].getRectangle().width - 4
  const at1 = font.widthOfTextAtSize(value, 1)
  return at1 > 0 ? Math.max(6, Math.min(size, Math.floor((width / at1) * 10) / 10)) : size
}

/**
 * The form's font is Helvetica (WinAnsi): ä, é, ç print, ć or ł would throw.
 * Those lose their accent (ć -> c), anything else becomes '?'.
 */
export function printable(font, value) {
  let out = ''
  for (const ch of String(value ?? '')) {
    for (const c of [ch, ch.normalize('NFD').replace(/[\u0300-\u036f]/g, ''), ch === 'ł' ? 'l' : ch === 'Ł' ? 'L' : '?']) {
      try { if (c) { font.encodeText(c); out += c; break } } catch { /* next */ }
    }
  }
  return out
}

async function loadTemplate() {
  // a data URL inside a lazy chunk: precached with the app, so it works offline
  const { default: url } = await import('../assets/svrz/matchblatt-e-scoring.pdf?inline')
  return Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0))
}

/** «Matchblatt_E-Scoring_<game>.pdf» */
export function matchblattFilename(values) {
  const n = String(values.spielNr || '').replace(/[^\w-]+/g, '')
  return `Matchblatt_E-Scoring${n ? `_${n}` : ''}.pdf`
}
