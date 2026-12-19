import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { clubApi } from '../../lib/accountApi'
import { usePanelData, useOnline, PanelHead, InlineError, useErrorText } from './common'
import { Chip, EmptyInset, Notice, Row, RowList, RowTool, SkeletonRows, confirmDialog, toast } from '../../ui'
import { ListFilterBar, useListFilter } from '../ListFilterBar'

/**
 * My club → Teams (db/023, docs/team-managers-spec.md section 2): the club's
 * teams with their team managers. A team gets its manager by asking for the
 * role (the team manager's own request, approved by the club manager); no link
 * is made here (owner 19.12.2026). Taking a team manager off removes the team
 * only.
 */
export default function ClubTeamsSection({ club, onOpenTeam = null }) {
  const { t } = useTranslation()
  const online = useOnline()
  const errorText = useErrorText()
  const { data, error, loading, reload } = usePanelData(() => clubApi.teams(club.id), [club.id], { enabled: online })
  const teams = data?.teams || []
  // owner 2026-12-08: a search above every list (shown from six teams on)
  const filter = useListFilter(teams, { region: () => null, text: (team) => [team.name, ...(team.managers || []).flatMap((m) => [m.name, m.email])] })
  const [rowError, setRowError] = useState({})

  const removeManager = async (team, m) => {
    const ok = await confirmDialog({
      title: t('manage.clubTeams.removeTitle', { name: m.name || m.email }),
      message: t('manage.clubTeams.removeBody', { team: team.name }),
      confirmLabel: t('manage.myClub.remove'),
      cancelLabel: t('common.cancel', 'Cancel'),
      tone: 'danger'
    })
    if (!ok) return
    const res = await clubApi.removeTeamManager(club.id, team.id, m.user_id)
    if (res.error) {
      setRowError((e) => ({ ...e, [team.id]: errorText(res.error) }))
      return
    }
    toast.success(t('manage.myClub.removed'))
    reload()
  }

  return (
    <section>
      <PanelHead title={t('manage.clubTeams.title')} level={2} />
      <p className="mb-3 text-sm text-stone-500">{t('manage.clubTeams.hint')}</p>
      {error && <Notice className="mb-3">{errorText(error)}</Notice>}
      {error && !data ? null : loading && !data ? (
        <SkeletonRows rows={2} pill={false} />
      ) : teams.length === 0 ? (
        <EmptyInset>{t('manage.clubTeams.none')}</EmptyInset>
      ) : (
        <>
        {teams.length > 5 && <ListFilterBar filter={filter} className="mb-2" testid="club-teams-filter" />}
        <RowList data-testid="club-teams">
          {filter.shown.map((team) => (
            <Row
              key={team.id}
              stripe={false}
              toolsIndent="sm:pl-2"
              actionIndent="pl-1.5"
              title={team.name}
              chips={team.managers.length
                ? team.managers.map((m) => (
                  <Chip key={m.user_id} tone="indigo">
                    {m.name || m.email}
                    <button type="button" className="ml-1 text-indigo-500 hover:text-indigo-900 disabled:opacity-50" disabled={!online} onClick={() => removeManager(team, m)} aria-label={t('manage.clubTeams.removeTitle', { name: m.name || m.email })}>×</button>
                  </Chip>
                ))
                : <Chip>{t('manage.clubTeams.noManager')}</Chip>}
              tools={<>
                {onOpenTeam && (
                  <RowTool onClick={() => onOpenTeam(team.id)} data-testid="club-team-open">{t('manage.clubTeams.open')}</RowTool>
                )}
                <InlineError error={rowError[team.id]} className="ml-1" />
              </>}
            />
          ))}
        </RowList>
        </>
      )}
    </section>
  )
}
