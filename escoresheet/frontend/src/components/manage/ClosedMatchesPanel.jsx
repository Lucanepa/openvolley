import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft } from 'lucide-react'
import { admin } from '../../lib/accountApi'
import { usePanelData, usePanelRoute, useOnline, OfflineBanner, PageMissing, PanelHead, MatchStatusPill, ReasonModal, useErrorText } from './common'
import { usePageItem } from './usePageItem'
import { Button, SegmentedControl, SearchInput, RowList, Row, RowTool, Chip, EmptyInset, KeyValue, SectionHeader, SectionNote, SkeletonRows, Notice, dayTimeLabel, toast } from '../../ui'
import RevisionsList from './RevisionsList'
import ClosuresList from './ClosuresList'
import MatchPinBox from './MatchPinBox'
import FinalMailBox from './FinalMailBox'
import { PageFooter, RegionSelect, useServerPaged, useStoredRegion } from '../ListFilterBar'

/**
 * The read behind a match's page that is not in the list (opened from a link,
 * or reopened while the list shows the closed ones): there is no read of one
 * match, so the 500 latest matches, open or closed, and the one with this id.
 */
export async function findMatch(id) {
  const res = await admin.listMatches({ state: 'all', limit: 500 })
  if (res.error) return res
  return { data: (res.data?.matches || []).find(m => m.id === id) || null, error: null }
}

/**
 * Non-test matches by closed state; reopen a closed one (admins, audit-logged).
 * A match is a page of its own (owner 2026-11-10: "make sure every page there
 * gets their own page"): #matches/<match id>, with what its row says, Reopen,
 * Activity and its corrections (usePanelRoute).
 */
