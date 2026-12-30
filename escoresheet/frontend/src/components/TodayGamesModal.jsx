import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, X } from 'lucide-react'
import Modal from './Modal'
import ClubNames from './ClubNames'
import { useQuietOpen } from '../hooks/useQuietOpen'
import { fetchClubMatchPin, fetchTodayGames, refreshSponsorRegions } from '../lib/accountApi'
import { refreshGameRosters } from '../db/gameRosters'
import { mapSupabaseToMatchFormat, matchDataFromSchedule } from './LoadOfficialMatchModal'
import { Button, Chip, cn, FOCUS_RING, IconButton, Notice } from '../ui'
import { timeLabel } from '../ui/format'
// The last list of the day, per account (a venue whose network drops still
// shows the games), without the referees' dates of birth
import { cacheTodayGames, readCachedTodayGames } from '../lib/todayGamesCache'
import { readOfflinePrep } from '../lib/offlinePrep'

export { readCachedTodayGames }
const zurichToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())

/**
 * Official game, signed in: today's HOME games of the account's clubs
 * (GET /api/games/today). Picking one hands its match data (the schedule
 * picker's, matchDataFromSchedule) to onPick; "Not in the list?" to onManual
 * (a blank match setup: schedule search, typing, Einsatzliste). "PIN" on a
 * started game shows its game PIN to every member of the club (owner
 * 30.12.2026: to go on on another device when one fails). Offline or on
 * a failed request the day's last list is shown, else only the manual way.
 * ("Prepare for offline" is on Home, not here.) "As test" (onPickTest, owner
 * 2026-12-19) hands the same match data for a test match: the game scored for
 * practice beside the real one, never in the database.
 */
