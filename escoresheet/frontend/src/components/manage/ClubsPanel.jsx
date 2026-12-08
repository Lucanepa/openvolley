import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, X } from 'lucide-react'
import { admin, clubsApi } from '../../lib/accountApi'
import { usePanelData, usePanelRoute, useOnline, OfflineBanner, PageMissing, PanelHead, InlineError, MatchStatusPill, ReasonModal, useErrorText } from './common'
import { Banner, Button, Checkbox, Chip, EmptyInset, Field, FOCUS_RING, Input, Notice, Row, RowList, RowTool, SearchInput, SkeletonRows, Switch, Table, cn, confirmDialog, toast } from '../../ui'
import ClubManagersField from './ClubManagersField'
import { SCHEDULE_REGIONS } from '../../domain/scheduleRegions'

/**
 * Clubs (admins, OpenVolley; db/018, lib/clubs.js): a scorer scores the home
 * games of its own club(s). A club is a name and the VolleyManager team names
 * that play for it; accounts get their clubs in Accounts or through an invite
 * code. The rule is on unless it is switched off here (db/034): then every
 * scorer without a club is blocked from official games, so set the clubs up
 * first. While it is off a warning says so, and the official matches that an
 * account outside the home club holds are listed to release (with the rule
 * on, a scorer of the home club takes over such a game still in setup).
 * db/020: each club may have managers (they run the club's codes and members
 * in their own My club tab), picked from the accounts linked to the club or
 * invited with a club manager link (db/029, ClubManagersField), and a contact
 * address (the final scoresheets of its games).
 *
 * A club is a page of its own (owner 2026-11-10): #clubs/<club id>, and
 * #clubs/new for a new one (usePanelRoute).
 *
 * db/063 (owner 2026-12-07): a club may be a Swiss Volley club (SvClubField,
 * the schedule's club numbers). Its teams then join it when it is saved and
 * after each schedule sync, new ones too; they cannot be unticked while the
 * number is set (they would come back).
 *
 * db/064 (owner 2026-12-08): the clubs and teams with their Swiss Volley ids.
 * A team name can stand for several teams (Volley Solothurn plays twelve
 * called "Volley Solothurn", one per league): the list then shows one chip per
 * team, told apart by league and gender (owner 2026-12-08: "(3L ♀)"), and the
 * club page lists each with its league.
 *
 * db/065 (owner 2026-12-08: "All clubs are there automatically, no more
 * manual club name etc"): the schedule sync makes every Swiss Volley member
 * club a club here, with its region and teams. No "New club" any more; a
 * Swiss Volley club's page is its contact address and managers, its name and
 * teams are Swiss Volley's. An older club without a number keeps the editor,
 * to link it. The list is searched (name, number, region, team) and shows the
 * clubs in use (scorers, managers) first.
 */

/** "SVRBESO" -> "Bern/Solothurn (SVRBESO)". */
const regionLabel = (code) => SCHEDULE_REGIONS.find((r) => r.code === code)?.label ?? code ?? ''
// the clubs listed without a search narrowing them
const LIST_LIMIT = 50

/** "3L II" + women -> "3L ♀": the league without its group, and the gender sign. */
function leagueTag(league, gender) {
  const base = String(league || '').trim().replace(/\s+(?:[A-Z]|[IVX]+|[A-Z]-\d+)$/, '')
  return [base, gender === 'women' ? '♀' : gender === 'men' ? '♂' : ''].filter(Boolean).join(' ')
}

// a club team's Swiss Volley teams: [{ id, league, gender }] (the backend of #424 sends bare ids)
const svTeamsOf = (club, name) => (club?.team_ids?.[name] || []).map((x) => (typeof x === 'string' ? { id: x } : x))

/** A club team's label: its name with its Swiss Volley id, or how many teams the name stands for. */
function teamLabel(t, name, teams = []) {
  if (teams.length === 1) return `${name} · ${teams[0].id}`
  if (teams.length > 1) return `${name} · ${t('manage.clubs.svTeamCount', { count: teams.length })}`
  return name
}

