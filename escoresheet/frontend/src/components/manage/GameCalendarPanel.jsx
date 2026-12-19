import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { fetchGameCalendar } from '../../lib/accountApi'
import { usePanelData, useOnline, OfflineBanner, PanelHead, useErrorText, useKitLang } from './common'
import { Button, Field, IconButton, Select, RowList, Row, DateRail, EmptyInset, SkeletonRows, Notice, cn, timeLabel, weekdayLabel, dayLabel, todayKey } from '../../ui'
import { monthGrid, monthNames, weekdayNames, longDayLabel, parseIsoDate } from '../../ui/dateTime'
import { SCHEDULE_REGIONS, storedRegion, storeRegion } from '../../domain/scheduleRegions'

// The filters, each matching a game when one of its fields equals the pick
export const CALENDAR_FILTERS = [
  { id: 'league', of: (g) => [g.league] },
  { id: 'gender', of: (g) => [g.gender] },
  { id: 'competition', of: (g) => [g.match_type] },
  { id: 'club', of: (g) => [g.club_home_name, g.club_away_name] },
  { id: 'team', of: (g) => [g.team_home, g.team_away] },
  { id: 'referee', of: (g) => [g.referee_1, g.referee_2] }
]

/** The games every set filter lets through (`picks`: filter id -> value, '' for any). */
export function filterGames(games, picks) {
  const set = CALENDAR_FILTERS.filter((f) => picks[f.id])
  return games.filter((g) => set.every((f) => f.of(g).includes(picks[f.id])))
}

const dayOf = (g) => String(g.datetime || '').slice(0, 10)
const TONE = { women: 'border-rose-400 bg-rose-50', men: 'border-sky-400 bg-sky-50' }
const DOT = { women: 'bg-rose-400', men: 'bg-sky-400' }

/**
 * Every official game as a month calendar (owner 2026-12-19: by region,
 * filters by league, gender, competition, club, team and referee; laid out as
 * kscw.ch's calendar). One region at a time (owner: never all of them), picked
 * first and kept on the device. Admins and competition managers pick any, a
 * regional admin its own (the server's `regions`).
 */
