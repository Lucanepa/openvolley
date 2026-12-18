/**
 * The sets won the referee shows. Sets only grow within a match, so the side
 * with more finished sets is the newer one: the set rows win over a live
 * state that missed the last set's end (a connection gap at the last rally:
 * the referee showed 1:0 at the end of a 2:0 match, and kept it after a
 * reload, the relay carrying the stale live state). A live state that is
 * ahead (the rows lag the set end's push) still wins.
 * @param {{home: number, away: number}} rows sets won from the finished set rows
 * @param {{home: number|null, away: number|null}|null} live sets won from the live state
 * @returns {{home: number, away: number}}
 */
export function setsWonToShow(rows, live) {
  if (!live || live.home == null || live.away == null) return rows
  return rows.home + rows.away > live.home + live.away ? rows : live
}