export default function TodayGamesModal({ open, userId, onPick, onPickTest, onManual, onClose, onShown }) {
  const { t } = useTranslation()
  const [state, setState] = useState({ loading: true, data: null, failed: false, cached: false })

  // the game PINs asked for: match_id -> PIN, '' while it is on its way
  const [pins, setPins] = useState({})
  const [pinFailed, setPinFailed] = useState(false)

  const showPin = async (id) => {
    setPinFailed(false)
    setPins((p) => ({ ...p, [id]: '' }))
    const res = await fetchClubMatchPin(id).catch(() => null)
    const pin = res?.data?.pin || undefined
    setPins((p) => ({ ...p, [id]: pin }))
    setPinFailed(!pin)
  }

  useEffect(() => {
    if (!open) return
    setPins({})
    setPinFailed(false)
    let gone = false
    const cached = readCachedTodayGames(userId, zurichToday())
    // the copy shows at once; "No connection" only once the request failed
    // (or the device says it is offline), not while it is still on its way
    setState({ loading: true, data: cached, failed: false, cached: !!cached && navigator.onLine === false })
    // db/023: the rosters teams sent for these games, kept for Match Setup
    // (offline first: this only adds to the device's copy, nothing waits)
    refreshGameRosters({ userId, force: true }).catch(() => {})
    // db/069: the regions asking "Sponsors on clothing", kept for the pick (offline too)
    refreshSponsorRegions().catch(() => {})
    fetchTodayGames({ timeoutMs: 6000 }).then((res) => {
      if (gone) return
      if (res?.error || !res?.data) {
        setState({ loading: false, data: cached, failed: !cached, cached: !!cached })
        return
      }
      cacheTodayGames(userId, res.data)
      setState({ loading: false, data: res.data, failed: false, cached: false })
    }, () => {
      if (!gone) setState({ loading: false, data: cached, failed: !cached, cached: !!cached })
    })
    return () => { gone = true }
  }, [open, userId])

  const shown = useQuietOpen(!state.loading || !!state.data, onShown)

  // the copy "Prepare for offline" made today, if it is the one shown
  const prep = state.cached ? readOfflinePrep(userId) : null
  const preparedAt = prep?.items?.games?.state === 'ok' ? timeLabel(prep.at) : ''
  const games = state.data?.games || []
  const clubs = state.data?.clubs || []
  const dataOf = (row) => matchDataFromSchedule(mapSupabaseToMatchFormat(row))
  const pick = (row) => onPick(dataOf(row))

  if (!shown) return null
  return (
    <Modal title="" open={open} onClose={onClose} width={520} hideCloseButton>
      <div className="ov-kit text-stone-800" data-testid="today-games">
        <div className="mb-3 flex items-center justify-between gap-3 border-b border-stone-200/70 py-2">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-stone-900">{t('home.todayGames.title')}</h2>
            <ClubNames clubs={clubs} />
          </div>
          <IconButton variant="close" icon={X} label={t('common.close', 'Close')} onClick={onClose} />
        </div>

        {state.cached && <Notice className="mb-3">{preparedAt ? t('home.todayGames.offlinePrepared', { time: preparedAt }) : t('home.todayGames.offline')}</Notice>}
        {state.loading && !state.data ? (
          <div className="flex items-center gap-2 py-6 text-sm text-stone-500">
            <Loader2 size={16} className="animate-spin text-stone-400" aria-hidden="true" />
            {t('home.todayGames.loading')}
          </div>
        ) : state.failed ? (
          <p className="py-4 text-sm text-stone-600">{t('home.todayGames.failed')}</p>
        ) : clubs.length === 0 ? (
          <p className="py-4 text-sm text-stone-600">{t('home.todayGames.noClub')}</p>
        ) : games.length === 0 ? (
          <p className="py-4 text-sm text-stone-600">{t('home.todayGames.none')}</p>
        ) : (
          <ul className="divide-y divide-stone-200/70 overflow-hidden rounded-xl border border-stone-200/70 bg-white">
            {games.map((g) => (
              <li key={g.game_number} className="flex items-stretch">
                <button
                  type="button"
                  onClick={() => pick(g)}
                  data-testid="today-game"
                  className={cn('flex min-w-0 flex-1 items-start gap-3 px-3 py-3 text-left transition-colors hover:bg-stone-50', FOCUS_RING)}
                >
                  <span className="w-12 shrink-0 pt-0.5 text-base font-bold tabular-nums text-stone-900">{g.datetime ? timeLabel(g.datetime) : '–'}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold leading-snug text-stone-900">{g.team_home} – {g.team_away}</span>
                    <span className="mt-0.5 block text-xs text-stone-500">
                      {[g.league, g.hall, `#${g.game_number}`].filter(Boolean).join(' · ')}
                    </span>
                    {g.claim && (
                      <span className="mt-1.5 flex flex-wrap gap-1">
                        <Chip tone={g.claim.closed ? 'stone' : g.claim.mine ? 'indigo' : 'amber'}>
                          {g.claim.closed ? t('home.todayGames.closed') : g.claim.mine ? t('home.todayGames.mine') : t('home.todayGames.taken')}
                        </Chip>
                      </span>
                    )}
                  </span>
                </button>
                {(g.claim?.match_id || onPickTest) && (
                  <div className="flex shrink-0 flex-col divide-y divide-stone-200/70 border-l border-stone-200/70">
                    {g.claim?.match_id && (pins[g.claim.match_id] ? (
                      <output data-testid="today-game-pin-value" className="flex min-h-11 flex-1 select-all items-center justify-center px-3 text-sm font-bold tabular-nums text-stone-900">{pins[g.claim.match_id]}</output>
                    ) : (
                      <button
                        type="button"
                        onClick={() => pins[g.claim.match_id] === undefined && showPin(g.claim.match_id)}
                        data-testid="today-game-pin"
                        className={cn('min-h-11 min-w-16 flex-1 px-3 text-xs font-semibold text-stone-600 transition-colors hover:bg-stone-50', FOCUS_RING)}
                      >
                        {pins[g.claim.match_id] === '' ? <Loader2 size={16} className="mx-auto animate-spin text-stone-400" aria-label="PIN" /> : 'PIN'}
                      </button>
                    ))}
                    {onPickTest && (
                      <button
                        type="button"
                        onClick={() => onPickTest(dataOf(g))}
                        data-testid="today-game-test"
                        className={cn('min-h-11 flex-1 px-3 text-xs font-semibold text-stone-600 transition-colors hover:bg-stone-50', FOCUS_RING)}
                      >
                        {t('home.todayGames.asTest')}
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        {pinFailed && <Notice className="mt-3">{t('manage.matches.pin.unavailable')}</Notice>}

        <div className="mt-4 flex flex-col gap-2 border-t border-stone-200/70 pt-3">
          <p className="text-xs text-stone-500">{t('home.todayGames.notListed')}</p>
          <Button variant="secondary" size="xl" block onClick={onManual} data-testid="today-games-manual">
            {t('home.todayGames.manual')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
