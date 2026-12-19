/**
 * Watch and score, the check: the match a scorer wrote in OpenVolley while
 * watching (its "Download match data" file) against the translated official
 * scoresheet. Says the first place where they part, as a step of the Real
 * match view's list.
 *
 * Compared: each set's starting line-ups, then the points in order and,
 * between two points, the time-outs, substitutions and sanctions (in any
 * order among themselves). Not compared: liberos (not on their sheet),
 * times, names.
 */
import { POS, setTimeline } from './swissSheet.js'

const SANCTION = { warning: 'W', penalty: 'P', expulsion: 'E', disqualification: 'D' }
const ROLE = { Coach: 'C', 'Assistant Coach 1': 'AC', 'Assistant Coach 2': 'AC2', Physiotherapist: 'PH', Medic: 'M' }

const keyOf = (st) => {
  if (st.kind === 'timeout') return `timeout ${st.team}`
  if (st.kind === 'sub') return `sub ${st.team} ${st.in} ${st.out}`
  if (st.kind === 'sanction') return `sanction ${st.team} ${st.type} ${st.who}`
  return `point ${st.team}`
}

/**
 * The scorer's match as the same kind of steps the sheet gives, per set.
 * Teams are named by letter: the scorer's team A is the sheet's team A.
 * @param {object} backup the match data file (exportMatchData's shape)
 */
export function userSteps (backup) {
  const m = backup.match || {}
  const aKey = m.coinTossTeamA || 'home'
  const letter = (key) => (key === aKey ? 'A' : 'B')
  const events = [...(backup.events || [])].sort((x, y) => (x.seq || 0) - (y.seq || 0))
  const sets = {}
  const at = (i) => (sets[i] ||= { lineup: {}, steps: [] })
  for (const e of events) {
    const p = e.payload || {}
    const s = at(e.setIndex)
    if (e.type === 'lineup' && p.isInitial && !p.fromSubstitution && !p.fromRotation) {
      s.lineup[letter(p.team)] = POS.map(q => Number(p.lineup?.[q]))
    } else if (e.type === 'point') {
      s.steps.push({ kind: 'point', team: letter(p.team) })
    } else if (e.type === 'timeout') {
      s.steps.push({ kind: 'timeout', team: letter(p.team) })
    } else if (e.type === 'substitution') {
      s.steps.push({ kind: 'sub', team: letter(p.team), in: Number(p.playerIn), out: Number(p.playerOut) })
    } else if (e.type === 'sanction') {
      const delay = /^delay_/.test(p.type || '')
      const type = delay ? (p.type === 'delay_penalty' ? 'P' : 'W') : SANCTION[p.type]
      if (!type) continue // improper requests: not in their sanctions box
      const who = delay ? 'D' : p.playerType === 'player' ? String(p.playerNumber) : (ROLE[p.role] || 'C')
      s.steps.push({ kind: 'sanction', team: letter(p.team), type, who })
    }
  }
  return sets
}

/** Groups of steps: the extras before each point, then the point. */
function segments (steps) {
  const out = [{ extras: [], point: null, first: 0 }]
  steps.forEach((st, i) => {
    const seg = out[out.length - 1]
    if (st.kind === 'point') {
      seg.point = st
      out.push({ extras: [], point: null, first: i + 1 })
    } else seg.extras.push(st)
  })
  return out
}

/**
 * The first difference, or null when the scorer's match is the sheet's.
 * @returns {null | { set: number, step: number|null, kind: 'lineup'|'missing'|'extra'|'point'|'set',
 *   team?: 'A'|'B', expected?: object, got?: object }}
 *   step: the 1-based number of the sheet step in the Real match view's list
 */
export function compareWithSheet (sheet, backup) {
  const mine = userSteps(backup)
  let before = 0 // steps of the sheet's earlier sets, for the list number
  for (const set of sheet.sets) {
    const ref = setTimeline(sheet, set).steps
    const got = mine[set.index]
    if (!got || !got.steps.length) return { set: set.index, step: before + 1, kind: 'set' }
    for (const L of ['A', 'B']) {
      if (String(got.lineup[L]) !== String(set[L].lineup)) {
        return { set: set.index, step: before + 1, kind: 'lineup', team: L, expected: set[L].lineup, got: got.lineup[L] || null }
      }
    }
    const a = segments(ref)
    const b = segments(got.steps)
    for (let i = 0; i < a.length; i++) {
      const sa = a[i]
      const sb = b[i] || { extras: [], point: null }
      const left = sb.extras.map(keyOf)
      for (const st of sa.extras) {
        const j = left.indexOf(keyOf(st))
        if (j < 0) return { set: set.index, step: before + sa.first + sa.extras.indexOf(st) + 1, kind: 'missing', expected: st }
        left.splice(j, 1)
      }
      if (left.length) {
        const extra = sb.extras.find(st => left.includes(keyOf(st)))
        return { set: set.index, step: before + sa.first + 1, kind: 'extra', got: extra }
      }
      if (sa.point && (!sb.point || sb.point.team !== sa.point.team)) {
        return { set: set.index, step: before + sa.first + sa.extras.length + 1, kind: 'point', expected: sa.point, got: sb.point }
      }
      if (!sa.point && sb.point) return { set: set.index, step: before + ref.length, kind: 'extra', got: sb.point }
    }
    before += ref.length
  }
  return null
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen']
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']
/** A shirt number as one name word ("Twentyone"): the Einsatzliste reader takes only words as names. */
export const numberWord = (n) => (n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? ONES[n % 10].toLowerCase() : ''))

/**
 * A practice Einsatzliste of one team, laid out like Swiss Volley's real
 * one, so the Einsatzliste import reads it the real way (parseRosterPdf, the
 * SV-number rows): SV number, first name, last name, M/F, date of birth,
 * league, LAS (the LFP mark). No names: every player is "<number in words>
 * Player". The SV numbers are made up (9101nn team A, 9102nn team B, nn the
 * shirt number), as is the date of birth the layout needs on every row (the
 * import never keeps it). Shirt numbers, captain and liberos are not printed
 * on a real list: a team writes them in by hand, the number left of the SV
 * number; the practice list puts them there.
 * @returns {{ no: number, licence: string, firstName: string, lastName: string, gender: 'M'|'F', dob: string, lfp: boolean, libero: boolean, captain: boolean }[]}
 */
export const PRACTICE_DOB = '15.06.2000'

export function practiceRoster (sheet, letter) {
  const t = sheet.teams?.[letter] || { players: [], liberos: [] }
  const gender = /women|damen|femmes|donne/i.test(sheet.league || '') ? 'F' : 'M'
  const rows = [
    ...t.players.map(p => ({ no: p.no, lfp: p.lic === 'LFP', captain: !!p.captain, libero: false })),
    ...t.liberos.map(l => ({ no: l.no, lfp: l.lic === 'LFP', captain: false, libero: true }))
  ]
  return rows.sort((a, b) => a.no - b.no).map(r => ({
    ...r,
    licence: `910${letter === 'A' ? 1 : 2}${String(r.no).padStart(2, '0')}`,
    firstName: numberWord(r.no),
    lastName: 'Player',
    gender,
    dob: PRACTICE_DOB
  }))
}
