/**
 * A Swiss Volley eScoresheet (domain/swissSheet.js, read without names) as
 * OpenVolley's own match data: the file "Download match data" writes and
 * Restore match reads (utils/backupManager exportMatchData shape), with the
 * event log written the way the Scoreboard writes it (coin_toss, the
 * starting line-ups, set_start, rally_start + point, the side-out rotation
 * line-up at seq N.1, timeout, substitution + its line-up, sanction, a
 * penalty's point with penaltySeq, set5_coin_toss, set_end).
 *
 * People: players are "Player <no.>", bench members and officials carry
 * their role as their name. The match is a test match (never synced).
 */
import { rotateLineup } from './rotation.js'
import { POS, setTimeline } from './swissSheet.js'

const BENCH_ROLE = { C: 'Coach', AC: 'Assistant Coach 1', AC1: 'Assistant Coach 1', AC2: 'Assistant Coach 2', PH: 'Physiotherapist', M: 'Medic', D: 'Medic' }
const OFFICIAL_ROLE = { C: 'Coach', AC: 'Assistant Coach 1', AC2: 'Assistant Coach 2', PH: 'Physiotherapist', M: 'Medic' }
const COUNTRY = { SUI: 'CHE' }

/** "2026-11-07" + "18.00" in Swiss time as an ISO instant. */
export function zurichIso (date, hhmm) {
  const [h, m] = String(hhmm || '00.00').split(/[.:]/).map(Number)
  const guess = new Date(`${date}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`)
  const name = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Zurich', timeZoneName: 'longOffset' })
    .formatToParts(guess).find(p => p.type === 'timeZoneName')?.value || 'GMT+01:00'
  const mm = /GMT([+-])(\d{2}):(\d{2})/.exec(name)
  const offset = mm ? (mm[1] === '-' ? -1 : 1) * (Number(mm[2]) * 60 + Number(mm[3])) : 60
  return new Date(guess.getTime() - offset * 60000).toISOString()
}

const lineupObj = (arr) => Object.fromEntries(POS.map((p, i) => [p, String(arr[i])]))

/**
 * @param {object} sheet anonymizeSheet's result (names are ignored anyway)
 * @param {{ matchId?: number }} [opts]
 */
