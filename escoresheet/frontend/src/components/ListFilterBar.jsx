import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SCHEDULE_REGIONS } from '../domain/scheduleRegions'
import { Button, SearchInput, Select, cn } from '../ui'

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

// ---------------------------------------------------------------- paging
// Owner 2026-12-08: "show X more", and "show 5, 10, 20, 25, 50, 75, 100, 150,
// 200, 500, 750, 1000 per page". The size picked is kept on this device for
// every list; "Show N more" adds the next page.
export const PAGE_SIZES = [5, 10, 20, 25, 50, 75, 100, 150, 200, 500, 750, 1000]
const SIZE_KEY = 'ov.pageSize'
const storedSize = () => {
  try {
    const v = Number(localStorage.getItem(SIZE_KEY))
    return PAGE_SIZES.includes(v) ? v : 50
  } catch { return 50 }
}

function usePages(resetKey) {
  const [size, setSizeState] = useState(storedSize)
  const [pages, setPages] = useState(1)
  const [key, setKey] = useState(resetKey)
  // another filter: one page again (set while rendering: React's way to reset state from props)
  if (key !== resetKey) { setKey(resetKey); setPages(1) }
  const setSize = (v) => {
    setSizeState(v)
    setPages(1)
    try { localStorage.setItem(SIZE_KEY, String(v)) } catch { /* not kept */ }
  }
  return { size, setSize, pages, showMore: () => setPages((p) => p + 1) }
}

/** The first pages of `items` (a list held whole); `resetKey` (the filter) starts again at one page. */
export function usePaged(items, resetKey = '') {
  const pg = usePages(resetKey)
  const list = items || []
  const count = Math.min(list.length, pg.size * pg.pages)
  return { ...pg, shown: list.slice(0, count), count, total: list.length, more: Math.min(pg.size, list.length - count) }
}

/**
 * A list the server cuts (?limit=): `limit` to ask for; after the answer,
 * `of(rows)` gives the footer's numbers (more when the answer filled the
 * limit; the server's cap is 1000).
 */
export function useServerPaged(resetKey = '') {
  const pg = usePages(resetKey)
  const limit = Math.min(SERVER_CAP, pg.size * pg.pages)
  return { ...pg, limit, of: (rows) => ({ ...pg, count: rows.length, total: null, more: rows.length >= limit && limit < SERVER_CAP ? Math.min(pg.size, SERVER_CAP - limit) : 0 }) }
}
const SERVER_CAP = 1000

/** Under a paged list: "50 of 422" (or "50 shown"), "Show 50 more" and the per-page choice. */
export function PageFooter({ paged, className, testid = 'page' }) {
  const { t } = useTranslation()
  if (paged.total != null ? paged.total <= PAGE_SIZES[0] : paged.count <= PAGE_SIZES[0] && !paged.more) return null
  return (
    <div className={cn('mt-3 flex flex-wrap items-center gap-2 text-xs text-stone-500', className)} data-testid={testid}>
      <span className="tabular-nums">{paged.total != null ? t('common.shownOf', { shown: paged.count, count: paged.total }) : t('common.shown', { count: paged.count })}</span>
      {paged.more > 0 && (
        <Button variant="secondary" size="sm" onClick={paged.showMore} data-testid={`${testid}-more`}>
          {t('manage.licences.showMore', { count: paged.more })}
        </Button>
      )}
      <label className="ml-auto inline-flex items-center gap-1.5">
        <span>{t('common.perPage')}</span>
        <Select value={String(paged.size)} onChange={(e) => paged.setSize(Number(e.target.value))} aria-label={t('common.perPage')} data-testid={`${testid}-size`}>
          {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
        </Select>
      </label>
    </div>
  )
}
