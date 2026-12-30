import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { cn, FOCUS_RING } from '../ui'

const CLUBS_SHOWN = 2

/**
 * The clubs an account scores for (Today's games, New match › Scheduled
 * match): the first two, "+ 5 more" shows them all (and folds them again).
 */
export default function ClubNames({ clubs }) {
  const { t } = useTranslation()
  const [all, setAll] = useState(false)
  const more = clubs.length - CLUBS_SHOWN
  if (!clubs.length) return null
  const names = (all ? clubs : clubs.slice(0, CLUBS_SHOWN)).join(' · ')
  if (more <= 0) return <p className="text-xs text-stone-500">{names}</p>
  return (
    <button
      type="button"
      aria-expanded={all}
      onClick={() => setAll((v) => !v)}
      data-testid="club-names"
      className={cn('-mx-1 min-h-11 rounded px-1 text-left text-xs text-stone-500 hover:text-stone-800', FOCUS_RING)}
    >
      {names}{' '}
      <span className="whitespace-nowrap font-semibold text-stone-700 underline decoration-stone-300 underline-offset-2">{all ? t('home.clubs.lessClubs', 'Less') : t('home.clubs.moreClubs', { count: more })}</span>
    </button>
  )
}
