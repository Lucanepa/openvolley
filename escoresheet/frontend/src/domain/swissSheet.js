/**
 * The Swiss Volley eScoresheet (one A4 page, "Printed by eScoresheet",
 * the FIVB-style sheet of the national leagues) read into plain data, and
 * the rally-by-rally order of a set rebuilt from its service rounds.
 * Watch and score (plan 18.12.2026): "translate their eScoresheet to our
 * eScoresheet" (domain/swissSheetMatch.js writes OpenVolley's match data).
 *
 * Input: the page's words and circles in PDF points, y down from the top
 * (scripts/swiss-sheet.mjs reads them with pdfjs):
 *   words   [{ x, y, w, h, t }]  x left, y baseline, h font size, t text
 *   circles [{ x, y, w, h }]     the drawn rings (captain, final point, ...)
 * The sheet's grid is found from its labels (the I..VI headers of each team
 * block), never from fixed page positions.
 *
 * Names: parseSheet keeps them (local use only); anonymizeSheet drops every
 * person's name (players, bench, officials) and the comments. Anything that
 * leaves the machine goes through anonymizeSheet first.
 *
 * Not on this sheet, so never read: libero replacements (their own form),
 * the improper-request marks (a filled ring), exceptional substitutions.
 */

const POS = ['I', 'II', 'III', 'IV', 'V', 'VI']
// Rows of a team block, baseline below the I..VI header (points)
const ROWS = { lineup: 8.5, subIn: 22.7, subAt: 34.1, subBack: 45.4, s1: 53.9, s2: 62.4, s3: 70.9, s4: 79.4 }
const SCORE_RE = /^(\d{1,2}):(\d{1,2})$/
const score = (t) => { const m = SCORE_RE.exec(t || ''); return m ? [Number(m[1]), Number(m[2])] : null }
const near = (a, b, tol) => Math.abs(a - b) <= tol
const cx = (w) => w.x + w.w / 2

// Words that read as one row (same baseline), left to right
const rowOf = (words, y, tol = 1.2) => words.filter(w => near(w.y, y, tol)).sort((a, b) => a.x - b.x)

