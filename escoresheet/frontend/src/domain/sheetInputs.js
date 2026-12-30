/**
 * The two inputs of a match's scoresheet that used to come from the drawing
 * device (owner 2026-11-16, "the same scoresheet everywhere"):
 *  - LFP tracking (lfpTracking): the scorer's setting at the coin toss. The
 *    sheet prints LFP marks, and the scoreboard / referee track LFP, by the
 *    match's value; only a match without one (older matches) falls back to the
 *    device's Options setting (localStorage.lfpTrackingEnabled).
 *  - Time zone (tz, IANA): the zone the match's clocks read, set when the
 *    match is created from the tool: Zürich in the Swiss tool, the device's
 *    own in the Global tool (ui/format currentTz). Every clock on the sheet,
 *    the Match complete card and the referee view reads it (ui/useMatchTz).
 * On the server both travel in match_info (lfp_tracking, tz).
 *
 * Also the 10-minute interval after set 2 (longIntervalAfterSet2, owner
 * 2026-11-17, domain/setInterval.js): a per-match switch, in match_info as
 * long_interval_after_set2. A false travels too (switched off after the coin
 * toss): the server replaces match_info whole and a missing key never
 * overwrites a device's value.
 *
 * And the match's remarks model (remarksModel, owner 2026-11-22,
 * domain/technicalRemarks.js): in match_info as remarks_model, so a
 * restored match, Rebuild PDF and the server's render service keep its
 * technical remarks off the sheet as the scorer's device did.
 *
 * And the number of a match that is not in the official schedule
 * (offScheduleGame, digits as text; owner 30.12.2026, "Create anyway"): in
 * match_info as off_schedule_game. The server's game_n stays empty
 * (cloudGameN), so it claims no official game; the sheet prints the number.
 */

const GAME_DIGITS = /^\d{1,9}$/

/** The game number the server gets as game_n: none for a match outside the schedule. */
export function cloudGameN(match) {
  if (match?.offScheduleGame) return null
  const n = parseInt(match?.gameN || match?.game_n, 10)
  return Number.isInteger(n) ? n : null
}

/** An IANA time zone this engine knows (a string Intl accepts). */
export function validTz(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/**
 * LFP tracking for a match: its own value (set at the coin toss), else the
 * device's setting (older matches). Never in a Global match (a Swiss league rule).
 * @param {object|null|undefined} match local match
 * @param {boolean} deviceSetting the device's Options setting
 */
export function matchLfpTracking(match, deviceSetting) {
  if (match?.global === true) return false
  if (typeof match?.lfpTracking === 'boolean') return match.lfpTracking
  return deviceSetting === true
}

/** The device's LFP setting (Options), false when unreadable. */
export function deviceLfpSetting() {
  try {
    return localStorage.getItem('lfpTrackingEnabled') === 'true'
  } catch {
    return false
  }
}

/** A remarks model value (a positive integer, domain/technicalRemarks REMARKS_MODEL). */
const validRemarksModel = (v) => Number.isInteger(v) && v > 0

/** The match_info keys for the two inputs (only those the match has). */
export function sheetInputsToMatchInfo(m) {
  const out = {}
  if (typeof m?.lfpTracking === 'boolean') out.lfp_tracking = m.lfpTracking
  if (validTz(m?.tz)) out.tz = m.tz
  if (typeof m?.longIntervalAfterSet2 === 'boolean') out.long_interval_after_set2 = m.longIntervalAfterSet2
  if (validRemarksModel(m?.remarksModel)) out.remarks_model = m.remarksModel
  if (GAME_DIGITS.test(m?.offScheduleGame || '')) out.off_schedule_game = String(m.offScheduleGame)
  return out
}

/** The local fields from match_info (only the keys the server has). */
export function sheetInputsFromMatchInfo(info) {
  const out = {}
  if (typeof info?.lfp_tracking === 'boolean') out.lfpTracking = info.lfp_tracking
  if (validTz(info?.tz)) out.tz = info.tz
  if (typeof info?.long_interval_after_set2 === 'boolean') out.longIntervalAfterSet2 = info.long_interval_after_set2
  if (validRemarksModel(info?.remarks_model)) out.remarksModel = info.remarks_model
  if (GAME_DIGITS.test(info?.off_schedule_game || '')) out.offScheduleGame = String(info.off_schedule_game)
  return out
}
