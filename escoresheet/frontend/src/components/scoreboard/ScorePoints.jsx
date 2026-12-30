import { useState } from 'react'

/**
 * One team's points on the scoring screen: they blink twice when the team gets
 * a point (owner 30.12.2026). Not on an undo, a change of courts or when the
 * match opens; still with the animations off (tailwind.css, styles.css).
 */
export default function ScorePoints({ team, points }) {
  const [seen, setSeen] = useState({ team, points, blinks: 0 })
  if (seen.team !== team || seen.points !== points) {
    setSeen({ team, points, blinks: seen.team === team && points === seen.points + 1 ? seen.blinks + 1 : 0 })
  }
  // a new key starts the blink again at the next point
  return <span key={seen.blinks} className={seen.blinks ? 'score-blink' : undefined}>{points}</span>
}