/** Remove the duplicates pdfjs gives for text drawn twice (bold labels). */
export function dedupeWords (words) {
  const seen = new Set()
  return words.filter(w => {
    const k = `${w.t}|${Math.round(w.x)}|${Math.round(w.y)}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/**
 * The rings of the page, the captain's four quarter arcs merged into one.
 * @param {{x:number,y:number,w:number,h:number}[]} paths curved paths' boxes
 */
export function ringsOf (paths) {
  const full = paths.filter(p => p.w > 4 && p.w < 12 && near(p.w, p.h, 1.5))
  const arcs = paths.filter(p => p.w <= 4 && p.h <= 4)
  const groups = []
  for (const a of arcs) {
    const g = groups.find(g => near(g.cx, a.x, 12) && near(g.cy, a.y, 12))
    if (g) g.items.push(a)
    else groups.push({ cx: a.x, cy: a.y, items: [a] })
  }
  const merged = groups.filter(g => g.items.length >= 3).map(g => {
    const x0 = Math.min(...g.items.map(a => a.x))
    const y0 = Math.min(...g.items.map(a => a.y))
    const x1 = Math.max(...g.items.map(a => a.x + a.w))
    const y1 = Math.max(...g.items.map(a => a.y + a.h))
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
  })
  return [...full, ...merged]
}

// Is the word drawn inside a ring? (the ring's box around the word's middle)
const ringed = (w, rings) => rings.some(r => {
  const mx = cx(w)
  const my = w.y - w.h * 0.35
  return mx > r.x - 1 && mx < r.x + r.w + 1 && my > r.y - 1 && my < r.y + r.h + 1
})

/** The I..VI header rows: one per team block. */
function teamBlocks (words) {
  const blocks = []
  for (const one of words.filter(w => w.t === 'I' && w.h >= 6)) {
    const row = rowOf(words, one.y, 0.5).filter(w => w.x >= one.x - 1 && w.x < one.x + 130)
    const cols = []
    let last = one.x - 1
    for (const label of POS) {
      const hit = row.find(w => w.t === label && w.x > last && w.x < last + 30)
      if (!hit) break
      cols.push(hit)
      last = hit.x
    }
    if (cols.length !== 6) continue
    const points = row.find(w => w.t === 'Points' && w.x > cols[5].x && w.x < cols[5].x + 40)
    if (!points) continue
    blocks.push({ y0: one.y, cols: cols.map(cx), xL: one.x - 12, colEnd: cols[5].x + cols[5].w + 7, xR: points.x + points.w + 14 })
  }
  return blocks.sort((a, b) => a.y0 - b.y0 || a.xL - b.xL)
}

/** One team block's header and cells. */
function readBlock (words, b) {
  const header = words.filter(w => near(w.y, b.y0 - 11.3, 2) && w.x >= b.xL - 8 && w.x < b.xR)
    .sort((p, q) => p.x - q.x)
  const letter = header.find(w => (w.t === 'A' || w.t === 'B') && w.x < b.cols[0] + 2)
  const timeAfter = (label) => {
    const i = header.findIndex(w => w.t === label)
    return i >= 0 && /^\d{1,2}[.:]\d{2}$/.test(header[i + 1]?.t || '') ? header[i + 1].t.replace(':', '.') : null
  }
  const marker = [...header].reverse().find(w => (w.t === 'S' || w.t === 'R') && w.x > b.cols[3])
  const change = header.find(w => w.t === 'Change') ? header.map(w => score(w.t)).find(Boolean) || null : null

  const cells = {}
  const timeouts = []
  for (const w of words) {
    if (w.h < 5 || w.x < b.xL || w.x >= b.xR) continue
    const dy = w.y - b.y0
    if (dy < 4 || dy > 84) continue
    if (cx(w) < b.colEnd) {
      const col = b.cols.reduce((best, c, i) => (Math.abs(c - cx(w)) < Math.abs(b.cols[best] - cx(w)) ? i : best), 0)
      const row = Object.entries(ROWS).reduce((best, [k, v]) => (Math.abs(v - dy) < Math.abs(ROWS[best] - dy) ? k : best), 'lineup')
      ;(cells[`${row}.${col}`] ||= []).push(w)
    } else if (score(w.t) && dy > 60) {
      timeouts.push(w)
    }
  }
  const cell = (row, col) => (cells[`${row}.${col}`] || []).map(w => w.t).join(' ')
  const lineup = POS.map((_, i) => cell('lineup', i))
  const subs = []
  POS.forEach((_, i) => {
    const playerIn = cell('subIn', i)
    if (!playerIn) return
    subs.push({ pos: POS[i], in: Number(playerIn), at: score(cell('subAt', i)), back: score(cell('subBack', i)) })
  })
  const rounds = []
  for (const r of ['s1', 's2', 's3', 's4']) for (let i = 0; i < 6; i++) { const v = cell(r, i); if (v) rounds.push(v) }
  return {
    letter: letter?.t || null,
    start: timeAfter('Start:'),
    end: timeAfter('End:'),
    serve: marker?.t === 'S' ? true : (marker?.t === 'R' ? false : null),
    change,
    lineup: lineup.every(Boolean) ? lineup.map(Number) : null,
    subs,
    rounds,
    timeouts: timeouts.sort((p, q) => p.y - q.y).map(w => score(w.t))
  }
}

const sameSub = (a, b) => a.pos === b.pos && a.in === b.in && String(a.at) === String(b.at)

/** The sets: blocks paired left/right, the deciding set's third block merged into its first. */
function readSets (words) {
  const blocks = teamBlocks(words).map(b => ({ ...b, ...readBlock(words, b) }))
  const lines = []
  for (const b of blocks) {
    const line = lines.find(l => near(l[0].y0, b.y0, 3))
    if (line) line.push(b)
    else lines.push([b])
  }
  const sets = []
  for (const line of lines) {
    line.sort((a, b) => a.xL - b.xL)
    // a line of three is the deciding set: left team, right team, left team after the change
    const groups = line.length === 3 ? [[line[0], line[1], line[2]]] : [[line[0], line[1]], [line[2], line[3]]].filter(g => g[0] && g[1])
    for (const [left, right, after] of groups) {
      sets.push({ left, right, after: after || null })
    }
  }
  return sets.map((s, i) => {
    const index = i + 1
    const { left, right, after } = s
    if (!left.lineup || !right.lineup || !left.letter || !right.letter) return null
    const team = { [left.letter]: { ...left }, [right.letter]: { ...right } }
    if (after) {
      const L = team[left.letter]
      if (after.rounds.length > L.rounds.length) L.rounds = after.rounds
      for (const sub of after.subs) if (!L.subs.some(x => sameSub(x, sub))) L.subs.push(sub)
      for (const t of after.timeouts) if (!L.timeouts.some(x => String(x) === String(t))) L.timeouts.push(t)
      L.timeouts.sort((a, b) => a[0] + a[1] - b[0] - b[1])
    }
    const first = left.serve === true ? left.letter : (right.serve === true ? right.letter : (left.serve === false ? right.letter : left.letter))
    const out = {
      index,
      left: left.letter,
      first,
      start: left.start || right.start,
      end: right.end || left.end,
      change: after?.change || null
    }
    for (const L of ['A', 'B']) {
      const b = team[L]
      out[L] = { lineup: b.lineup, subs: b.subs, rounds: b.rounds, timeouts: b.timeouts }
    }
    return out
  }).filter(Boolean)
}

/** The roster columns (right of the page): players, liberos, bench. */
function readTeams (words, rings) {
  const nameHead = words.filter(w => w.t === 'Name' && words.some(o => o.t === 'player' && near(o.y, w.y, 1) && o.x > w.x && o.x < w.x + 50))
    .sort((a, b) => a.x - b.x)
  if (nameHead.length < 2) return null
  const headY = nameHead[0].y
  // the team letters sit in the row above the "Name of the player" heads
  const letterRow = words.filter(w => (w.t === 'A' || w.t === 'B') && w.y < headY && w.y > headY - 25 && w.x > nameHead[0].x - 30)
  const colX = nameHead.map(n => n.x - 12)
  const colOf = (x) => (x < colX[1] - 2 ? 0 : 1)
  const letters = [null, null]
  for (const l of letterRow) letters[colOf(l.x)] = l.t
  if (!letters[0]) letters[0] = letters[1] === 'A' ? 'B' : 'A'
  if (!letters[1]) letters[1] = letters[0] === 'A' ? 'B' : 'A'
  const liberoHead = words.find(w => w.t === 'LIBERO' && w.y > headY)
  const benchHead = words.find(w => (w.t === 'OFFICIALS' || w.t === 'OFFICIAL') && w.y > headY)
  const sigHead = words.find(w => w.t === 'SIGNATURES' && w.y > headY)
  const right = colX[0] - 8
  const inArea = (w, y0, y1) => w.x >= right && w.y > y0 + 2 && w.y < y1 - 2
  const lines = (y0, y1) => {
    const out = [[], []]
    const area = words.filter(w => inArea(w, y0, y1))
    const ys = [...new Set(area.map(w => Math.round(w.y * 2) / 2))].sort((a, b) => a - b)
    const used = new Set()
    for (const y of ys) {
      const row = area.filter(w => !used.has(w) && near(w.y, y, 1.5))
      row.forEach(w => used.add(w))
      for (const c of [0, 1]) {
        const ws = row.filter(w => colOf(w.x) === c).sort((a, b) => a.x - b.x)
        if (ws.length) out[c].push(ws)
      }
    }
    return out
  }
  const team = { A: { players: [], liberos: [], bench: [] }, B: { players: [], liberos: [], bench: [] } }
  const LIC = /^(LFP|NOT|Not-?|NOT-?)$/i
  const playerLines = lines(headY, liberoHead ? liberoHead.y : headY + 140)
  playerLines.forEach((rows, c) => {
    for (const ws of rows) {
      const no = ws.find(w => /^\d{1,2}$/.test(w.t))
      if (!no) continue
      // the licence column is set in a smaller font, its baseline a little higher
      const lic = words.find(w => LIC.test(w.t) && w.x > no.x + 60 && colOf(w.x) === c && near(w.y, no.y - 1.8, 1.5))
      const name = ws.filter(w => w !== no && w !== lic && w.x > no.x && !LIC.test(w.t)).map(w => w.t).join(' ')
      team[letters[c]].players.push({ no: Number(no.t), name, lic: lic ? lic.t.replace(/-$/, '').toUpperCase() : null, captain: ringed(no, rings) })
    }
  })
  if (liberoHead) {
    lines(liberoHead.y, benchHead ? benchHead.y - 10 : liberoHead.y + 40).forEach((rows, c) => {
      for (const ws of rows) {
        const tag = ws.find(w => /^L[12]?$/.test(w.t))
        const no = ws.find(w => /^\d{1,2}$/.test(w.t) && w.x > (tag?.x ?? -1))
        if (!tag || !no) continue
        const lic = ws.find(w => w.x > no.x + 60 && LIC.test(w.t))
        const name = ws.filter(w => w.x > no.x && w !== lic).map(w => w.t).join(' ')
        team[letters[c]].liberos.push({ no: Number(no.t), type: tag.t === 'L2' ? 'L2' : 'L1', name, lic: lic ? lic.t.replace(/-$/, '').toUpperCase() : null })
      }
    })
  }
  if (benchHead) {
    lines(benchHead.y, sigHead ? sigHead.y : benchHead.y + 80).forEach((rows, c) => {
      for (const ws of rows) {
        const role = ws[0]
        if (!/^(C|AC\d?|PH|M|D)$/.test(role.t)) continue
        team[letters[c]].bench.push({ role: role.t, name: ws.slice(1).map(w => w.t).join(' ') })
      }
    })
  }
  return team
}

/** Referees, scorers, line judges (names only kept locally). */
function readOfficials (words) {
  const head = words.find(w => w.t === 'Referees')
  if (!head) return []
  const labels = [['1°', '1st referee'], ['2°', '2nd referee'], ['Scorer', 'scorer'], ['Assistant', 'assistant scorer']]
  const out = []
  for (const [label, role] of labels) {
    const l = words.find(w => w.t === label && w.y > head.y && w.y < head.y + 60 && w.x > head.x - 5 && w.x < head.x + 40)
    if (!l) continue
    const row = rowOf(words, l.y + 2, 3).filter(w => w.x > l.x + 15 && w.x < head.x + 200)
    const country = row.find(w => /^([A-Z]{3}|---)$/.test(w.t) && w.x > head.x + 130)
    const name = row.filter(w => w !== country && w.x < head.x + 140).map(w => w.t).join(' ')
    if (name) out.push({ role, name, country: country && country.t !== '---' ? country.t : null })
  }
  return out
}

/** The SANCTIONS box: kind by column (W P E D), who, team, set, score. */
function readSanctions (words) {
  const head = words.find(w => w.t === 'SANCTIONS')
  if (!head) return []
  const hy = words.find(w => w.t === 'A/B' && w.y > head.y && w.y < head.y + 15)?.y
  if (hy == null) return []
  const cols = ['W', 'P', 'E', 'D'].map(k => [k, words.find(w => w.t === k && near(w.y, hy, 1) && w.x < 60)]).filter(([, w]) => w)
  const ab = words.find(w => w.t === 'A/B' && near(w.y, hy, 1))
  const set = words.find(w => w.t === 'Set' && near(w.y, hy, 1))
  const body = words.filter(w => w.y > hy + 3 && w.y < hy + 160 && w.x < (set?.x ?? 60) + 45)
  const out = []
  for (const team of body.filter(w => (w.t === 'A' || w.t === 'B') && near(w.x, ab.x, 4))) {
    const row = body.filter(w => near(w.y, team.y, 1.5))
    const who = row.filter(w => w.x < ab.x - 3).sort((a, b) => a.x - b.x)[0]
    if (!who) continue
    const kind = cols.reduce((best, c) => (Math.abs(c[1].x - who.x) < Math.abs(best[1].x - who.x) ? c : best))[0]
    const setNo = row.find(w => /^\d$/.test(w.t) && set && near(w.x, set.x, 6))
    const sc = body.map(w => score(w.t) && near(w.y, team.y - 1.8, 2.5) ? score(w.t) : null).find(Boolean)
    out.push({ kind, who: who.t, team: team.t, set: setNo ? Number(setNo.t) : null, score: sc })
  }
  return out
}

/** The RESULTS table: per set T S W P of both teams, duration. */
function readResults (words) {
  const head = words.find(w => w.t === 'RESULTS')
  if (!head) return null
  const hdr = words.find(w => w.t === 'Set' && w.y > head.y && w.y < head.y + 25 && near(w.x, head.x, 30))
  if (!hdr) return null
  const hrow = rowOf(words, hdr.y, 1)
  const left = hrow.filter(w => w.x < hdr.x && w.x > hdr.x - 60).map(w => w.x)
  const right = hrow.filter(w => w.x > hdr.x + 20 && w.x < hdr.x + 90 && w.t.length === 1).map(w => w.x)
  if (left.length < 4 || right.length < 4) return null
  const [lT, lS, lW, lP] = left.slice(-4)
  const [rP, rW, rS, rT] = right.slice(-4)
  const sets = []
  for (const s of words.filter(w => /^[1-5]$/.test(w.t) && near(w.x, hdr.x + 1, 4) && w.y > hdr.y + 3 && w.y < hdr.y + 60)) {
    const row = rowOf(words, s.y, 1.5)
    const at = (x) => { const w = row.filter(o => near(cx(o), x + 2, 5)).sort((a, b) => Math.abs(cx(a) - x - 2) - Math.abs(cx(b) - x - 2))[0]; return w ? Number(w.t) : null }
    const dur = row.find(w => /^'\d+$/.test(w.t))
    sets.push({ set: Number(s.t), A: { T: at(lT), S: at(lS), W: at(lW), P: at(lP) }, B: { T: at(rT), S: at(rS), W: at(rW), P: at(rP) }, minutes: dur ? Number(dur.t.slice(1)) : null })
  }
  return { sets: sets.sort((a, b) => a.set - b.set) }
}

/** Header: match number, date, time, city, hall, league, home and away. */
function readHeader (words) {
  const after = (label, max = 200) => {
    const l = words.find(w => w.t === label)
    if (!l) return null
    return rowOf(words, l.y, 1).filter(w => w.x > l.x + l.w && w.x < l.x + max).map(w => w.t)
  }
  const matchNo = words.find(w => w.t === 'no.' && words.some(o => o.t === 'Match' && near(o.y, w.y, 1)))
  const gameNo = matchNo ? rowOf(words, matchNo.y, 1).find(w => w.x > matchNo.x && /^\d{5,7}$/.test(w.t))?.t : null
  const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 }
  let date = null
  let time = null
  const dateWord = words.find(w => MONTHS[w.t] && w.y < 30)
  if (dateWord) {
    const row = rowOf(words, dateWord.y, 1)
    const i = row.indexOf(dateWord)
    const d = Number(row[i - 1]?.t)
    const y = Number(row[i + 1]?.t)
    if (d && y) date = `${y}-${String(MONTHS[dateWord.t]).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    const tw = words.find(w => /^\d{2}\.\d{2}(\.\d{2})?$/.test(w.t) && w.y > dateWord.y + 5 && w.y < dateWord.y + 20 && near(w.x, dateWord.x, 30))
    if (tw) time = tw.t.slice(0, 5)
  }
  const titleLeft = words.find(w => w.t === 'NLA' || w.t === 'NLB') || words.filter(w => w.y < 20).sort((a, b) => a.x - b.x)[0]
  const leagueRow = titleLeft ? rowOf(words, titleLeft.y, 1).filter(w => w.x < 260).map(w => w.t).join(' ') : ''
  const leagueRow2 = titleLeft ? words.filter(w => w.y > titleLeft.y + 5 && w.y < titleLeft.y + 16 && w.x < 120).map(w => w.t).join(' ') : ''
  // The big team row: home name, its letter, the other letter, away name
  const letters = words.filter(w => (w.t === 'A' || w.t === 'B') && w.y > 25 && w.y < 45).sort((a, b) => a.x - b.x)
  let home = null
  let away = null
  let homeLetter = null
  if (letters.length >= 2) {
    const row = words.filter(w => w.h >= 10 && near(w.y, letters[0].y, 6)).sort((a, b) => a.x - b.x)
    home = row.filter(w => w.x < letters[0].x).map(w => w.t).join(' ')
    away = row.filter(w => w.x > letters[1].x).map(w => w.t).join(' ')
    homeLetter = letters[0].t
  }
  return {
    gameId: gameNo ? Number(gameNo) : null,
    league: [leagueRow, leagueRow2].filter(Boolean).join(' ').replace(/\s+-\s*$/, '').trim(),
    date,
    time,
    city: (after('City:', 140) || []).join(' ') || null,
    hall: (after('Hall:', 300) || []).join(' ') || null,
    home,
    away,
    homeLetter
  }
}

/**
 * The whole sheet. Throws when the page is not a sheet this reader knows.
 * @param {{x:number,y:number,w:number,h:number,t:string}[]} rawWords
 * @param {{x:number,y:number,w:number,h:number}[]} paths curved paths' boxes
 */
export function parseSheet (rawWords, paths = []) {
  const words = dedupeWords(rawWords)
  const rings = ringsOf(paths)
  const header = readHeader(words)
  const sets = readSets(words)
  if (!header.homeLetter || !sets.length) throw new Error('Not a Swiss Volley eScoresheet this reader knows')
  const teams = readTeams(words, rings)
  // a deciding set's final points and captains are rings; nothing else needs them
  return {
    ...header,
    teams,
    officials: readOfficials(words),
    sets,
    sanctions: readSanctions(words),
    results: readResults(words)
  }
}

/** The sheet without any person's name: what may leave this machine. */
export function anonymizeSheet (sheet) {
  const teams = {}
  for (const L of ['A', 'B']) {
    const t = sheet.teams?.[L] || { players: [], liberos: [], bench: [] }
    teams[L] = {
      players: t.players.map(({ name, ...p }) => p),
      liberos: t.liberos.map(({ name, ...p }) => p),
      bench: t.bench.map(({ name, ...b }) => b)
    }
  }
  return {
    gameId: sheet.gameId,
    league: sheet.league,
    date: sheet.date,
    time: sheet.time,
    city: sheet.city,
    hall: sheet.hall,
    home: sheet.home,
    away: sheet.away,
    homeLetter: sheet.homeLetter,
    teams,
    officials: (sheet.officials || []).map(({ name, ...o }) => o),
    sets: sheet.sets,
    sanctions: sheet.sanctions,
    results: sheet.results
  }
}

const other = (L) => (L === 'A' ? 'B' : 'A')

/**
 * A set's rallies in order, rebuilt from the service rounds: each box holds
 * the serving team's own score when it lost the serve, so the team on serve
 * won every point from its previous total up to that number (its first point
 * of the turn being the side-out), then lost the next rally.
 * @returns {('A'|'B')[]}
 */
export function setRallies (set) {
  const turns = { A: set.A.rounds.filter(v => v !== 'X').map(Number), B: set.B.rounds.filter(v => v !== 'X').map(Number) }
  const out = []
  const have = { A: 0, B: 0 }
  const idx = { A: 0, B: 0 }
  let team = set.first
  while (idx[team] < turns[team].length) {
    const v = turns[team][idx[team]++]
    if (!(v >= have[team])) throw new Error(`Set ${set.index}: team ${team} service turn ${idx[team]} goes back (${have[team]} -> ${v})`)
    while (have[team] < v) { have[team]++; out.push(team) }
    team = other(team)
  }
  return out
}

/** Scores after each rally ([A, B]); index 0 is 0:0. */
export function scorePath (rallies) {
  const path = [[0, 0]]
  for (const t of rallies) {
    const [a, b] = path[path.length - 1]
    path.push(t === 'A' ? [a + 1, b] : [a, b + 1])
  }
  return path
}

/**
 * The step after which a score written as the team's own first ("own:opp")
 * stands. -1 when the score never stands in the set.
 */
export function stepAt (path, team, sc) {
  if (!sc) return -1
  const [own, opp] = sc
  return path.findIndex(([a, b]) => (team === 'A' ? a === own && b === opp : b === own && a === opp))
}

/**
 * The set as a list of steps in play order, with the warnings of what did
 * not fit: { steps: [{ kind, team, ... , after }], problems: [string] }.
 * kind: 'point' | 'timeout' | 'sub' | 'sanction'; `after` is the rally count
 * the step follows (points: their own number).
 */
export function setTimeline (sheet, set) {
  const rallies = setRallies(set)
  const path = scorePath(rallies)
  const problems = []
  const extras = []
  const place = (step, team, sc, what) => {
    let at = stepAt(path, team, sc)
    if (at < 0 && sc) {
      // written the other way round (opponent first)?
      const flipped = stepAt(path, team, [sc[1], sc[0]])
      if (flipped >= 0) { problems.push(`Set ${set.index}: ${what} at ${sc.join(':')} read as the other team's score first`); at = flipped }
    }
    if (at < 0) { problems.push(`Set ${set.index}: ${what} at ${sc ? sc.join(':') : '?'} is not a score of this set`); return }
    extras.push({ ...step, after: at })
  }
  for (const L of ['A', 'B']) {
    set[L].timeouts.forEach((sc) => place({ kind: 'timeout', team: L, score: sc }, L, sc, `time-out ${L}`))
    const starters = set[L].lineup
    for (const s of set[L].subs) {
      const starter = starters[POS.indexOf(s.pos)]
      place({ kind: 'sub', team: L, pos: s.pos, out: starter, in: s.in, score: s.at }, L, s.at, `substitution ${L} ${s.pos}`)
      if (s.back) place({ kind: 'sub', team: L, pos: s.pos, out: s.in, in: starter, score: s.back, back: true }, L, s.back, `substitution back ${L} ${s.pos}`)
    }
  }
  for (const s of sheet.sanctions || []) {
    if (s.set !== set.index) continue
    place({ kind: 'sanction', team: s.team, type: s.kind, who: s.who, score: s.score }, s.team, s.score, `sanction ${s.kind} ${s.team}`)
  }
  // same score: sanctions, then time-outs, then substitutions (in score order of their entry)
  const ORDER = { sanction: 0, timeout: 1, sub: 2 }
  extras.sort((a, b) => a.after - b.after || ORDER[a.kind] - ORDER[b.kind] || (a.back === b.back ? 0 : a.back ? 1 : -1))
  const steps = []
  let e = 0
  for (let i = 0; i <= rallies.length; i++) {
    if (i > 0) {
      // a penalty (also a delay penalty, "D" in the P column) gives the opponent the next point
      const penalty = steps.find(s => s.kind === 'sanction' && s.after === i - 1 && s.type === 'P' && s.team !== rallies[i - 1] && !s.used)
      if (penalty) penalty.used = true
      steps.push({ kind: 'point', team: rallies[i - 1], score: path[i], after: i, ...(penalty ? { penalty: true } : {}) })
    }
    while (e < extras.length && extras[e].after === i) steps.push(extras[e++])
  }
  return { steps, problems }
}

/**
 * The sheet checked against itself: each set's rebuilt end score, time-outs
 * and substitutions against the RESULTS table, the set winners, the first
 * server alternating. Returns a list of problems (empty: all match).
 */
export function checkSheet (sheet) {
  const problems = []
  for (const set of sheet.sets) {
    let path
    try {
      path = scorePath(setRallies(set))
    } catch (err) {
      problems.push(err.message)
      continue
    }
    const [a, b] = path[path.length - 1]
    const res = sheet.results?.sets?.find(r => r.set === set.index)
    if (!res) { problems.push(`Set ${set.index}: no row in RESULTS`); continue }
    if (res.A.P !== a || res.B.P !== b) problems.push(`Set ${set.index}: service rounds give ${a}:${b}, RESULTS ${res.A.P}:${res.B.P}`)
    for (const L of ['A', 'B']) {
      const subs = set[L].subs.reduce((n, s) => n + 1 + (s.back ? 1 : 0), 0)
      if (res[L].S !== subs) problems.push(`Set ${set.index}: team ${L} substitutions ${subs}, RESULTS ${res[L].S}`)
      if (res[L].T !== set[L].timeouts.length) problems.push(`Set ${set.index}: team ${L} time-outs ${set[L].timeouts.length}, RESULTS ${res[L].T}`)
    }
    const winner = a > b ? 'A' : 'B'
    if (res[winner].W !== 1) problems.push(`Set ${set.index}: winner ${winner} not marked won in RESULTS`)
    problems.push(...setTimeline(sheet, set).problems)
  }
  for (let i = 1; i < sheet.sets.length; i++) {
    const s = sheet.sets[i]
    if (s.index < 5 && s.first === sheet.sets[i - 1].first) problems.push(`Set ${s.index}: same first server as set ${s.index - 1}`)
  }
  return problems
}

export { POS }
