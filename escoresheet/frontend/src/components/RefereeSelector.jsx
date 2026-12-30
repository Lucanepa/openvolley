import { useState, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Database } from 'lucide-react'
import { fetchReferee, fetchReferees } from '../lib/accountApi'
import { SCHEDULE_REGIONS } from '../domain/scheduleRegions'
import KitModal from './manage/KitModal'
import { SearchInput, Select, SkeletonRows, EmptyInset } from '../ui'
import { FOCUS_RING_INSET } from '../ui/Button.jsx'
import { cn } from '../ui/cn.js'
import { PICKER_RESULTS } from './pickerLayout'

const ROW = cn(
  'flex w-full min-h-11 items-center rounded-lg bg-transparent px-3 text-left text-sm font-medium text-stone-800 hover:bg-stone-100 transition-colors',
  FOCUS_RING_INSET
)

// Typing waits this long before it asks the server
export const REFEREE_SEARCH_DEBOUNCE_MS = 250

/** "Luca C. (90294)": never the full last name in the list (owner 30.12.2026). */
export const refereeLabel = (r) => `${r.first_name} ${r.last_initial}.${r.licence ? ` (${r.licence})` : ''}`.trim()

/**
 * The referee picker of Match setup (1st / 2nd referee): every referee of the
 * official schedule, all regions or one, and the ones scorers added (GET
 * /api/referees, backend lib/clubs.js). The list shows the first name, the
 * last name's first letter and the licence number; the search finds the start
 * of either name or of the number on the server. Only the referee picked comes
 * with the full name (fetchReferee), for the sheet.
 *
 * Its box never changes size (pickerLayout.js): the panel width comes from
 * the kit Modal (`size="md"`), and the result area has a fixed height that the
 * skeleton, the empty message and the list all fill alike. No open animation.
 *
 * @param {boolean} open
 * @param {function} onClose
 * @param {function} onSelect ({ firstName, lastName, country, licence? }) => void
 */
export default function RefereeSelector({ open, onClose, onSelect }) {
  const { t } = useTranslation()
  const [searchQuery, setSearchQuery] = useState('')
  const [region, setRegion] = useState('')
  const [referees, setReferees] = useState([])
  // true from the moment the picker opens until this open's response is in,
  // so the first frame already shows the skeleton (not a stale "no referees")
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  // The answer was cut: typing finds the others
  const [more, setMore] = useState(false)
  // What the server is asked for: the search text, a moment after typing
  const [asked, setAsked] = useState('')
  // the row tapped, while its full name is on the way
  const [picking, setPicking] = useState(null)

  useEffect(() => {
    if (!open) return
    const text = searchQuery.trim()
    if (text === asked) return
    const timer = setTimeout(() => setAsked(text), REFEREE_SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [open, searchQuery, asked])

  // Each time the picker opens, for each search and region; the last list
  // stays on screen while it refreshes.
  useEffect(() => {
    if (!open) return
    let cancelled = false
    ;(async () => {
      const res = await fetchReferees({ region: region || undefined, q: asked || undefined }).catch((error) => ({ error }))
      if (cancelled) return
      if (res?.error) console.error('Error loading referees:', res.error)
      setFailed(!!res?.error)
      setReferees(res?.error ? [] : res?.data?.referees || [])
      setMore(res?.data?.more === true)
      setLoading(false)
    })()
    return () => {
      cancelled = true
      setLoading(true) // the next open or search starts as loading again
    }
  }, [open, asked, region])

  const close = () => {
    setSearchQuery('') // fresh search next time
    setAsked('')
    setPicking(null)
    onClose()
  }

  const pick = async (row) => {
    if (picking) return
    setPicking(row.key)
    const res = await fetchReferee(row.key).catch((error) => ({ error }))
    const r = res?.data?.referee
    if (!r) {
      console.error('Error loading the referee:', res?.error)
      setPicking(null)
      setFailed(true)
      return
    }
    onSelect({ firstName: r.first_name || '', lastName: r.last_name || '', country: r.country || 'CHE', ...(r.licence ? { licence: r.licence } : {}) })
    close()
  }

  let results
  if (loading && referees.length === 0) {
    results = <SkeletonRows rows={5} pill={false} />
  } else if (failed || referees.length === 0) {
    results = <EmptyInset className="text-center">{failed ? t('refereeSelector.failed') : t('refereeSelector.noRefereesFound')}</EmptyInset>
  } else {
    results = (
      <div className="flex flex-col gap-1">
        {referees.map((referee) => (
          <button key={referee.key} type="button" className={ROW} disabled={!!picking} aria-busy={picking === referee.key || undefined} onClick={() => pick(referee)}>
            <span className="min-w-0 truncate tabular-nums">{refereeLabel(referee)}</span>
          </button>
        ))}
        {more && (
          <p data-testid="referee-picker-more" className="px-3 py-2 text-xs text-stone-500">{t('refereeSelector.typeToSearch')}</p>
        )}
      </div>
    )
  }

  return (
    <KitModal
      open={open}
      onClose={close}
      layout="sections"
      size="md"
      title={t('refereeSelector.title')}
      icon={Database}
      closeLabel={t('common.close', 'Close')}
      bodyClassName="space-y-3"
    >
      <div data-referee-selector data-testid="referee-picker" className="flex flex-col gap-3">
        <SearchInput
          size="lg"
          aria-label={t('refereeSelector.searchReferees')}
          placeholder={t('refereeSelector.searchReferees')}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          data-autofocus=""
        />
        <Select block size="lg" aria-label={t('loadOfficialMatch.region', 'Region')} value={region} onChange={(e) => setRegion(e.target.value)} data-testid="referee-picker-region">
          <option value="">{t('refereeSelector.allRegions')}</option>
          {SCHEDULE_REGIONS.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
        </Select>
        <div
          data-testid="referee-picker-list"
          className={cn(PICKER_RESULTS, '-mx-2 px-2')}
          aria-busy={loading || undefined}
        >
          {results}
        </div>
      </div>
    </KitModal>
  )
}