export function sheetToMatchData (sheet, { matchId = 1 } = {}) {
  const homeL = sheet.homeLetter
  const keyOf = (L) => (L === homeL ? 'home' : 'away')
  const letterOf = (key) => (key === 'home' ? homeL : (homeL === 'A' ? 'B' : 'A'))
  const homeTeamId = 1
  const awayTeamId = 2
  const sets = sheet.sets
  const first = sets[0]

  const players = (L, teamId) => {
    const t = sheet.teams?.[L] || { players: [], liberos: [] }
    const rows = t.players.map(p => ({ no: p.no, lic: p.lic, captain: !!p.captain, libero: '' }))
    for (const l of t.liberos || []) {
      const row = rows.find(r => r.no === l.no)
      const libero = l.type === 'L2' ? 'libero2' : 'libero1'
      if (row) row.libero = libero
      else rows.push({ no: l.no, lic: l.lic, captain: false, libero })
    }
    return rows.sort((a, b) => a.no - b.no).map((p, i) => ({
      teamId,
      number: p.no,
      name: `Player ${p.no}`,
      lastName: `Player ${p.no}`,
      firstName: '',
      dob: '',
      libero: p.libero,
      isCaptain: p.captain,
      isLfp: p.lic === 'LFP',
      role: null,
      id: teamId * 100 + i + 1
    }))
  }
  const bench = (L) => (sheet.teams?.[L]?.bench || []).map(b => ({ role: BENCH_ROLE[b.role] || 'Coach', firstName: '', lastName: BENCH_ROLE[b.role] || b.role, dob: '' }))
  const short = (name) => String(name || '').split(/\s+/)[0].toUpperCase().slice(0, 10)

  const events = []
  let seq = 0
  let id = 0
  const add = (setIndex, type, payload, ts, s = null) => {
    const row = { matchId, setIndex, type, payload, ts, seq: s ?? ++seq, id: ++id }
    events.push(row)
    return row
  }
  const scheduledAt = zurichIso(sheet.date, sheet.time || first?.start)
  add(1, 'coin_toss', { teamA: keyOf('A'), teamB: keyOf('B'), serveA: first.first === 'A', serveB: first.first === 'B', firstServe: keyOf(first.first) }, scheduledAt)

  const setRows = []
  const problems = []
  for (const set of sets) {
    const startTime = zurichIso(sheet.date, set.start)
    let endTime = zurichIso(sheet.date, set.end)
    if (endTime <= startTime) endTime = new Date(Date.parse(startTime) + 20 * 60000).toISOString()
    const { steps, problems: p } = setTimeline(sheet, set)
    problems.push(...p)
    const span = Date.parse(endTime) - Date.parse(startTime)
    const tsAt = (k) => new Date(Date.parse(startTime) + Math.round(span * k / Math.max(1, steps.length + 1))).toISOString()
    const ix = set.index
    if (ix === 5) {
      add(ix, 'set5_coin_toss', { leftTeam: set.left, firstServe: set.first, leftTeamKey: keyOf(set.left), firstServeTeamKey: keyOf(set.first) }, startTime)
    }
    const lineups = { home: lineupObj(set[letterOf('home')].lineup), away: lineupObj(set[letterOf('away')].lineup) }
    // the team A line-up first, as the scorer enters them
    for (const L of ['A', 'B']) add(ix, 'lineup', { team: keyOf(L), lineup: { ...lineups[keyOf(L)] }, isInitial: true }, startTime)
    add(ix, 'set_start', { setIndex: ix, startTime, firstRallyAt: tsAt(1) }, startTime)
    let server = keyOf(set.first)
    let lastSanction = null
    steps.forEach((st, k) => {
      const ts = tsAt(k + 1)
      const team = keyOf(st.team)
      if (st.kind === 'point') {
        const home = st.score[homeL === 'A' ? 0 : 1]
        const away = st.score[homeL === 'A' ? 1 : 0]
        if (!st.penalty) add(ix, 'rally_start', {}, ts)
        const point = add(ix, 'point', { team, score: { home, away }, ...(st.penalty && lastSanction ? { penaltySeq: lastSanction.seq } : {}) }, ts)
        if (server !== team) {
          lineups[team] = rotateLineup(lineups[team])
          add(ix, 'lineup', { team, lineup: { ...lineups[team] } }, ts, point.seq + 0.1)
          server = team
        }
      } else if (st.kind === 'timeout') {
        add(ix, 'timeout', { team }, ts)
      } else if (st.kind === 'sub') {
        const pos = POS.find(q => String(lineups[team][q]) === String(st.out))
        if (!pos) { problems.push(`Set ${ix}: substitution ${st.team} #${st.out} out, but #${st.out} is not on court`); return }
        const row = add(ix, 'substitution', { team, position: pos, playerOut: String(st.out), playerIn: Number(st.in), isExceptional: false, isExpelled: false, isDisqualified: false }, ts)
        lineups[team][pos] = String(st.in)
        add(ix, 'lineup', { team, lineup: { ...lineups[team] }, fromSubstitution: true }, ts, row.seq + 0.1)
      } else if (st.kind === 'sanction') {
        lastSanction = add(ix, 'sanction', sanctionPayload(st, team, lineups[team]), ts)
      }
    })
    const last = steps.filter(s => s.kind === 'point').pop()
    const homePoints = last ? last.score[homeL === 'A' ? 0 : 1] : 0
    const awayPoints = last ? last.score[homeL === 'A' ? 1 : 0] : 0
    const winner = homePoints > awayPoints ? 'home' : 'away'
    add(ix, 'set_end', { team: winner, teamLabel: letterOf(winner), setIndex: ix, homePoints, awayPoints, startTime, endTime }, endTime)
    setRows.push({ matchId, index: ix, homePoints, awayPoints, finished: true, id: ix, startTime, endTime })
  }

  const s5 = sets.find(s => s.index === 5)
  const match = {
    id: matchId,
    status: 'ended',
    test: true,
    seedKey: `watch-and-score-${sheet.gameId}`,
    externalId: `watch-and-score-${sheet.gameId}`,
    homeTeamId,
    awayTeamId,
    homeShortName: short(sheet.home),
    awayShortName: short(sheet.away),
    hall: sheet.hall,
    city: sheet.city,
    league: sheet.league,
    gameNumber: String(sheet.gameId),
    game_n: sheet.gameId,
    scheduledAt,
    match_type_1: 'championship',
    championshipType: 'national',
    match_type_2: /women|damen|femmes/i.test(sheet.league || '') ? 'women' : 'men',
    match_type_3: 'senior',
    bench_home: bench(letterOf('home')),
    bench_away: bench(letterOf('away')),
    officials: (sheet.officials || []).map(o => ({ role: o.role, firstName: '', lastName: o.role, country: COUNTRY[o.country] || o.country || '' })),
    coinTossConfirmed: true,
    coinTossTeamA: keyOf('A'),
    coinTossTeamB: keyOf('B'),
    coinTossServeA: first.first === 'A',
    coinTossServeB: first.first === 'B',
    firstServe: keyOf(first.first),
    current_set: sets[sets.length - 1].index,
    ...(s5 ? { set5LeftTeam: s5.left, set5FirstServe: s5.first, set5CourtSwitched: true } : {}),
    remarks: `Translated from the Swiss Volley eScoresheet of match ${sheet.gameId} (watch and score)`,
    createdAt: scheduledAt,
    updatedAt: setRows[setRows.length - 1]?.endTime || scheduledAt
  }
  const team = (L, tid) => ({ id: tid, name: L === homeL ? sheet.home : sheet.away, shortName: short(L === homeL ? sheet.home : sheet.away), color: tid === homeTeamId ? '#2563eb' : '#dc2626', test: true, benchOfficials: bench(L) })
  return {
    version: 1,
    lastUpdated: match.updatedAt,
    match,
    homeTeam: team(homeL, homeTeamId),
    awayTeam: team(letterOf('away'), awayTeamId),
    homePlayers: players(homeL, homeTeamId),
    awayPlayers: players(letterOf('away'), awayTeamId),
    sets: setRows,
    events,
    // not part of a backup file: what the translation could not place
    ...(problems.length ? { translationProblems: problems } : {})
  }
}

