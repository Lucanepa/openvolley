import { useEffect, useState } from 'react'
import { Info, Trash2 } from 'lucide-react'
import Modal from '../Modal'
import CaptainToggle from '../CaptainToggle'
import { Button } from '../../ui/Button.jsx'
import { Input } from '../../ui/Input.jsx'
import { Select } from '../../ui/Select.jsx'
import IdField from '../IdField'
import { idLabelOf, idPlaceholderOf } from '../../domain/idMode'
import { LicenceInfo } from './LicenceInfo.jsx'
import { SectionHeader } from '../../ui/SectionHeader.jsx'
import { cn } from '../../ui/cn.js'
import { NOTICE } from '../../ui/tones.js'
import { liberoChoices, liberoValueOf, withLoneLiberoAsL1 } from '../../domain/liberoChoices'
import { shirtNumberProblem } from '../../domain/roster'
import { playsChoice, withPlays } from '../../domain/playerOfficials'
import { playsAsOptions } from './playsAs'

// "Edit home / away roster" in the scorer's match menu (Corrections), after
// the coin toss. Edits a copy of the players and bench officials; Save hands
// both, with the snapshots taken on opening, to the Scoreboard
// (handleSaveReopenedRoster), which validates, logs the changes and writes.
//
// Save is disabled while the save runs (`saving`): a second tap repeated
// every write.
//
// One row per player or official, flat on the dialog with a hairline between
// them (it was a boxed card per player, "clumsy": the owner, 2026-10-20). The
// rows are a grid on the dialog's width (container query), as the setup
// roster (tailwind.css, "Roster and bench editors"):
//   phone    # | last name     | first name | remove
//            date of birth     | libero     | captain
//   >=560px  # | last | first | date of birth | libero | C | remove, under a
//            column head
// Bench: role + date of birth over last + first name + remove, so the names
// get a line; one line from 560 px; "Plays as" (a player who is also this
// official, a playing coach: domain/playerOfficials) on a line of its own
// under them, with its label. Every control is 44 px tall
// (courtside). The number, captain and remove columns are 44-48 px at any
// font size (a 2.75rem toggle in a 44 px track ran out of the row at 130 %).
// The date's track is as wide as the date at the text size (.dob-sizer in
// tailwind.css): Android's larger text enlarges the text but no rem or px
// width, and a 9rem track cut the year at 1.3.

const LIST = '@container border-y border-stone-200 divide-y divide-stone-100'
const ROW = 'grid items-center gap-1.5 py-2.5'
// The libero labels are short ("No libero" small and grey, L1, L2, LR): the date of birth gets the
// number's track too. The last name, which the scoresheet prints, gets the
// larger share of the names' line (4:3; 1:1 cut "Bachmann" at 360 px).
// (phone: the last name's track gives the date what it needs, min auto)
const PLAYER_GRID = cn(
  'dob-sizer',
  'grid-cols-[48px_minmax(auto,4fr)_minmax(0,3fr)_44px]',
  "[grid-template-areas:'num_last_first_del'_'dob_dob_lib_cap']",
  '@[560px]:grid-cols-[56px_minmax(0,4fr)_minmax(0,3fr)_minmax(9rem,max-content)_7rem_44px_44px]',
  "@[560px]:[grid-template-areas:'num_last_first_dob_lib_cap_del']"
)
// phone: role | date of birth (6.5rem + 44 px) over last | first | remove, the
// names about half the line each. Three on one line left the names 75 px (the
// removed in-match code had given them a line of their own after the emulator
// audit of 2026-10-14).
const BENCH_GRID = cn(
  'dob-sizer',
  'grid-cols-[minmax(0,5fr)_minmax(0,1fr)_minmax(6.5rem,max-content)_44px]',
  "[grid-template-areas:'role_role_dob_dob'_'last_first_first_del'_'plays_plays_plays_plays']",
  '@[560px]:grid-cols-[15.5rem_minmax(0,1fr)_minmax(0,1fr)_minmax(9rem,max-content)_44px]',
  "@[560px]:[grid-template-areas:'role_last_first_dob_del'_'plays_plays_plays_plays_plays']"
)
// the column head has no Plays as line
const BENCH_HEAD_AREAS = "@[560px]:[grid-template-areas:'role_last_first_dob_del']"
// Column head: the one-line rows only.
const HEAD = 'hidden @[560px]:grid border-stone-200 py-2 text-[11px] font-bold uppercase tracking-wide text-stone-500'
const REMOVE = 'h-11 w-[44px] min-w-0 px-0'
// The date field at the kit's md size (its calendar button takes 36 px, not
// lg's 44, so the digits fit a phone's row) made as tall as an lg Input.
const DATE = 'h-11 rounded-xl border-stone-200 pl-2.5 text-base'
// CaptainToggle draws itself 40 px (inline): as tall as the row's inputs
// here, as wide as its 44 px track (a 2.75rem toggle ran out of the row at
// 130 %)
const CAPTAIN_CELL = 'flex justify-center [grid-area:cap] [&>button]:!h-11 [&>button]:!w-[44px] [&>button]:!min-w-[44px]'
// Names: 8 px of padding (the kit's 12 cut "Bachmann" on a phone)
const NAME = 'px-2'

