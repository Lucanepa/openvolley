/**
 * Sponsors on clothing (owner 2026-11-15).
 *
 * A scorer option (per device, off by default): while it is on, Match setup,
 * the match end and Edit match info show one box per team, "Sponsors on
 * clothing". The match keeps the answers:
 *   - homeSponsors / awaySponsors: booleans (default false)
 *   - sponsorsMarked: true while at least one team's box is on. Then the match
 *     prints its marks on every device and in the PDF, whatever the device's
 *     option says ("the match decides"). Both off (owner 08.12): nothing is
 *     written, neither (+) nor (-).
 * A marked match prints " (+)" after a team's name when its box is ticked,
 * else " (-)": on the scoresheet PDF and the match-end screen only (never the
 * live scoreboard, the referee tablet or the livescore).
 *
 * On the server the fields travel in match_info (sponsors_home,
 * sponsors_away, sponsors_marked: db/matchRepository matchInfoFromLocal).
 *
 * Games of Swiss Volley Region Innerschweiz (owner 09.12.2026: "boxes shown,
 * scorer ticks"): the boxes show without the option, unticked. The match
 * knows its region from the schedule game it was filled from (match.region,
 * match_info.region). Unticked boxes print nothing, as everywhere.
 *
 * Per region in the manager (owner 19.12.2026, backend db/069: "Zurich games
 * no, Innerschweiz yes"): the regions saying Yes come from GET
 * /api/public/sponsor-regions (lib/accountApi refreshSponsorRegions: when the
 * schedule is opened and in "Prepare for offline", guests too) and are kept
 * on the device (SPONSOR_REGIONS_KEY). A match filled from a schedule game
 * stores its region's answer (sponsorsAsked, match_info.sponsors_asked), so
 * every device, the PDF and later edits agree and a later change in the
 * manager leaves it alone: Yes shows the boxes, No hides them, whatever the
 * device's option. A match without the answer (older ones, typed, guest
 * without the list, Global, test) keeps the rules above.
 */

export const SPONSORS_OPTION_KEY = 'sponsorsOnClothing'
// fired on this window when the option changes, so every open screen agrees
export const SPONSORS_OPTION_EVENT = 'ov:sponsors-option'

export const SPONSOR_MARK_YES = '(+)'
export const SPONSOR_MARK_NO = '(-)'

/** Is the option on on this device (localStorage; off when it cannot be read). */
export function getSponsorsOption() {
  try {
    return globalThis.localStorage?.getItem(SPONSORS_OPTION_KEY) === 'true'
  } catch {
    return false
  }
}

/** Turn the option on or off on this device, and tell the open screens. */
export function setSponsorsOption(on) {
  try {
    globalThis.localStorage?.setItem(SPONSORS_OPTION_KEY, String(!!on))
  } catch { /* storage blocked: the screens still follow the event */ }
  try {
    window.dispatchEvent(new CustomEvent(SPONSORS_OPTION_EVENT, { detail: !!on }))
  } catch { /* no window */ }
}

/**
 * The match's sponsor answers, from a local match (camelCase) or a server row
 * (match_info). Never throws.
 * @returns {{ marked: boolean, home: boolean, away: boolean }}
 */
export function sponsorsOf(match) {
  const info = match?.match_info && typeof match.match_info === 'object' ? match.match_info : {}
  const pick = (local, remote) => (typeof local === 'boolean' ? local : remote === true)
  const home = pick(match?.homeSponsors, info.sponsors_home)
  const away = pick(match?.awaySponsors, info.sponsors_away)
  // both off: unmarked, also for a match an older version marked for good
  return { marked: pick(match?.sponsorsMarked, info.sponsors_marked) && (home || away), home, away }
}

// The schedule region (svrz_games.region) whose games show the boxes in a
// match without its own answer (before the manager's setting, db/069)
export const SPONSOR_BOXES_REGION = 'SVRI'