function sanctionPayload (st, team, lineup) {
  const who = String(st.who)
  const TYPE = { W: 'warning', P: 'penalty', E: 'expulsion', D: 'disqualification' }
  if (who === 'D') return { team, type: st.type === 'P' ? 'delay_penalty' : 'delay_warning' }
  if (/^\d+$/.test(who)) {
    const position = POS.find(q => String(lineup[q]) === who)
    return { team, type: TYPE[st.type], playerType: 'player', playerNumber: who, ...(position ? { position } : {}) }
  }
  return { team, type: TYPE[st.type], playerType: 'official', role: OFFICIAL_ROLE[who] || 'Coach' }
}

/**
 * The same match up to the coin toss: teams, rosters, bench and officials
 * entered and confirmed, nothing played. Restore match opens it where the
 * scorer starts: the coin toss.
 * @param {object} sheet anonymizeSheet's result
 */
export function sheetToSetupMatch (sheet) {
  const full = sheetToMatchData(sheet)
  const { coinTossConfirmed, coinTossTeamA, coinTossTeamB, coinTossServeA, coinTossServeB, firstServe, current_set, set5LeftTeam, set5FirstServe, set5CourtSwitched, remarks, ...match } = full.match
  const at = match.scheduledAt
  return {
    version: 1,
    lastUpdated: at,
    match: {
      ...match,
      status: 'scheduled',
      // referees by role (first + last name both asked); the scorer is you
      officials: (match.officials || []).filter(o => /referee/.test(o.role)).map(o => ({ ...o, firstName: o.role.split(' ')[0], lastName: o.role.split(' ').slice(1).join(' ') })),
      coinTossConfirmed: false,
      seedKey: `watch-and-score-setup-${sheet.gameId}`,
      externalId: `watch-and-score-setup-${sheet.gameId}`,
      matchInfoConfirmedAt: at,
      updatedAt: at
    },
    homeTeam: full.homeTeam,
    awayTeam: full.awayTeam,
    homePlayers: full.homePlayers,
    awayPlayers: full.awayPlayers,
    sets: [],
    events: []
  }
}
