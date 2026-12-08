import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Download, Search, Trash2 } from 'lucide-react'
import { admin } from '../../lib/accountApi'
import { activityLine } from '../../domain/activitySummary'
import { useOnline, OfflineBanner, PanelHead, useErrorText, useKitLang } from './common'
import {
  RowList, Row, DateRail, RowExpansion, EmptyInset, SkeletonRows, Notice, Button, Input, Select, Field, DateField,
  Checkbox, StatusPill, confirmDialog, toast, dayLabel, weekdayLabel
} from '../../ui'

const PAGE = 100
const KIND_PREFIXES = ['', 'event.', 'event.undo', 'set.', 'match.', 'match.manual_change', 'sync.', 'app.', 'app.error', 'auth.', 'backup.']
// "What" choices that read the technical log (db/068 click_log; owner
// 2026-12-08): the taps, keys, dialogs, scorer actions and page loads of
// signed-in devices, alone or in one time order with the activity
const WHAT_CHOICES = { '@all': 'all', '@clicks': 'clicks' }
const LEVEL_TONE = { info: 'neutral', warn: 'todo', error: 'brand' }

const kindKey = (kind) => String(kind || '').replace(/\./g, '_')
const shortId = (id) => (id ? String(id).slice(0, 8) : '')
const rowKey = (e) => `${e.source === 'click' ? 'c' : 'a'}${e.id}`

/** A technical log line in one line: what was tapped, the key, the dialog, the action, the page. */
export function clickLine(e) {
  const d = e?.data?.d || {}
  const pick = (...v) => v.find((x) => typeof x === 'string' && x) || ''
  const text = String(e?.kind || '').startsWith('ui.click') ? pick(d.id, d.tag)
    : e?.kind === 'ui.key' ? [...(Array.isArray(d.mods) ? d.mods : []), d.key].filter(Boolean).join('+')
      : String(e?.kind || '').startsWith('dialog.') ? pick(d.title, d.testid)
        : String(e?.kind || '').startsWith('action.') ? pick(d.key, d.action)
          : pick(d.message, d.url, d.reason, d.src)
  return [e?.data?.tool, text].filter(Boolean).join(' · ')
}

