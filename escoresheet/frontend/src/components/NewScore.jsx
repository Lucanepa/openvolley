import ballImage from '../ball_fallback.png'
import { teamBoxStyle } from '../utils/teamColours'

/**
 * What a confirmation gives, as numbers: the new score, the teams on their
 * sides, and who serves (owner 29.12.2026: no sentence).
 * `left` / `right`: { letter, color, points }; `service`: the letter serving.
 */
export default function NewScore({ t, left, right, service, className = '' }) {
  const badge = (team) => <span className="rounded-md px-2.5 py-1 text-base font-bold" style={teamBoxStyle(team.color)}>{team.letter}</span>
  return (
    <div data-testid="penalty-result" className={`flex flex-col items-center gap-2 text-stone-900 ${className}`}>
      <span className="text-xs font-medium text-stone-500">{t('scoreboard.teamSanctionConfirm.newScore', 'New score')}</span>
      <span className="flex items-center justify-center gap-2.5 text-2xl font-bold tabular-nums">
        {badge(left)}
        <span className="flex w-[2ch] justify-center">{left.points}</span><span style={{ transform: 'translateY(-0.08em)' }}>:</span><span className="flex w-[2ch] justify-center">{right.points}</span>
        {badge(right)}
      </span>
      <span className="flex items-center gap-1.5 text-sm font-semibold">
        <img src={ballImage} alt="" className="h-4 w-4" />
        {t('scoreboard.teamSanctionConfirm.service', { team: service, defaultValue: 'Service: Team {{team}}' })}
      </span>
    </div>
  )
}