/** The list's chips of a club team: one per Swiss Volley team when the name stands for several. */
function teamChips(t, name, teams) {
  if (teams.length <= 1) return [{ key: name, label: teamLabel(t, name, teams) }]
  return teams.map((x) => {
    const tag = leagueTag(x.league, x.gender)
    return { key: `${name}|${x.id}`, label: `${name}${tag ? ` (${tag})` : ''} · ${x.id}` }
  })
}

export default function ClubsPanel({ route = '', onRoute = null }) {
  const { t } = useTranslation()
  const online = useOnline()
  const errorText = useErrorText()
  const { data, error, loading, reload } = usePanelData(() => clubsApi.list(), [], { enabled: online })
  const clubs = data?.clubs || []
  const ruleOn = data?.rule?.enabled === true
  const heldOutside = data?.held_outside || []
  const [[pageId = null], go] = usePanelRoute(route, onRoute)
  const setEditing = (c, opts) => go(c ? [c.id || 'new'] : [], opts)
  const [ruleBusy, setRuleBusy] = useState(false)
  const [releaseFor, setReleaseFor] = useState(null)
  const [q, setQ] = useState('')
  const term = q.trim().toLowerCase()
  const shown = useMemo(() => {
    const inUse = (c) => (c.scorers > 0 || c.managers?.length > 0 ? 1 : 0)
    return clubs
      .filter((c) => !term || [c.name, c.sv_club_number, c.region, regionLabel(c.region), ...c.teams].some((x) => String(x || '').toLowerCase().includes(term)))
      .sort((a, b) => inUse(b) - inUse(a))
  }, [clubs, term])

  const setRule = async (enabled) => {
    if (enabled) {
      const ok = await confirmDialog({
        title: t('manage.clubs.ruleOnTitle'),
        message: t('manage.clubs.ruleOnBody'),
        confirmLabel: t('manage.clubs.ruleOnConfirm'),
        tone: 'danger'
      })
      if (!ok) return
    }
    setRuleBusy(true)
    const res = await clubsApi.setRule(enabled)
    setRuleBusy(false)
    if (res.error) {
      toast.error(errorText(res.error))
      return
    }
    toast.success(enabled ? t('manage.clubs.ruleIsOn') : t('manage.clubs.ruleIsOff'))
    reload()
  }

  const remove = async (club) => {
    const ok = await confirmDialog({
      title: t('manage.clubs.deleteTitle', { name: club.name }),
      message: t('manage.clubs.deleteBody', { count: club.scorers }),
      confirmLabel: t('manage.clubs.delete'),
      tone: 'danger'
    })
    if (!ok) return
    const res = await clubsApi.remove(club.id)
    if (res.error) {
      toast.error(errorText(res.error))
      return
    }
    toast.success(t('manage.clubs.deleted'))
    reload()
  }

  // the club's page
  if (pageId) {
    // db/065: no new clubs by hand ("#clubs/new" is a missing page)
    const club = clubs.find((c) => c.id === pageId)
    if (!club) return <PageMissing loading={loading || !data} error={error} onBack={() => setEditing(null)} backLabel={t('manage.tabs.clubs')} />
    return (
      <ClubPage
        key={pageId}
        club={club}
        online={online}
        onBack={() => setEditing(null)}
        onSaved={() => reload()}
      />
    )
  }

  return (
    <section data-testid="manage-clubs">
      <PanelHead title={t('manage.tabs.clubs')} />
      <OfflineBanner online={online} />
      {/* db/067: the rule is an admin's switch (a regional admin's list says can_rule false) */}
      {data?.can_rule !== false && <div className="mb-4 flex items-start gap-3 rounded-lg border border-stone-200 bg-white px-3 py-3">
        <Switch
          checked={ruleOn}
          onCheckedChange={setRule}
          disabled={!online || ruleBusy || !data}
          aria-labelledby="club-rule-title"
          data-testid="club-rule-switch"
        />
        <div className="min-w-0">
          <p id="club-rule-title" className="text-sm font-semibold text-stone-900">{t('manage.clubs.ruleTitle')}</p>
          <p className="mt-0.5 text-xs text-stone-600">{ruleOn ? t('manage.clubs.ruleOnHint') : t('manage.clubs.ruleOffHint')}</p>
        </div>
      </div>}
      {data && !ruleOn && data.can_rule !== false && <Banner tone="warning" className="mb-4" data-testid="club-rule-off-warning">{t('manage.clubs.ruleOffWarning')}</Banner>}
      {heldOutside.length > 0 && (
        <div className="mb-4" data-testid="club-held-outside">
          <p className="text-sm font-semibold text-stone-900">{t('manage.clubs.heldOutsideTitle')}</p>
          <p className="mb-2 mt-0.5 text-xs text-stone-600">{t('manage.clubs.heldOutsideHint')}</p>
          <RowList>
            {heldOutside.map((m) => (
              <Row
                key={m.match_id}
                stripe={false}
                toolsIndent="sm:pl-2"
                actionIndent="pl-1.5"
                title={t('manage.clubs.heldOutsideGame', { game: m.game_n })}
                meta={<>
                  <span>{m.home_team}</span>
                  <span>{m.club}</span>
                  {m.scorer_name && <span>{m.scorer_name}</span>}
                </>}
                status={<MatchStatusPill status={m.status} />}
                tools={<RowTool disabled={!online} onClick={() => setReleaseFor(m)}>{t('manage.games.releaseGame')}</RowTool>}
              />
            ))}
          </RowList>
        </div>
      )}
      <ReasonModal
        open={!!releaseFor}
        title={t('manage.games.releaseConfirmTitle', { game: releaseFor?.game_n ?? '' })}
        body={t('manage.games.releaseConfirmBody')}
        label={t('manage.games.reason')}
        confirmLabel={t('manage.games.releaseGame')}
        onClose={() => setReleaseFor(null)}
        onSubmit={async (reason) => {
          const res = await admin.releaseGame(releaseFor.match_id, { reason })
          if (res.error) return errorText(res.error)
          setReleaseFor(null)
          reload()
          return null
        }}
      />
      {error && <Notice className="mb-3">{errorText(error)}</Notice>}
      {error && !data ? null : loading && !data ? (
        <SkeletonRows rows={4} pill={false} />
      ) : clubs.length === 0 ? (
        <EmptyInset>{t('manage.clubs.empty')}</EmptyInset>
      ) : (
        <>
          <SearchInput size="md" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('manage.clubs.searchClubs')} aria-label={t('manage.clubs.searchClubs')} maxLength={80} className="mb-2" data-testid="club-search" />
          {shown.length > LIST_LIMIT && <p className="mb-2 text-xs text-stone-500" data-testid="club-list-limited">{t('manage.clubs.clubsShown', { shown: LIST_LIMIT, count: shown.length })}</p>}
          <RowList>
            {shown.slice(0, LIST_LIMIT).map((c) => (
              <Row
                key={c.id}
                stripe={false}
                toolsIndent="sm:pl-2"
                actionIndent="pl-1.5"
                title={c.name}
                meta={<>
                  <span>{t('manage.clubs.scorers', { count: c.scorers })}</span>
                  {c.sv_club_number && <span>{t('manage.clubs.svNumber', { number: c.sv_club_number })}</span>}
                  {c.region && <span>{regionLabel(c.region)}</span>}
                  {c.managers?.length > 0 && <span>{t('manage.clubs.managersCount', { count: c.managers.length })}</span>}
                  {c.contact_email && <span>{c.contact_email}</span>}
                </>}
                chips={c.teams.length
                  ? c.teams.flatMap((name) => teamChips(t, name, svTeamsOf(c, name)).map((x) => <Chip key={x.key}>{x.label}</Chip>))
                  : <Chip tone="amber">{t('manage.clubs.noTeams')}</Chip>}
                tools={<>
                  <RowTool disabled={!online} onClick={() => setEditing(c)}>{t('manage.clubs.edit')}</RowTool>
                  {/* a Swiss Volley club comes back with the next sync */}
                  {!c.sv_club_number && <RowTool disabled={!online} onClick={() => remove(c)}>{t('manage.clubs.delete')}</RowTool>}
                </>}
              />
            ))}
          </RowList>
        </>
      )}
    </section>
  )
}