function timeWithSeconds(ts) {
  try {
    return new Intl.DateTimeFormat('de-CH', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(ts))
  } catch {
    return ''
  }
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * The activity log of every scoring device (admins; db/016). Filters: game
 * number or external id, account email, kind, level, dates. Export CSV /
 * NDJSON (email addresses only when ticked); delete on request (audited):
 * the entries of the search that was run, all its filters, and the confirm
 * names that search, not what the fields hold now.
 * `initialMatch`: opened from the matches tab ("Activity").
 */
export default function ActivityPanel({ app, initialMatch = '' }) {
  const { t } = useTranslation()
  const lang = useKitLang()
  const online = useOnline()
  const errorText = useErrorText()
  const [form, setForm] = useState({ match: initialMatch || '', email: '', device: '', kind: '', level: '', from: '', to: '' })
  const [filters, setFilters] = useState(null) // applied: { match, account, device, kind, level, from, to, app, what }
  const [searchedEmail, setSearchedEmail] = useState('') // the address the applied account was found by
  const [withEmails, setWithEmails] = useState(false)
  const [entries, setEntries] = useState([])
  const [next, setNext] = useState(null)
  // the first search runs on mount: loading from the start (not "No entries" first)
  const [loading, setLoading] = useState(online)
  const [error, setError] = useState(null)
  const [open, setOpen] = useState(null)
  // the latest search or page wins (a slow earlier answer is dropped)
  const seq = useRef(0)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (initialMatch) setForm(f => ({ ...f, match: initialMatch }))
  }, [initialMatch])

  const resolveFilters = async () => {
    const what = WHAT_CHOICES[form.kind]
    const out = {
      match: form.match.trim() || undefined,
      device: form.device.trim() || undefined,
      kind: what ? undefined : form.kind || undefined,
      what,
      level: form.level || undefined,
      app: app || undefined
    }
    if (form.from) out.from = new Date(`${form.from}T00:00:00`).toISOString()
    if (form.to) out.to = new Date(`${form.to}T23:59:59`).toISOString()
    const email = form.email.trim().toLowerCase()
    if (email) {
      const res = await admin.listAccounts({ filter: 'all', q: email, app })
      const hit = (res.data?.accounts || []).find(a => String(a.email || '').toLowerCase() === email)
      if (!hit) return { error: t('manage.activity.noAccount') }
      out.account = hit.id
    }
    return { filters: out, email: out.account ? email : '' }
  }

  const load = async (applied, before = null, my = ++seq.current) => {
    setLoading(true)
    const res = await admin.listActivity({ ...applied, before: before ?? undefined, limit: PAGE })
    if (my !== seq.current) return
    setLoading(false)
    if (res.error) {
      setError(errorText(res.error))
      return
    }
    setError(null)
    const page = res.data?.entries || []
    setEntries(prev => (before ? [...prev, ...page] : page))
    setNext(res.data?.next ?? null)
  }

  const search = async (e) => {
    e?.preventDefault?.()
    const my = ++seq.current
    setLoading(true)
    const r = await resolveFilters()
    if (my !== seq.current) return
    if (r.error) {
      setLoading(false)
      setError(r.error)
      return
    }
    setFilters(r.filters)
    setSearchedEmail(r.email)
    setOpen(null)
    await load(r.filters, null, my)
  }

  useEffect(() => {
    if (online) search()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online, initialMatch])

  const exportAs = async (format) => {
    if (!filters) return
    setBusy(true)
    const res = await admin.exportActivity({ ...filters, format, emails: withEmails })
    setBusy(false)
    if (res.error) {
      toast.error(errorText(res.error))
      return
    }
    saveBlob(res.blob, res.filename || `openvolley-activity.${format}`)
  }

  // What the list shows is what goes: the applied search, every filter of it
  const removeAll = async () => {
    const applied = filters
    if (!applied?.match && !applied?.account && !applied?.device) return
    const what = [
      applied.match ? t('manage.activity.ofMatch', { match: applied.match }) : '',
      applied.account ? t('manage.activity.ofAccount', { email: searchedEmail }) : '',
      applied.device ? t('manage.activity.ofDevice', { id: shortId(applied.device) }) : ''
    ].filter(Boolean).join(' ')
    const narrowed = !!(applied.kind || applied.level || applied.from || applied.to)
    const ok = await confirmDialog({
      title: t('manage.activity.deleteTitle'),
      message: [t('manage.activity.deleteBody', { what }), narrowed ? t('manage.activity.deleteNarrowed') : ''].filter(Boolean).join(' '),
      confirmLabel: t('manage.activity.delete'),
      tone: 'danger'
    })
    if (!ok) return
    setBusy(true)
    const res = await admin.deleteActivity(applied)
    setBusy(false)
    if (res.error) {
      toast.error(errorText(res.error))
      return
    }
    const deleted = res.data?.deleted ?? 0
    if (deleted > 0) toast.success(t('manage.activity.deleted', { count: deleted }))
    else toast.info(t('manage.activity.deletedNone'))
    load(applied)
  }

  const set = (k) => (e) => setForm(f => ({ ...f, [k]: e.target.value }))
  const canDelete = !!(filters?.match || filters?.account || filters?.device)

  return (
    <section>
      <PanelHead title={t('manage.tabs.activity')}>
        <Checkbox variant="dense" label={t('manage.activity.exportEmails')} checked={withEmails} onChange={(e) => setWithEmails(e.target.checked)} />
        <Button variant="ghost" size="sm" icon={Download} disabled={!online || busy || !filters} onClick={() => exportAs('csv')}>{t('manage.activity.exportCsv')}</Button>
        <Button variant="ghost" size="sm" icon={Download} disabled={!online || busy || !filters} onClick={() => exportAs('ndjson')}>{t('manage.activity.exportNdjson')}</Button>
        <Button variant="danger-outline" size="sm" icon={Trash2} disabled={!online || busy || !canDelete} onClick={removeAll} title={canDelete ? undefined : t('manage.activity.deleteNeedsFilter')}>{t('manage.activity.deleteEllipsis')}</Button>
      </PanelHead>
      <OfflineBanner online={online} />
      <form onSubmit={search} className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 lg:items-end">
        <Field label={t('manage.activity.match')} tone="compact"><Input value={form.match} onChange={set('match')} placeholder={t('manage.activity.matchPlaceholder')} /></Field>
        <Field label={t('manage.activity.account')} tone="compact"><Input type="email" value={form.email} onChange={set('email')} placeholder="name@example.ch" /></Field>
        <Field label={t('manage.activity.deviceFilter')} tone="compact"><Input value={form.device} onChange={set('device')} placeholder={t('manage.activity.devicePlaceholder')} /></Field>
        <Field label={t('manage.activity.kind')} tone="compact">
          <Select value={form.kind} onChange={set('kind')} block>
            {KIND_PREFIXES.slice(0, 1).map(k => <option key={k} value={k}>{t('manage.activity.allKinds')}</option>)}
            <option value="@all">{t('manage.activity.whatAll')}</option>
            <option value="@clicks">{t('manage.activity.whatClicks')}</option>
            {KIND_PREFIXES.slice(1).map(k => <option key={k} value={k}>{t(`manage.activity.kinds.${kindKey(k.replace(/\.$/, ''))}`, k)}</option>)}
          </Select>
        </Field>
        <Field label={t('manage.activity.level')} tone="compact">
          <Select value={form.level} onChange={set('level')} block>
            <option value="">{t('manage.activity.allLevels')}</option>
            <option value="warn">{t('manage.activity.levels.warn')}</option>
            <option value="error">{t('manage.activity.levels.error')}</option>
            <option value="info">{t('manage.activity.levels.info')}</option>
          </Select>
        </Field>
        <Field label={t('manage.activity.from')} tone="compact"><DateField value={form.from} onChange={(iso) => setForm(f => ({ ...f, from: iso || '' }))} /></Field>
        <div className="flex items-end gap-2">
          <Field label={t('manage.activity.to')} tone="compact" className="flex-1"><DateField value={form.to} min={form.from || undefined} onChange={(iso) => setForm(f => ({ ...f, to: iso || '' }))} /></Field>
          <Button type="submit" variant="dark" icon={Search} disabled={!online || loading}>{t('manage.activity.search')}</Button>
        </div>
      </form>
      {WHAT_CHOICES[form.kind] && <p className="-mt-2 mb-3 text-xs text-stone-500">{t('manage.activity.clicksHint')}</p>}
      {error && <Notice className="mb-3">{error}</Notice>}
      {error && !entries.length ? null : loading && !entries.length ? (
        <SkeletonRows rows={6} pill={false} />
      ) : entries.length === 0 ? (
        <EmptyInset>{t('manage.activity.empty')}</EmptyInset>
      ) : (
        <>
          <RowList>
            {entries.map(e => (
              <Row
                key={rowKey(e)}
                stripe={false}
                selected={open === rowKey(e)}
                onOpen={() => setOpen(open === rowKey(e) ? null : rowKey(e))}
                label={t(`activity.kinds.${kindKey(e.kind)}`, e.kind)}
                leading={<DateRail weekday={weekdayLabel(e.client_ts, lang)} date={dayLabel(e.client_ts)} time={timeWithSeconds(e.client_ts)} />}
                title={<p className="text-sm font-semibold text-stone-900">{t(`activity.kinds.${kindKey(e.kind)}`, e.kind)} <span className="font-normal text-stone-500">{e.source === 'click' ? clickLine(e) : activityLine(e)}</span></p>}
                status={e.level !== 'info' ? <StatusPill tone={LEVEL_TONE[e.level] || 'neutral'}>{t(`manage.activity.levels.${e.level}`)}</StatusPill> : null}
                meta={<>
                  {e.game_n ? <span className="tabular-nums">#{e.game_n}</span> : e.match_external_id ? <span className="break-all">{e.match_external_id}</span> : null}
                  {e.set_index != null && <span className="tabular-nums">{t('activity.set', { n: e.set_index })}</span>}
                  {e.account_email && <span>{e.account_email}</span>}
                  {e.device_id && <span title={e.device_id}>{t('manage.activity.device', { id: shortId(e.device_id) })}</span>}
                  {e.app_version && <span className="tabular-nums">v{e.app_version}</span>}
                  {e.platform && <span>{e.platform}</span>}
                </>}
              >
                {open === rowKey(e) && (
                  <RowExpansion>
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-stone-50 p-3 text-xs text-stone-700">{JSON.stringify(e, null, 2)}</pre>
                  </RowExpansion>
                )}
              </Row>
            ))}
          </RowList>
          {next !== null && (
            <div className="mt-3 flex justify-center">
              <Button variant="secondary" loading={loading} disabled={!online || loading} onClick={() => load(filters, next)}>{t('manage.activity.loadMore')}</Button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