/** The match's own answer (its region's setting when it was set up): true, false, or null (none). */
export function sponsorsAskedOf(match) {
  if (typeof match?.sponsorsAsked === 'boolean') return match.sponsorsAsked
  const asked = match?.match_info?.sponsors_asked
  return typeof asked === 'boolean' ? asked : null
}

/**
 * The boxes are shown: the match is already marked (its marks print, so they
 * stay changeable); else the match's own answer; else (none) the option is on
 * or it is a game of that region.
 */
export function showsSponsorBoxes(optionOn, match) {
  if (sponsorsOf(match).marked) return true
  const asked = sponsorsAskedOf(match)
  return asked ?? (!!optionOn || match?.region === SPONSOR_BOXES_REGION)
}

// The regions saying Yes in the manager, as last fetched (nothing personal)
export const SPONSOR_REGIONS_KEY = 'ov:sponsorRegions'

/** Keep the regions saying Yes on this device (a convenience: may fail). */
export function keepSponsorRegions(yes) {
  if (!Array.isArray(yes)) return
  try {
    globalThis.localStorage?.setItem(SPONSOR_REGIONS_KEY, JSON.stringify({ yes: yes.filter((r) => typeof r === 'string') }))
  } catch { /* not kept: the match keeps the older rules */ }
}

/** A schedule game's answer for its region: true / false from the kept list, null without a region or a list. */
export function sponsorsAskedFor(region) {
  if (!region) return null
  try {
    const kept = JSON.parse(globalThis.localStorage?.getItem(SPONSOR_REGIONS_KEY) || 'null')
    return Array.isArray(kept?.yes) ? kept.yes.includes(region) : null
  } catch {
    return null
  }
}

/**
 * A team name as the sheet prints it: " (+)" or " (-)" after it once the
 * match is marked, the name unchanged otherwise (and an empty name stays empty).
 */
export function withSponsorMark(name, ticked, marked) {
  const text = name == null ? '' : String(name)
  if (!marked || !text.trim()) return text
  return `${text} ${ticked ? SPONSOR_MARK_YES : SPONSOR_MARK_NO}`
}

/** One team's name ('home' | 'away') with the match's mark. */
export function teamNameWithSponsors(match, team, name) {
  const s = sponsorsOf(match)
  return withSponsorMark(name, team === 'away' ? s.away : s.home, s.marked)
}

/**
 * The match fields after one team's box changed: marked while either box is
 * on (the other team then prints "(-)"), unmarked once both are off.
 * @param {object} match the match as it is now
 * @param {'home'|'away'} team
 * @param {boolean} ticked
 */
export function sponsorsPatch(match, team, ticked) {
  const field = team === 'away' ? 'awaySponsors' : 'homeSponsors'
  const other = sponsorsOf(match)[team === 'away' ? 'home' : 'away']
  return { [field]: !!ticked, sponsorsMarked: !!ticked || other }
}

/** The match_info keys (every one, so a whole-object write keeps them; sponsors_asked only when the match has it). */
export function sponsorsToMatchInfo(match) {
  const s = sponsorsOf(match)
  const asked = sponsorsAskedOf(match)
  return { sponsors_home: s.home, sponsors_away: s.away, sponsors_marked: s.marked, ...(asked === null ? {} : { sponsors_asked: asked }) }
}

/** The local fields from match_info: only the keys the server has. */
export function sponsorsFromMatchInfo(info) {
  const src = info && typeof info === 'object' ? info : {}
  const out = {}
  if (typeof src.sponsors_home === 'boolean') out.homeSponsors = src.sponsors_home
  if (typeof src.sponsors_away === 'boolean') out.awaySponsors = src.sponsors_away
  if (typeof src.sponsors_marked === 'boolean') out.sponsorsMarked = src.sponsors_marked
  if (typeof src.sponsors_asked === 'boolean') out.sponsorsAsked = src.sponsors_asked
  return out
}
