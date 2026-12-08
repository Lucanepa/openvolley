import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SCHEDULE_REGIONS } from '../domain/scheduleRegions'
import { SearchInput, Select, cn } from '../ui'

/**
 * A region drop-down and a search over a list of clubs or teams (owner
 * 2026-12-08: "wherever clubs/teams are listed: region drop-down, and search
 * function"). The region is db/065's (clubs.region, a team's most frequent);
 * the drop-down shows only when the list holds more than one region. The
 * region picked last is kept on this device for every such list.
 *
 *   const filter = useListFilter(items, { region: (x) => x.region, text: (x) => [x.name, ...] })
 *   <ListFilterBar filter={filter} />   filter.shown: the items that match
 */

const KEY = 'ov.listRegion'
const storedRegion = () => {
  try {
    const v = localStorage.getItem(KEY)
    return SCHEDULE_REGIONS.some((r) => r.code === v) ? v : ''
  } catch { return '' }
}

/** "SVRBESO" -> "Bern/Solothurn (SVRBESO)" (the code itself when unknown). */
export const regionLabel = (code) => SCHEDULE_REGIONS.find((r) => r.code === code)?.label ?? code ?? ''

/** The region picked last on this device ('' for all), kept for every list. */
export function useStoredRegion() {
  const [picked, setPicked] = useState(storedRegion)
  const set = (v) => {
    setPicked(v)
    try { localStorage.setItem(KEY, v) } catch { /* not kept */ }
  }
  return [picked, set]
}

/**
 * A region drop-down alone, for a list the server filters (?region=): every
 * region, or `regions` when given.
 */
export function RegionSelect({ value, onChange, regions = null, className, testid = 'region-select' }) {
  const { t } = useTranslation()
  const codes = regions || SCHEDULE_REGIONS.map((r) => r.code)
  return (
    <Select value={codes.includes(value) ? value : ''} onChange={(e) => onChange(e.target.value)} aria-label={t('common.region')} className={cn('sm:w-60 sm:shrink-0', className)} data-testid={testid}>
      <option value="">{t('common.allRegions')}</option>
      {codes.map((code) => <option key={code} value={code}>{regionLabel(code)}</option>)}
    </Select>
  )
}

export function useListFilter(items, { region: regionOf = (x) => x?.region, text = (x) => [x?.name] } = {}) {
  const [picked, setRegion] = useStoredRegion()
  const [q, setQ] = useState('')
  const list = items || []
  const regions = useMemo(() => {
    const have = new Set(list.map(regionOf).filter(Boolean))
    return SCHEDULE_REGIONS.filter((r) => have.has(r.code)).map((r) => r.code)
  }, [list]) // regionOf and text read the same way every render
  // a kept region this list does not hold: the whole list
  const region = regions.includes(picked) ? picked : ''
  const term = q.trim().toLowerCase()
  const shown = useMemo(() => list.filter((x) =>
    (!region || regionOf(x) === region) &&
    (!term || text(x).some((v) => String(v ?? '').toLowerCase().includes(term)))
  ), [list, region, term])
  return { region, setRegion, q, setQ, regions, shown, active: !!(region || term) }
}

export function ListFilterBar({ filter, placeholder, className, testid = 'list-filter' }) {
  const { t } = useTranslation()
  const label = placeholder || t('common.searchList')
  return (
    <div className={cn('flex flex-col gap-2 sm:flex-row', className)}>
      {filter.regions.length > 1 && (
        <Select
          value={filter.region}
          onChange={(e) => filter.setRegion(e.target.value)}
          aria-label={t('common.region')}
          className="sm:w-60 sm:shrink-0"
          data-testid={`${testid}-region`}
        >
          <option value="">{t('common.allRegions')}</option>
          {filter.regions.map((code) => <option key={code} value={code}>{regionLabel(code)}</option>)}
        </Select>
      )}
      <SearchInput size="md" value={filter.q} onChange={(e) => filter.setQ(e.target.value)} placeholder={label} aria-label={label} maxLength={80} data-testid={`${testid}-search`} />
    </div>
  )
}