/**
 * db/063: the Swiss Volley club a club is. Search the schedule's clubs by name
 * or number (GET /api/admin/sv-clubs); a club another one here has already
 * cannot be picked. With one picked: its name, number and teams, which join
 * the club on save and after each sync.
 */
function SvClubField({ number, picked, clubId, disabled, onPick, onClear }) {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const [q, setQ] = useState('')
  const [term, setTerm] = useState('')
  useEffect(() => {
    const id = setTimeout(() => setTerm(q.trim()), 250)
    return () => clearTimeout(id)
  }, [q])
  const found = usePanelData(() => clubsApi.svClubs({ q: term }), [term], { enabled: !number && term.length >= 2 })
  const list = found.data?.clubs || []
  return (
    <Field label={t('manage.clubs.svClub')} hint={t('manage.clubs.svClubHint')}>
      {number ? (
        <div className="space-y-1.5" data-testid="sv-club-picked">
          <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-stone-200 bg-stone-50 py-0.5 pl-2.5 pr-1 text-xs text-stone-700">
            <span className="truncate">{picked?.name ? `${picked.name} · ${number}` : number}</span>
            <button
              type="button"
              onClick={onClear}
              disabled={disabled}
              aria-label={t('manage.clubs.svClear')}
              className={cn('inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-stone-500 hover:bg-stone-200 hover:text-stone-800', FOCUS_RING)}
              data-testid="sv-club-clear"
            >
              <X size={12} aria-hidden />
            </button>
          </span>
          {picked?.sv_teams?.length > 0 ? (
            <SvTeamsTable teams={picked.sv_teams} />
          ) : picked && <p className="text-xs text-stone-600">{t('manage.clubs.svTeams', { teams: picked.teams.join(', ') || '–' })}</p>}
        </div>
      ) : (
        <div className="space-y-1.5">
          <SearchInput size="md" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('manage.clubs.svSearch')} aria-label={t('manage.clubs.svSearch')} maxLength={80} disabled={disabled} data-testid="sv-club-search" />
          {found.error && <InlineError error={errorText(found.error)} />}
          {term.length >= 2 && found.data && (
            list.length === 0 ? (
              <p className="px-1 text-xs text-stone-500">{t('manage.clubs.svNone')}</p>
            ) : (
              <div className="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-lg border border-stone-200 bg-white p-1.5" data-testid="sv-club-options">
                {list.map((c) => {
                  const elsewhere = c.club_id && c.club_id !== clubId ? c.club_name : null
                  return (
                    <button
                      key={c.number}
                      type="button"
                      onClick={() => onPick(c)}
                      disabled={disabled || !!elsewhere}
                      className={cn('rounded-md px-2 py-1.5 text-left text-sm text-stone-800 hover:bg-stone-100 disabled:cursor-not-allowed disabled:text-stone-400 disabled:hover:bg-transparent', FOCUS_RING)}
                    >
                      {`${c.name || c.number} · ${c.number} · ${t('manage.clubs.svTeamCount', { count: c.teams.length })}`}
                      {elsewhere ? ` · ${t('manage.clubs.inClub', { club: elsewhere })}` : ''}
                    </button>
                  )
                })}
              </div>
            )
          )}
        </div>
      )}
    </Field>
  )
}

