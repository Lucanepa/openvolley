import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { clubsApi } from '../../lib/accountApi'
import { usePanelData } from './common'
import { Field, Select, cn, FOCUS_RING } from '../../ui'

/**
 * A club's managers on its page (db/020; owner 2026-11-11: "managers can be
 * picked from members of that club"). Invite links are gone (owner 19.12.2026):
 * a manager is picked only from the accounts already linked to the club.
 *
 *   picked      the managers as they will be saved: [{ user_id, email, name }]
 *   onChange    the new list (the club page saves it with the club)
 *
 * "Add a manager" lists the accounts linked to the club (its scorers, the
 * managers of its teams, its managers: GET .../manager-candidates). A new
 * club has no accounts yet: save it first.
 */
export default function ClubManagersField({ club, picked, onChange, disabled = false }) {
  const { t } = useTranslation()
  const clubId = club?.id || null
  const found = usePanelData(() => clubsApi.managerCandidates(clubId), [clubId], { enabled: !!clubId })
  const candidates = found.data?.candidates || []
  const pickedIds = new Set(picked.map((m) => m.user_id))
  const open = candidates.filter((c) => !pickedIds.has(c.id))

  const viaText = (via) => (via || []).map((v) => t(`manage.clubs.via.${v}`)).join(', ')
  const add = (id) => {
    const c = candidates.find((x) => x.id === id)
    if (c) onChange([...picked, { user_id: c.id, email: c.email, name: c.name }])
  }
  const remove = (id) => onChange(picked.filter((m) => m.user_id !== id))

  return (
    <Field label={t('manage.clubs.managers')} hint={t('manage.clubs.managersPickHint')}>
      <div className="space-y-2" data-testid="club-managers">
        {picked.length > 0 ? (
          <ul className="flex flex-wrap gap-1.5" data-testid="club-managers-picked">
            {picked.map((m) => (
              <li key={m.user_id} className="inline-flex max-w-full items-center gap-1 rounded-full border border-stone-200 bg-stone-50 py-0.5 pl-2.5 pr-1 text-xs text-stone-700">
                <span className="truncate" title={m.email}>{m.name ? `${m.name} · ${m.email}` : m.email}</span>
                <button
                  type="button"
                  onClick={() => remove(m.user_id)}
                  disabled={disabled}
                  aria-label={t('manage.clubs.removeManager', { name: m.name || m.email })}
                  className={cn('inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-stone-500 hover:bg-stone-200 hover:text-stone-800', FOCUS_RING)}
                >
                  <X size={12} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-stone-500">{t('manage.clubs.noManagers')}</p>
        )}

        {clubId ? (
          open.length > 0 ? (
            <Select
              size="md"
              block
              value=""
              onChange={(e) => add(e.target.value)}
              disabled={disabled}
              aria-label={t('manage.clubs.addManager')}
              placeholder={t('manage.clubs.addManager')}
              options={open.map((c) => ({ value: c.id, label: `${c.name ? `${c.name} · ${c.email}` : c.email} (${viaText(c.via)})` }))}
              data-testid="club-manager-pick"
            />
          ) : (
            !found.loading && <p className="text-xs text-stone-500">{candidates.length ? t('manage.clubs.allPicked') : t('manage.clubs.noCandidates')}</p>
          )
        ) : (
          <p className="text-xs text-stone-500">{t('manage.clubs.saveFirst')}</p>
        )}
      </div>
    </Field>
  )
}