export default function GameCalendarPanel() {
  const { t } = useTranslation()
  const lang = useKitLang()
  const online = useOnline()
  const errorText = useErrorText()
  const today = todayKey()
  const [month, setMonth] = useState(() => today.slice(0, 7))
  const [picked, setPicked] = useState(today)
  const [pickedRegion, pickRegion] = useState(storedRegion)
  const [picks, setPicks] = useState({})

  const [y, m] = month.split('-').map(Number)
  // the weeks that hold a day of the month (five or six, like kscw.ch)
  const grid = useMemo(() => monthGrid(y, m).filter((d, i, all) => all.slice(i - (i % 7), i - (i % 7) + 7).some((x) => x.startsWith(month))), [y, m, month])
  // a regional admin's regions come with the first answer: one of them, else the device's choice
  const [limit, setLimit] = useState(null)
  const region = limit && !limit.includes(pickedRegion) ? limit[0] : pickedRegion
  const setRegion = (code) => { pickRegion(code); storeRegion(code); setPicks({}) }
  const { data, error, loading } = usePanelData(
    () => fetchGameCalendar({ from: grid[0], to: grid[grid.length - 1], region }).then((r) => {
      if (r.data?.regions && !limit) setLimit(r.data.regions)
      return r
    }),
    [grid, region],
    { enabled: online }
  )
  const games = data?.games
  const shown = useMemo(() => filterGames(games || [], picks), [games, picks])
  const byDay = useMemo(() => {
    const map = new Map()
    for (const g of shown) map.set(dayOf(g), [...(map.get(dayOf(g)) || []), g])
    return map
  }, [shown])
  // a filter's choices: the values of this view's games, sorted
  const choices = useMemo(() => Object.fromEntries(CALENDAR_FILTERS.map((f) =>
    [f.id, [...new Set((games || []).flatMap(f.of).filter(Boolean))].sort((a, b) => a.localeCompare(b))])), [games])
  const regions = limit ? SCHEDULE_REGIONS.filter((r) => limit.includes(r.code)) : SCHEDULE_REGIONS

  const goMonth = (delta) => {
    const d = new Date(Date.UTC(y, m - 1 + delta, 1))
    const next = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
    setMonth(next)
    setPicked(today.startsWith(next) ? today : `${next}-01`)
  }
  const label = (id, v) => id === 'gender' ? t(`manage.calendar.gender.${v}`, v)
    : id === 'competition' ? t(`manage.calendar.competition.${v}`, v) : v
  const anyPick = Object.values(picks).some(Boolean)
  const dayGames = byDay.get(picked) || []

  return (
    <section data-testid="game-calendar">
      <PanelHead title={t('manage.tabs.calendar')} />
      <OfflineBanner online={online} />
      <Field tone="compact" label={t('common.region')} className="mb-3 sm:max-w-xs">
        <Select block value={region} onChange={(e) => setRegion(e.target.value)} data-testid="calendar-region">
          {regions.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
        </Select>
      </Field>
      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6" data-testid="calendar-filters">
        {CALENDAR_FILTERS.map((f) => (
          <Select key={f.id} block value={picks[f.id] || ''} onChange={(e) => setPicks((p) => ({ ...p, [f.id]: e.target.value }))} aria-label={t(`manage.calendar.filter.${f.id}`)} data-testid={`calendar-filter-${f.id}`}>
            <option value="">{t(`manage.calendar.filter.${f.id}`)}: {t('manage.calendar.any')}</option>
            {choices[f.id].map((v) => <option key={v} value={v}>{label(f.id, v)}</option>)}
          </Select>
        ))}
      </div>
      {anyPick && <Button variant="ghost" size="sm" className="mb-3" onClick={() => setPicks({})}>{t('manage.calendar.reset')}</Button>}

      <div className="mb-3 flex items-center justify-between gap-2">
        <IconButton icon={ChevronLeft} label={t('manage.calendar.previous')} onClick={() => goMonth(-1)} />
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-semibold text-stone-900" data-testid="calendar-month">{monthNames(lang)[m - 1]} {y}</h2>
          <Button variant="secondary" size="sm" onClick={() => { setMonth(today.slice(0, 7)); setPicked(today) }}>{t('manage.calendar.today')}</Button>
        </div>
        <IconButton icon={ChevronRight} label={t('manage.calendar.next')} onClick={() => goMonth(1)} />
      </div>
      {error && <Notice className="mb-3">{errorText(error)}</Notice>}
      {data?.cut && <Notice tone="warning" className="mb-3">{t('manage.calendar.cut')}</Notice>}
      {loading && !data ? <SkeletonRows rows={6} /> : (
        <div className="overflow-hidden rounded-2xl border border-stone-200/70 bg-white shadow-card">
          <div className="grid grid-cols-7 border-b border-stone-200 text-center text-[11px] font-medium uppercase tracking-wide text-stone-500">
            {weekdayNames(lang).map((w) => <div key={w} className="py-2">{w}</div>)}
          </div>
          <div className="grid grid-cols-7">
            {grid.map((day) => {
              const list = byDay.get(day) || []
              const out = !day.startsWith(month)
              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => setPicked(day)}
                  aria-label={`${longDayLabel(day, lang)}: ${t('manage.calendar.games', { count: list.length })}`}
                  aria-pressed={picked === day}
                  data-testid={`calendar-day-${day}`}
                  className={cn('flex min-h-16 flex-col items-stretch gap-0.5 border-b border-r border-stone-100 p-1 text-left sm:min-h-28 sm:p-1.5',
                    out && 'bg-stone-50 text-stone-400', picked === day && 'ring-2 ring-inset ring-red-500')}
                >
                  <span className={cn('text-xs tabular-nums sm:text-sm', day === today && 'font-bold text-red-600')}>{parseIsoDate(day)?.day}</span>
                  {/* phone: one dot per game (at most 4), sm+: the first three games */}
                  <span className="flex flex-wrap gap-0.5 sm:hidden">
                    {list.slice(0, 4).map((g) => <span key={g.game_number} className={cn('size-1.5 rounded-full', DOT[g.gender] || 'bg-stone-400')} />)}
                    {list.length > 4 && <span className="text-[10px] leading-none text-stone-500">+{list.length - 4}</span>}
                  </span>
                  {list.slice(0, 3).map((g) => (
                    <span key={g.game_number} className={cn('hidden truncate rounded border-l-2 px-1 text-[11px] leading-5 text-stone-800 sm:block', TONE[g.gender] || 'border-stone-400 bg-stone-50')}>
                      <span className="font-semibold tabular-nums">{timeLabel(g.datetime)}</span> {g.league} {g.team_home}
                    </span>
                  ))}
                  {list.length > 3 && <span className="hidden text-center text-[11px] text-stone-500 sm:block">+{list.length - 3}</span>}
                </button>
              )
            })}
          </div>
        </div>
      )}
      <div className="mt-2 flex gap-3 text-xs text-stone-500">
        {['women', 'men'].map((gd) => <span key={gd} className="inline-flex items-center gap-1"><span className={cn('size-2 rounded-full', DOT[gd])} />{label('gender', gd)}</span>)}
      </div>

      <h2 className="mb-2 mt-5 text-base font-semibold text-stone-900" data-testid="calendar-day-title">{longDayLabel(picked, lang)}</h2>
      {data && dayGames.length === 0 ? <EmptyInset>{t('manage.calendar.empty')}</EmptyInset> : (
        <RowList>
          {dayGames.map((g) => {
            const title = `${g.team_home || '–'} vs ${g.team_away || '–'}`
            const refs = [g.referee_1, g.referee_2].filter(Boolean).join(', ')
            return (
              <Row
                key={g.game_number}
                data-testid={`calendar-game-${g.game_number}`}
                leading={<DateRail weekday={weekdayLabel(g.datetime, lang)} date={dayLabel(g.datetime)} time={timeLabel(g.datetime)} />}
                title={title}
                label={title}
                meta={<>
                  <span className="tabular-nums">#{g.game_number}</span>
                  {g.league && <span>{g.league}</span>}
                  {g.match_type && <span>{label('competition', g.match_type)}</span>}
                  {g.hall && <span>{g.hall}{g.city ? `, ${g.city}` : ''}</span>}
                  {refs && <span>{t('manage.calendar.refs', { names: refs })}</span>}
                </>}
              />
            )
          })}
        </RowList>
      )}
    </section>
  )
}