export default function ClosedMatchesPanel({ onShowActivity = null, state: stateProp = null, route = '', onRoute = null, limited = false }) {
  const { t } = useTranslation()
  const online = useOnline()
  const errorText = useErrorText()
  const [ownState, setState] = useState('closed')
  const state = stateProp || ownState
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  const [reopenFor, setReopenFor] = useState(null)
  // owner 2026-12-08: the region drop-down (by the official game's region)
  const [region, setRegion] = useStoredRegion()
  // owner 2026-12-08: a per-page choice and "Show N more" (the server sends `limit` rows)
  const paging = useServerPaged(`${state}|${query}|${region}`)
  const { data, error, loading, reload } = usePanelData(
    () => admin.listMatches({ state, q: query || undefined, region: region || undefined, limit: paging.limit }),
    [state, query, region, paging.limit],
    { enabled: online }
  )
  const matches = data?.matches || []
  const [[pageId = null], go] = usePanelRoute(route, onRoute)
  const page = usePageItem(pageId, {
    found: pageId ? matches.find(m => m.id === pageId) || null : null,
    ready: !!data && !loading,
    lookup: findMatch,
    enabled: online
  })

  const reopenModal = (
    <ReasonModal
      open={!!reopenFor}
      title={t('manage.matches.reopenTitle', { game: reopenFor?.game_n ?? '' })}
      body={t('manage.matches.reopenBody')}
      label={t('manage.matches.reopenReason')}
      confirmLabel={t('manage.matches.reopen')}
      onClose={() => setReopenFor(null)}
      onSubmit={async (reason) => {
        const res = await admin.reopenMatch(reopenFor.id, { reason })
        if (res.error && res.error.code !== 'OV_NOT_CLOSED') return errorText(res.error)
        setReopenFor(null)
        toast.success(t('manage.matches.reopened'))
        reload()
        return null
      }}
    />
  )

  // the match's page
  if (pageId) {
    return (
      <>
        {page.item ? (
          <MatchPage
            key={pageId}
            match={page.item}
            online={online}
            onBack={() => go([])}
            onReopen={() => setReopenFor(page.item)}
            onShowActivity={onShowActivity}
            limited={limited}
          />
        ) : (
          <PageMissing loading={page.loading} error={page.error || error} onBack={() => go([])} backLabel={t('manage.tabs.matches')} />
        )}
        {reopenModal}
      </>
    )
  }

  return (
    <section>
      <PanelHead title={t('manage.tabs.matches')} />
      <OfflineBanner online={online} />
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
{!stateProp && (
          <SegmentedControl
            ariaLabel={t('manage.tabs.matches')}
            value={state}
            onChange={setState}
            options={[
              { value: 'closed', label: t('manage.matches.filterClosed') },
              { value: 'open', label: t('manage.matches.filterOpen') },
              { value: 'all', label: t('manage.matches.filterAll') }
            ]}
          />
        )}
        <form className="flex flex-col gap-2 sm:ml-auto sm:flex-row" onSubmit={e => { e.preventDefault(); setQuery(q.trim()) }}>
          <RegionSelect value={region} onChange={setRegion} testid="matches-region" />
          <SearchInput size="md" value={q} onChange={e => { setQ(e.target.value); if (!e.target.value) setQuery('') }} placeholder={t('manage.matches.search')} aria-label={t('manage.matches.search')} className="sm:w-80" />
        </form>
      </div>
      {error && <Notice className="mb-3">{errorText(error)}</Notice>}
      {error && !data ? null : loading && !data ? (
        <SkeletonRows rows={5} pill={false} />
      ) : matches.length === 0 ? (
        <EmptyInset>{t('manage.matches.empty')}</EmptyInset>
      ) : (
        <>
        <RowList>
          {matches.map(m => {
            const title = `${m.home_name || '–'} vs ${m.away_name || '–'}`
            return (
              <Row
                key={m.id}
                data-testid={`match-${m.id}`}
                stripe={false}
                toolsIndent="sm:pl-2"
                actionIndent="pl-1.5"
                title={title}
                label={title}
                onOpen={() => go([m.id])}
                status={<MatchStatusPill status={m.status} />}
                meta={<>
                  {m.game_n ? <span className="tabular-nums">#{m.game_n}</span> : null}
                  {m.scheduled_at && <span className="tabular-nums">{dayTimeLabel(m.scheduled_at)}</span>}
                  {m.league && <span>{m.league}</span>}
                  {/* the account, else (account deleted, or none) the scorer named on the scoresheet */}
                  {(m.scorer_name || m.scorer_email || m.sheet_scorer_name) && <span>{t('manage.games.scoredBy', { name: m.scorer_name || m.scorer_email || m.sheet_scorer_name })}</span>}
                </>}
                chips={<>
                  {m.closed_at && (
                    <span className="text-xs text-stone-600">
                      {t('manage.matches.closedAt', { date: dayTimeLabel(m.closed_at) })}{m.closed_by_name ? ` ${t('manage.matches.closedBy', { name: m.closed_by_name })}` : ''}
                    </span>
                  )}
                  {m.official_game_exempt && <Chip>{t('manage.games.releaseGame')}</Chip>}
                </>}
                // the corrections are on the match's page (the row opens it)
                tools={<>
                  {m.closed_at && <RowTool disabled={!online} onClick={() => setReopenFor(m)}>{t('manage.matches.reopen')}</RowTool>}
                  {onShowActivity && m.external_id && <RowTool disabled={!online} onClick={() => onShowActivity(m.external_id)}>{t('manage.matches.activity')}</RowTool>}
                </>}
              />
            )
          })}
        </RowList>
        <PageFooter paged={paging.of(matches)} testid="matches-page" />
        </>
      )}
      {reopenModal}
    </section>
  )
}

/**
 * A match's page: what its row says (game, when, league, scorer, editors,
 * closed when and by whom), Reopen (a closed one) and
 * Activity, its game PIN (MatchPinBox, hidden until asked), the final
 * scoresheet mail of a closed indoor match (FinalMailBox), its earlier
 * closes (ClosuresList: before and after each admin reopen) and its
 * corrections (RevisionsList).
 */
function MatchPage({ match: m, online, onBack, onReopen, onShowActivity, limited = false }) {
  const { t } = useTranslation()
  const scorer = m.scorer_name || m.scorer_email || m.sheet_scorer_name
  const closed = m.closed_at
    ? `${dayTimeLabel(m.closed_at)}${m.closed_by_name ? ` ${t('manage.matches.closedBy', { name: m.closed_by_name })}` : ''}`
    : '–'
  const items = [
    { label: t('manage.matches.facts.game'), value: m.game_n ? <span className="tabular-nums">#{m.game_n}</span> : '–' },
    { label: t('manage.matches.facts.when'), value: m.scheduled_at ? <span className="tabular-nums">{dayTimeLabel(m.scheduled_at)}</span> : '–' },
    { label: t('manage.matches.facts.league'), value: m.league || '–' },
    { label: t('manage.matches.facts.scorer'), value: scorer || t('manage.games.unknownScorer') },
    { label: t('manage.matches.facts.editors'), value: <span className="tabular-nums">{m.editors ?? 0}</span> },
    { label: t('manage.matches.facts.closed'), value: closed }
  ]
  const activity = !!(onShowActivity && m.external_id)
  return (
    <section data-testid="match-page">
      <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={onBack} className="mb-3" data-testid="match-page-back">{t('manage.tabs.matches')}</Button>
      <PanelHead title={`${m.home_name || '–'} vs ${m.away_name || '–'}`}>
        <MatchStatusPill status={m.status} />
      </PanelHead>
      <OfflineBanner online={online} />
      {m.official_game_exempt && (
        <div className="mb-3 flex flex-wrap gap-1.5">
          <Chip>{t('manage.games.releaseGame')}</Chip>
        </div>
      )}
      <div className="mb-6 rounded-2xl border border-stone-200/70 bg-white p-4 shadow-card sm:p-5" data-testid="match-facts">
        <KeyValue items={items} variant="stats" className="gap-y-3 text-sm" />
        {(m.closed_at || activity) && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-stone-100 pt-4">
            {m.closed_at && <Button variant="secondary" disabled={!online} onClick={onReopen} data-testid="match-reopen">{t('manage.matches.reopen')}</Button>}
            {activity && <Button variant="secondary" disabled={!online} onClick={() => onShowActivity(m.external_id)} data-testid="match-activity">{t('manage.matches.activity')}</Button>}
          </div>
        )}
        {/* the game PIN a scorer device asks for (admins, each read audited) */}
        {!limited && <MatchPinBox match={m} online={online} />}
        {/* the final scoresheet mail of a closed indoor match, sent now (admins, audited) */}
        {!limited && m.closed_at && m.sport !== 'beach' && <FinalMailBox match={m} online={online} />}
      </div>
      {/* db/067: a regional admin reopens; the record of closes and corrections is an admin's */}
      {!limited && <>
        <SectionHeader title={t('manage.matches.closures.title')} />
        <SectionNote className="mb-2">{t('manage.matches.closures.description')}</SectionNote>
        <div className="mb-6"><ClosuresList matchId={m.id} /></div>
        <SectionHeader title={t('manage.matches.corrections')} />
        <SectionNote className="mb-2">{t('manage.revisions.description')}</SectionNote>
        <RevisionsList matchId={m.id} />
      </>}
    </section>
  )
}