/** db/064, db/065: a Swiss Volley club's teams, each with its league, region and id. */
function SvTeamsTable({ teams }) {
  const { t } = useTranslation()
  return (
    <div data-testid="sv-club-teams">
      <Table
        className="rounded-lg border border-stone-200 bg-white px-2"
        columns={[
          { key: 'name', label: t('manage.clubs.svTeamName') },
          { key: 'league', label: t('manage.clubs.svLeague') },
          { key: 'region', label: t('manage.clubs.svRegion') },
          { key: 'id', label: t('manage.clubs.svTeamId'), numeric: true }
        ]}
        rows={teams}
        rowKey={(r) => r.id}
        render={(r, col) => (col.key === 'league' ? leagueTag(r.league, r.gender) : r[col.key] ?? '')}
      />
    </div>
  )
}

/**
 * A club's page: its contact address and managers. A Swiss Volley club
 * (db/065) shows its number, region and teams as Swiss Volley has them; an
 * older club without a number keeps its name and team editor, and can be
 * linked to its Swiss Volley club (SvClubField).
 */
function ClubPage({ club, online, onBack, onSaved }) {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const auto = !!club.sv_club_number
  const [name, setName] = useState(club.name || '')
  const [teams, setTeams] = useState(() => new Set(club.teams || []))
  // db/020: the contact address and the managers (picked, ClubManagersField)
  const [contact, setContact] = useState(club.contact_email || '')
  // the stored contact: sent only when the admin changed it, so an edit never
  // writes back the address the list held when the page opened
  const [contactSaved, setContactSaved] = useState(club.contact_email || '')
  // db/063: the Swiss Volley club number ('' for none)
  const [sv, setSv] = useState(club.sv_club_number || '')
  const svFound = usePanelData(() => clubsApi.svClubs({ q: sv }), [sv], { enabled: !!sv })
  const svClub = (svFound.data?.clubs || []).find((c) => c.number === sv) || null
  const svTeams = useMemo(() => new Set((svClub?.teams || []).map((n) => n.trim().toLowerCase())), [svClub])
  const managersBefore = (club.managers || []).map((m) => m.user_id).sort().join(',')
  const [managers, setManagers] = useState(() => club.managers || [])
  const [q, setQ] = useState('')
  const [term, setTerm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const found = usePanelData(() => clubsApi.vmTeams({ q: term || undefined }), [term], { enabled: !auto })
  // a short pause after typing before the server is asked
  useEffect(() => {
    const id = setTimeout(() => setTerm(q.trim()), 250)
    return () => clearTimeout(id)
  }, [q])
  const options = useMemo(() => {
    const list = found.data?.teams || []
    // the club's own teams stay on top, even when the search hides them
    const names = new Set(list.map((x) => x.name))
    const own = [...teams].filter((n) => !names.has(n)).map((n) => ({ name: n, club_id: club.id }))
    return [...own, ...list]
  }, [found.data, teams, club])

  const toggle = (n) => {
    const next = new Set(teams)
    if (next.has(n)) next.delete(n)
    else next.add(n)
    setTeams(next)
    setError('')
  }
  const valid = auto || name.trim().length >= 1
  const save = async () => {
    if (!valid || busy) return
    setBusy(true)
    const contactChanged = contact.trim() !== (contactSaved || '').trim()
    // a Swiss Volley club's name and teams are Swiss Volley's: only its contact address is sent
    const body = auto ? {} : { name: name.trim(), teams: [...teams], ...(sv !== (club.sv_club_number || '') ? { sv_club_number: sv || null } : {}) }
    if (contactChanged) body.contact_email = contact.trim() || null
    let res = Object.keys(body).length ? await clubsApi.update(club.id, body) : { data: { club }, error: null }
    if (!res.error && contactChanged) setContactSaved(contact.trim())
    const ids = managers.map((m) => m.user_id)
    if (!res.error && [...ids].sort().join(',') !== managersBefore) res = await clubsApi.setManagers(club.id, ids)
    setBusy(false)
    if (res.error) {
      setError(res.error.code === 'OV_TEAM_TAKEN'
        ? t('manage.clubs.teamTaken', { teams: res.error.details || '' })
        : res.error.code === 'OV_CLUB_EXISTS' ? t('manage.clubs.nameTaken')
          : res.error.code === 'OV_SV_CLUB_TAKEN' ? t('manage.clubs.svTaken')
            : res.error.code === 'OV_NOT_A_CLUB_MEMBER' ? t('manage.clubs.notAMember')
              : errorText(res.error))
      return
    }
    // the Swiss Volley club's teams the server added
    if (Array.isArray(res.data?.club?.teams)) setTeams(new Set(res.data.club.teams))
    toast.success(t('manage.clubs.saved'))
    onSaved(res.data?.club || club)
  }
  return (
    <section data-testid="club-page">
      <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={onBack} disabled={busy} className="mb-3" data-testid="club-page-back">{t('manage.tabs.clubs')}</Button>
      <PanelHead title={club.name} />
      <OfflineBanner online={online} />
      <div className="space-y-3 rounded-2xl border border-stone-200/70 bg-white p-4 shadow-card sm:p-5">
        {auto ? (
          <div data-testid="club-sv-facts">
            <p className="text-sm text-stone-800">{[t('manage.clubs.svNumber', { number: club.sv_club_number }), club.region && regionLabel(club.region)].filter(Boolean).join(' · ')}</p>
            <p className="mt-0.5 text-xs text-stone-500">{t('manage.clubs.svAutoHint')}</p>
          </div>
        ) : (
          <Field label={t('manage.clubs.name')}>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
          </Field>
        )}
        <Field label={t('manage.clubs.contact')} hint={t('manage.clubs.contactHint')}>
          <Input type="email" value={contact} onChange={(e) => setContact(e.target.value)} maxLength={254} data-testid="club-contact" />
        </Field>
        <ClubManagersField club={club} picked={managers} onChange={(next) => { setManagers(next); setError('') }} disabled={busy} />
        {auto ? (
          <Field label={t('manage.clubs.teams')}>
            {svClub?.sv_teams?.length > 0
              ? <SvTeamsTable teams={svClub.sv_teams} />
              : <p className="text-xs text-stone-600">{club.teams.join(', ') || t('manage.clubs.noTeams')}</p>}
          </Field>
        ) : (
          <>
            <SvClubField
              number={sv}
              picked={svClub}
              clubId={club.id}
              disabled={busy}
              onPick={(c) => { setSv(c.number); setError('') }}
              onClear={() => { setSv(''); setError('') }}
            />
            <Field label={t('manage.clubs.teams')} hint={t('manage.clubs.teamsHint')}>
              <SearchInput size="md" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('manage.clubs.searchTeams')} aria-label={t('manage.clubs.searchTeams')} maxLength={80} />
            </Field>
            <p className="text-xs text-stone-600" data-testid="club-team-count">{t('manage.clubs.picked', { count: teams.size })}</p>
            <div className="max-h-72 overflow-y-auto rounded-lg border border-stone-200 bg-white p-2" data-testid="club-team-options">
              {found.loading && !found.data ? (
                <SkeletonRows rows={3} pill={false} />
              ) : options.length === 0 ? (
                <p className="px-1 py-2 text-xs text-stone-500">{t('manage.clubs.noVmTeams')}</p>
              ) : (
                <div className="flex flex-col gap-1">
                  {options.map((o) => {
                    const elsewhere = o.club_id && o.club_id !== club.id ? o.club_name : null
                    // a ticked team of the Swiss Volley club stays: the next save or sync adds it again
                    const locked = teams.has(o.name) && svTeams.has(o.name.trim().toLowerCase())
                    return (
                      <Checkbox
                        key={o.name}
                        label={elsewhere
                          ? `${o.name} · ${t('manage.clubs.inClub', { club: elsewhere })}`
                          : `${teamLabel(t, o.name, svTeamsOf(club, o.name))}${locked ? ` · ${t('manage.clubs.svTeam')}` : ''}`}
                        checked={teams.has(o.name)}
                        disabled={(!!elsewhere && !teams.has(o.name)) || locked}
                        onChange={() => toggle(o.name)}
                      />
                    )
                  })}
                </div>
              )}
            </div>
          </>
        )}
        <InlineError error={error} />
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button variant="positive" onClick={save} loading={busy} disabled={!valid || busy || !online} data-testid="save-club">{t('manage.clubs.save')}</Button>
          <Button variant="secondary" onClick={onBack} disabled={busy}>{t('common.cancel', 'Cancel')}</Button>
        </div>
      </div>
    </section>
  )
}