// The libero select: none, L1, L2 (domain/liberoChoices: L2 once another
// player is L1), a re-designated or unable libero keeping that state. Its
// none option is blank under the Libero column head (the list 560 px and
// wider), "No libero" where the head is hidden, and "–" in the phone's
// narrow column (a list under 480 px: "Nessun libero" was cut to "Ne…" at
// 393 px), as Match setup: it read "Libero", which made "Libero / L1 / L2"
// look like three kinds (the owner, 27.11.2026).
// A team's only libero is Libero 1 (owner 27.11.2026): with the L1 removed
// or set to none, the L2 left becomes L1, but only while the match record
// does not refer to the team's liberos (liberosInRecord, from
// domain/liberoChoices; the record names them by L1 / L2). Once it does, L1
// and L2 stay as they are and a line under the players says so. True when
// not given: nothing is renumbered.
const LIBERO_SHORT = { libero1: 'L1', libero2: 'L2', redesignated: 'LR' }

// The list's width, which its rows' container query follows; null without
// ResizeObserver (tests)
function useWidth(el) {
  const [width, setWidth] = useState(null)
  useEffect(() => {
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const check = () => setWidth(Math.round(el.getBoundingClientRect().width))
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return width
}

// idMode: what the column beside a name holds (domain/idMode): 'licence' in a
// Swiss match (a licence, or a date of birth typed with its dots), a Global
// match's own choice; the date field only for 'dob'.
export default function ReopenRosterModal({ teamKey, teamName, players, bench, onSave, onClose, t, benchRoles, toISODate, saving = false, idMode = 'licence', liberosInRecord = true }) {
  const [editingPlayers, setEditingPlayers] = useState(() =>
    players.map(p => ({ ...p })).sort((a, b) => (a.number || 0) - (b.number || 0))
  )
  const [editingBench, setEditingBench] = useState(() =>
    bench.filter(b => b.firstName || b.lastName || b.role).map(b => ({ ...b }))
  )
  const [snapshotPlayers] = useState(() =>
    players.map(p => ({ ...p }))
  )
  const [snapshotBench] = useState(() =>
    bench.filter(b => b.firstName || b.lastName || b.role).map(b => ({ ...b }))
  )
  const [listEl, setListEl] = useState(null)
  const listWidth = useWidth(listEl)
  const liberoNone = listWidth == null || (listWidth >= 480 && listWidth < 560)
    ? { key: 'stack', text: t('matchSetup.noLibero', 'No libero') }
    : (listWidth >= 560 ? { key: 'blank', text: '' } : { key: 'tight', text: '–' })

  const settleLiberos = (list) => (liberosInRecord ? list : withLoneLiberoAsL1(list))
  const isL1 = (p) => liberoValueOf(p) === 'libero1'
  // the L1 removed or set to none in this edit, an L2 left, the record names them
  const liberosKept = liberosInRecord && snapshotPlayers.some(isL1) &&
    !editingPlayers.some(isL1) && editingPlayers.some(p => liberoValueOf(p) === 'libero2')

  const updatePlayer = (idx, field, value) => {
    setEditingPlayers(prev => {
      const next = prev.map((p, i) => i === idx ? { ...p, [field]: value } : p)
      return field === 'libero' ? settleLiberos(next) : next
    })
  }

  const addPlayer = () => {
    setEditingPlayers(prev => [...prev, {
      number: '', // must be entered (validated 1-99, unique) before saving
      firstName: '',
      lastName: '',
      dob: '',
      libero: '',
      isCaptain: false,
      isLfp: false
    }])
  }

  const removePlayer = (idx) => {
    setEditingPlayers(prev => settleLiberos(prev.filter((_, i) => i !== idx)))
  }

  const updateBench = (idx, field, value) => {
    setEditingBench(prev => prev.map((b, i) => i === idx ? { ...b, [field]: value } : b))
  }

  const addBench = () => {
    setEditingBench(prev => [...prev, { role: 'Coach', firstName: '', lastName: '', dob: '' }])
  }

  const removeBench = (idx) => {
    setEditingBench(prev => prev.filter((_, i) => i !== idx))
  }

  const removeLabel = t('scoreboard.reopenRoster.removePlayer', 'Remove')
  const firstNameLabel = t('scoreboard.reopenRoster.firstName', 'First name')
  const lastNameLabel = t('scoreboard.reopenRoster.lastName', 'Last name')
  const dobLabel = idLabelOf(t, idMode, t('matchSetup.dateOfBirth', 'Date of birth'))
  const idPlaceholder = idPlaceholderOf(t, idMode)
  const playsAsLabel = t('matchSetup.playsAs', 'Plays as')

  return (
    <Modal
      title={t('scoreboard.reopenRoster.title', { team: teamName })}
      open={true}
      onClose={onClose}
      width={760}
      // a column: the lists scroll, Cancel / Save stays in view (under a 65vh
      // list it fell below the dialog's edge on a phone and at 1280x720)
      panelStyle={{ display: 'flex', flexDirection: 'column' }}
    >
      <div className="ov-kit flex min-h-0 flex-1 flex-col">
        {/* room for the scrollbar beside the rows, not over their Delete buttons */}
        <div className="-mr-4 min-h-0 flex-1 overflow-y-auto pb-1 pr-4">
          {/* Players */}
          <SectionHeader
            as="h4"
            title={t('scoreboard.reopenRoster.players', 'Players')}
            count={editingPlayers.length}
            action={(
              <span className="flex items-center gap-2">
                {/* what the Licence column holds: here, as the column heads are hidden from screen readers */}
                {idMode === 'licence' && (
                  <span className="inline-flex items-center text-xs font-medium text-stone-500">{dobLabel}<LicenceInfo /></span>
                )}
                <Button variant="ghost" size="sm" className="h-11 px-4 font-medium" onClick={addPlayer}>
                  {t('scoreboard.reopenRoster.addPlayer', '+ Add player')}
                </Button>
              </span>
            )}
          />
          <div role="list" ref={setListEl} className={cn(LIST, 'mt-2', liberosKept ? 'mb-2' : 'mb-6')}>
            <div className={cn(HEAD, PLAYER_GRID, 'gap-1.5')} aria-hidden="true">
              <span className="text-center">#</span>
              <span>{lastNameLabel}</span>
              <span>{firstNameLabel}</span>
              <span className="dob-cell [grid-area:dob]">{dobLabel}</span>
              <span>{t('scoreboard.reopenRoster.libero', 'Libero')}</span>
              <span className="text-center">C</span>
              <span />
            </div>
            {editingPlayers.map((player, idx) => (
              <div role="listitem" key={player.id || `new-${idx}`} className={cn(ROW, PLAYER_GRID)}>
                <Input
                  size="lg"
                  type="text"
                  inputMode="numeric"
                  numeric
                  aria-label={t('matchSetup.playerNumber', 'Player number')}
                  value={player.number ?? ''}
                  aria-invalid={!!shirtNumberProblem(player.number) || undefined}
                  onChange={(e) => updatePlayer(idx, 'number', e.target.value)}
                  placeholder="#"
                  className="[grid-area:num] px-1 text-center text-lg font-semibold tabular-nums"
                />
                <Input
                  size="lg"
                  aria-label={lastNameLabel}
                  value={player.lastName || ''}
                  onChange={(e) => updatePlayer(idx, 'lastName', e.target.value)}
                  placeholder={lastNameLabel}
                  className={cn('[grid-area:last]', NAME)}
                />
                <Input
                  size="lg"
                  aria-label={firstNameLabel}
                  value={player.firstName || ''}
                  onChange={(e) => updatePlayer(idx, 'firstName', e.target.value)}
                  placeholder={firstNameLabel}
                  className={cn('[grid-area:first]', NAME)}
                />
                <IdField
                  idMode={idMode}
                  rawValue={player.dob}
                  onRawChange={(v) => updatePlayer(idx, 'dob', v)}
                  size="md"
                  aria-label={dobLabel}
                  placeholder={idPlaceholder}
                  value={toISODate(player.dob)}
                  onChange={(v) => updatePlayer(idx, 'dob', v)}
                  wrapperClassName="dob-cell [grid-area:dob]"
                  className={DATE}
                />
                {/* none / L1 / L2 as in roster setup (domain/liberoChoices); a
                    re-designated or unable libero keeps that state unless
                    changed explicitly */}
                <Select
                  size="lg"
                  block
                  aria-label={t('scoreboard.reopenRoster.libero', 'Libero')}
                  value={liberoValueOf(player)}
                  onChange={(e) => updatePlayer(idx, 'libero', e.target.value)}
                  className={cn('[grid-area:lib] pl-2.5', !player.libero && 'text-xs text-stone-500 focus:text-base')}
                >
                  {liberoChoices(editingPlayers, idx).map(value => (
                    value
                      ? <option key={value} value={value} className="text-base text-stone-800">{value === 'unable' ? t('scoreboard.reopenRoster.liberoUnable', 'Unable') : (LIBERO_SHORT[value] || value)}</option>
                      : <option key={liberoNone.key} value="" className="text-stone-500">{liberoNone.text}</option>
                  ))}
                </Select>
                <span className={CAPTAIN_CELL}>
                  <CaptainToggle
                    pressed={!!player.isCaptain}
                    number={player.number}
                    onToggle={() => updatePlayer(idx, 'isCaptain', !player.isCaptain)}
                  />
                </span>
                <span className="flex justify-center [grid-area:del]">
                  <Button variant="danger-outline" size="lg" className={REMOVE} aria-label={removeLabel} title={removeLabel} onClick={() => removePlayer(idx)}>
                    <Trash2 size={16} aria-hidden="true" />
                  </Button>
                </span>
              </div>
            ))}
          </div>
          {liberosKept && (
            <p role="note" data-testid="libero-slots-kept" className={cn(NOTICE.info, 'mb-6')}>
              <Info size={14} aria-hidden="true" className="shrink-0" />
              {t('scoreboard.reopenRoster.liberoSlotsKept', 'The liberos keep L1 and L2: the match record already refers to them.')}
            </p>
          )}

          {/* Bench officials */}
          <SectionHeader
            as="h4"
            title={t('scoreboard.reopenRoster.benchOfficials', 'Bench officials')}
            count={editingBench.length}
            action={(
              <Button variant="ghost" size="sm" className="h-11 px-4 font-medium" onClick={addBench}>
                {t('scoreboard.reopenRoster.addBenchOfficial', '+ Add bench official')}
              </Button>
            )}
          />
          <div role="list" className={cn(LIST, 'mt-2')}>
            <div className={cn(HEAD, BENCH_GRID, BENCH_HEAD_AREAS, 'gap-1.5')} aria-hidden="true">
              <span>{t('matchSetup.role', 'Role')}</span>
              <span>{lastNameLabel}</span>
              <span>{firstNameLabel}</span>
              <span className="dob-cell [grid-area:dob]">{dobLabel}</span>
              <span />
            </div>
            {editingBench.map((staff, idx) => (
              <div role="listitem" key={idx} className={cn(ROW, BENCH_GRID)}>
                <Select
                  size="lg"
                  block
                  aria-label={t('matchSetup.role', 'Role')}
                  value={staff.role || 'Coach'}
                  onChange={(e) => updateBench(idx, 'role', e.target.value)}
                  className="[grid-area:role] pl-2.5"
                >
                  {/* "AC1 - Assistant coach 1", as in match setup: a phone's row
                      cuts the text, the code in front still tells AC1 from AC2 */}
                  {benchRoles.map(r => (
                    <option key={r.value} value={r.value}>
                      {r.key ? `${t(`benchRolesShort.${r.key}`)} - ${t(`benchRoles.${r.key}`, r.value)}` : r.value}
                    </option>
                  ))}
                </Select>
                <Input
                  size="lg"
                  aria-label={lastNameLabel}
                  value={staff.lastName || ''}
                  onChange={(e) => updateBench(idx, 'lastName', e.target.value)}
                  placeholder={lastNameLabel}
                  className={cn('[grid-area:last]', NAME)}
                />
                <Input
                  size="lg"
                  aria-label={firstNameLabel}
                  value={staff.firstName || ''}
                  onChange={(e) => updateBench(idx, 'firstName', e.target.value)}
                  placeholder={firstNameLabel}
                  className={cn('[grid-area:first]', NAME)}
                />
                <IdField
                  idMode={idMode}
                  rawValue={staff.dob}
                  onRawChange={(v) => updateBench(idx, 'dob', v)}
                  size="md"
                  aria-label={dobLabel}
                  placeholder={idPlaceholder}
                  value={toISODate(staff.dob)}
                  onChange={(v) => updateBench(idx, 'dob', v)}
                  wrapperClassName="dob-cell [grid-area:dob]"
                  className={DATE}
                />
                <span className="flex justify-center [grid-area:del]">
                  <Button variant="danger-outline" size="lg" className={REMOVE} aria-label={removeLabel} title={removeLabel} onClick={() => removeBench(idx)}>
                    <Trash2 size={16} aria-hidden="true" />
                  </Button>
                </span>
                {/* A player who is also this official (a playing coach):
                    found by licence or name, or the scorer's choice */}
                <label className="flex min-w-0 items-center gap-2 [grid-area:plays]">
                  <span className="shrink-0 text-sm text-stone-500">{playsAsLabel}</span>
                  <Select
                    size="lg"
                    aria-label={playsAsLabel}
                    data-testid={`reopen-plays-${idx}`}
                    value={playsChoice(staff, editingPlayers).value}
                    onChange={(e) => setEditingBench(prev => prev.map((b, i) => i === idx ? withPlays(b, e.target.value) : b))}
                    className="min-w-0 max-w-[16rem] flex-1 pl-2.5"
                  >
                    {playsAsOptions(editingPlayers, t).map(o => <option key={o.key} value={o.value}>{o.label}</option>)}
                  </Select>
                </label>
              </div>
            ))}
          </div>
        </div>

        {/* Cancel / Save */}
        <div className="mt-4 flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-stone-200 pt-4">
          <Button variant="secondary" size="lg" className="h-11 min-w-[88px]" onClick={onClose}>
            {t('scoreboard.reopenRoster.cancel', 'Cancel')}
          </Button>
          <Button
            variant="positive"
            size="lg"
            className="h-11 min-w-[88px]"
            loading={saving}
            onClick={() => onSave(teamKey, editingPlayers, editingBench, snapshotPlayers, snapshotBench)}
          >
            {t('scoreboard.reopenRoster.save', 'Save changes')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
