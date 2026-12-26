import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { settingsApi } from '../../lib/accountApi'
import { usePanelData, useOnline, OfflineBanner, PanelHead, useErrorText } from './common'
import { Notice, SegmentedControl, SkeletonRows, Switch, confirmDialog, dayLabel, toast } from '../../ui'
import { SCHEDULE_REGIONS } from '../../domain/scheduleRegions'

/**
 * Settings (db/021, lib/finalMail.js): OpenVolley's switches, for admins and
 * competition managers. "Send final email": once an official match is closed,
 * its scoresheet PDF goes to the scorer, the referees and the contact of each
 * team's club. Off by default, so nothing goes out while the app is tested;
 * matches closed before it was turned on are never mailed.
 *
 * "Sponsors on clothing" per region (db/069, owner 2026-12-19: "Zurich games
 * no, Innerschweiz yes"): admins every region, a regional admin its own
 * (`sponsorRegions`); the final mail only for admins and competition managers
 * (`finalEmail`).
 */
export default function SettingsPanel({ finalEmail = true, sponsorRegions = false }) {
  const { t } = useTranslation()
  const online = useOnline()
  return (
    <section data-testid="manage-settings">
      <PanelHead title={t('manage.tabs.settings')} />
      <OfflineBanner online={online} />
      {finalEmail && <FinalEmailSetting online={online} />}
      {sponsorRegions && <SponsorRegionsSetting online={online} below={finalEmail} />}
    </section>
  )
}

function FinalEmailSetting({ online }) {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const { data, error, loading, reload } = usePanelData(() => settingsApi.get(), [], { enabled: online })
  const on = data?.settings?.send_final_email === true
  const [busy, setBusy] = useState(false)

  const setFinalEmail = async (next) => {
    if (next) {
      const ok = await confirmDialog({
        title: t('manage.settings.finalEmailOnTitle'),
        message: t('manage.settings.finalEmailOnBody'),
        confirmLabel: t('manage.settings.finalEmailOnConfirm'),
        cancelLabel: t('common.cancel', 'Cancel')
      })
      if (!ok) return
    }
    setBusy(true)
    const res = await settingsApi.setFinalEmail(next)
    setBusy(false)
    if (res.error) {
      toast.error(errorText(res.error))
      return
    }
    toast.success(next ? t('manage.settings.finalEmailIsOn') : t('manage.settings.finalEmailIsOff'))
    reload()
  }

  return (
    <>
      {error && <Notice className="mb-3">{errorText(error)}</Notice>}
      {loading && !data ? <SkeletonRows rows={1} pill={false} /> : (
        <div className="flex items-start gap-3 rounded-lg border border-stone-200 bg-white px-3 py-3">
          <Switch
            checked={on}
            onCheckedChange={setFinalEmail}
            disabled={!online || busy || !data}
            aria-labelledby="final-email-title"
            data-testid="final-email-switch"
          />
          <div className="min-w-0">
            <p id="final-email-title" className="text-sm font-semibold text-stone-900">{t('manage.settings.finalEmail')}</p>
            <p className="mt-0.5 text-xs text-stone-600">{on ? t('manage.settings.finalEmailOnHint') : t('manage.settings.finalEmailOffHint')}</p>
            {data?.settings?.changed_at && (
              <p className="mt-1 text-[11px] text-stone-500">{t('manage.settings.changed')} {dayLabel(data.settings.changed_at, { year: true })}</p>
            )}
            {data && data.mail === false && (
              <p className="mt-1 text-xs font-medium text-amber-800" data-testid="final-email-no-mail">{t('manage.settings.noMail')}</p>
            )}
          </div>
        </div>
      )}
    </>
  )
}

// One Yes / No per region: Yes, the scorer is asked per team in the region's
// schedule games; a match already set up keeps its answer (domain/sponsors.js)
function SponsorRegionsSetting({ online, below }) {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const { data, error, loading } = usePanelData(() => settingsApi.sponsorRegions(), [], { enabled: online })
  const [saved, setSaved] = useState(null)
  const [busy, setBusy] = useState(false)
  const yes = saved ?? data?.yes ?? []
  const regions = data?.editable ? SCHEDULE_REGIONS.filter((r) => data.editable.includes(r.code)) : SCHEDULE_REGIONS

  const choose = async (code, on) => {
    if (busy || !online || yes.includes(code) === on) return
    // Optimistic: the choice shows at once and goes back, with the reason, when the server refuses
    const before = saved
    setSaved(on ? [...yes, code] : yes.filter((c) => c !== code))
    setBusy(true)
    const res = await settingsApi.setSponsorRegion(code, on)
    setBusy(false)
    if (res.error) {
      setSaved(before)
      toast.error(errorText(res.error))
      return
    }
    setSaved(res.data?.yes ?? yes)
    toast.success(t('manage.settings.sponsorsSaved'))
  }

  return (
    <div className={below ? 'mt-6' : undefined} data-testid="manage-sponsor-regions">
      <PanelHead title={t('options.sponsorsOnClothing')} level={2} />
      <p className="-mt-2 mb-3 text-xs text-stone-600">{t('manage.settings.sponsorsHint')}</p>
      {error && <Notice className="mb-3">{errorText(error)}</Notice>}
      {loading && !data ? <SkeletonRows rows={3} pill={false} /> : data && (
        <div className="divide-y divide-stone-100 rounded-lg border border-stone-200 bg-white">
          {regions.map((r) => (
            <div key={r.code} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="min-w-0 flex-1 text-sm text-stone-800">{r.label}</span>
              <SegmentedControl
                ariaLabel={`${r.label}: ${t('options.sponsorsOnClothing')}`}
                value={yes.includes(r.code) ? 'yes' : 'no'}
                onChange={(v) => choose(r.code, v === 'yes')}
                options={[
                  { value: 'yes', label: t('common.yes'), testId: `sponsors-${r.code}-yes` },
                  { value: 'no', label: t('common.no'), testId: `sponsors-${r.code}-no` }
                ]}
                className="w-36 shrink-0"
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
