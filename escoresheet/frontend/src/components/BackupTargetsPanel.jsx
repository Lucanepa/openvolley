/**
 * Where this match is backed up: Cloud, This device, Removable drive.
 * Match Setup shows it (collapsed), Options can reuse it.
 *
 *  - Cloud: always on while online (no switch; offline it waits and says so).
 *    A test match never reaches the cloud.
 *  - This device: the apps back up every scoring event into their own folder
 *    (made on first use, no question asked). A browser with folder access
 *    (Chrome, Edge) writes into a folder the scorer picks once; a folder from
 *    an earlier session is kept and asks one tap ("Reconnect folder").
 *    Safari and Firefox download a file at set end and match end.
 *  - Removable drive: the desktop app copies every backup file to every USB
 *    stick plugged in (OpenVolley/ made when missing). In Chrome and Edge,
 *    pick a folder on the drive as the folder above. Not on phones, tablets.
 *
 * One of the three has to work before the toss (owner 30.12.2026): online the
 * cloud does; offline (or a match the cloud does not take) this device or a
 * USB stick must be on. `onReady` tells Match Setup; the panel is open and
 * amber until then. A test match asks for nothing.
 *
 * `backup` is what hooks/useAutoBackup returns in App.
 */

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, CheckCircle2 } from 'lucide-react'
import { Switch, cn } from '../ui'
import { timeLabel } from '../ui/format'
import { useStickBackup, getStickAutoEnabled, setStickAutoEnabled } from '../utils/stickBackup'
import { useNativeBackupStatus } from '../utils/nativeBackup'

const BTN = 'inline-flex h-10 items-center justify-center rounded-lg border border-stone-300 bg-white px-3 text-sm font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50'

function useOnline() {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false))
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])
  return online
}

/** Which of the three copies this match gets now (see the top of the file). */
export function backupCopies({ backup, cloud = true, online = true, nativeError = null, stickOn = false, sticks = [], stickAuto = null }) {
  const stickFailed = !!stickAuto && stickAuto.status !== 'ok' && stickAuto.status !== 'noStick'
  return {
    cloud: cloud && online,
    device: backup.nativeMode
      ? !!backup.autoBackupEnabled && !nativeError
      // a browser: the folder picked, or (no folder access) its downloads
      : backup.hasFileSystemAccess ? !!backup.autoBackupEnabled && !!backup.backupDirName && !backup.needsReconnect : true,
    // copies of this device's files: nothing to copy with it off
    drive: backup.platform === 'tauri' && !!backup.autoBackupEnabled && stickOn && sticks.length > 0 && !stickFailed
  }
}

function Line({ title, hint, status, children }) {
  return (
    <div className="flex flex-col gap-1.5 border-t border-stone-100 py-3 first:border-t-0">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="min-w-[11rem] flex-1">
          <div className="text-sm font-semibold text-stone-900">{title}</div>
          {status && <div className="text-xs text-stone-600">{status}</div>}
        </div>
        {children}
      </div>
      {hint && <div className="text-[11px] leading-snug text-stone-500">{hint}</div>}
    </div>
  )
}

export default function BackupTargetsPanel({ backup, test = false, cloud = true, offlineMode = false, onReady = null, globalKey = null, globalPin = null, className }) {
  const { t } = useTranslation()
  const online = useOnline() && !offlineMode
  const nativeStatus = useNativeBackupStatus()
  const stick = useStickBackup({ poll: !!backup?.platform && backup.platform === 'tauri' })
  const [stickOn, setStickOn] = useState(() => getStickAutoEnabled())
  const copies = backup ? backupCopies({ backup, cloud: cloud && !test, online, nativeError: nativeStatus.error, stickOn, sticks: stick.sticks || [], stickAuto: stick.auto }) : null
  const ready = !copies || test || copies.cloud || copies.device || copies.drive
  useEffect(() => { onReady?.(ready) }, [ready, onReady])
  // open until a copy is sure; then as the scorer leaves it
  const [open, setOpen] = useState(!ready)
  useEffect(() => { if (!ready) setOpen(true) }, [ready])
  if (!backup) return null
  const working = [copies.cloud && t('backupTargets.cloud'), copies.device && t('backupTargets.device'), copies.drive && t('backupTargets.drive')].filter(Boolean)

  const tauri = backup.platform === 'tauri'
  const capacitor = backup.platform === 'capacitor'
  const folderMode = backup.hasFileSystemAccess
  const sticks = stick.sticks || []
  const auto = stick.auto

  const folderOn = !!backup.autoBackupEnabled && !!backup.backupDirName
  const localStatus = backup.nativeMode
    ? (backup.autoBackupEnabled ? ([nativeStatus.folder || t('backupTargets.preparing'), nativeStatus.lastBackup && t('backupTargets.savedAt', { time: timeLabel(nativeStatus.lastBackup) })].filter(Boolean).join(' · ')) : t('backupTargets.off'))
    : folderMode
      ? (backup.needsReconnect ? t('backupTargets.folderReconnect', { name: backup.backupDirName })
        : folderOn ? [t('backupTargets.folderIs', { name: backup.backupDirName }), backup.lastBackup && t('backupTargets.savedAt', { time: timeLabel(backup.lastBackup) })].filter(Boolean).join(' · ') : t('backupTargets.folderNone'))
      : t('backupTargets.downloads')

  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className={cn('rounded-xl border bg-white px-4 shadow-sm', ready ? 'border-stone-200' : 'border-amber-400', className)} data-testid="backup-targets" data-ready={ready}>
      <summary className="flex min-h-12 cursor-pointer items-center justify-between gap-3 text-sm font-semibold text-stone-900">
        <span>{t('backupTargets.title')}</span>
        {ready ? (
          <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-stone-600">
            <CheckCircle2 size={16} aria-hidden="true" className="shrink-0 text-emerald-700" />
            <span className="min-w-0">{working.join(' · ')}</span>
          </span>
        ) : (
          <span role="alert" className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-amber-800">
            <AlertTriangle size={16} aria-hidden="true" className="shrink-0" />
            {t('backupTargets.needOne', 'Turn one on')}
          </span>
        )}
      </summary>
      <div className="pb-2">
        <Line
          title={t('backupTargets.cloud')}
          status={globalKey ? (online ? t('backupTargets.cloudGlobal', 'On: the backup and the finished scoresheet, no account') : t('backupTargets.cloudOffline')) : test ? t('backupTargets.cloudTest') : !cloud ? t('connectionStatus.signInToSyncHint') : online ? t('backupTargets.cloudOn') : t('backupTargets.cloudOffline')}
          hint={globalKey ? t('backupTargets.cloudGlobalHint', "Stored online under this backup code, encrypted with the referee PIN. Keep both: together they restore the match.") : t('backupTargets.cloudHint')}
        >
          {globalKey ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <code className="break-all rounded-md bg-stone-100 px-2 py-1 text-xs" data-testid="backup-global-code">{globalKey}</code>
              {/* the online backup opens with it (utils/backupFile): kept with the code */}
              {globalPin ? <code className="rounded-md bg-stone-100 px-2 py-1 text-xs" data-testid="backup-global-pin" title={t('backupTargets.refereePin', 'Referee PIN')}>{t('backupTargets.refereePin', 'Referee PIN')} {globalPin}</code> : null}
              <button type="button" className={BTN} data-testid="backup-global-copy" onClick={() => { try { navigator.clipboard?.writeText(globalKey) } catch { /* no clipboard */ } }}>{t('backupTargets.copyCode', 'Copy')}</button>
            </div>
          ) : null}
        </Line>

        <Line title={t('backupTargets.device')} status={localStatus} hint={capacitor ? t('backupTargets.deviceAndroid') : undefined}>
          {/* on: asks for the folder (useAutoBackup setDeviceBackup) */}
          {(backup.nativeMode || folderMode) && (
            <div className="flex shrink-0 items-center gap-2">
              {folderMode && backup.needsReconnect && (
                <button type="button" className={BTN} onClick={() => { backup.toggleAutoBackup(true); backup.reconnectBackupDir() }} data-testid="backup-reconnect">{t('backupTargets.reconnect')}</button>
              )}
              <Switch size="lg" checked={backup.nativeMode ? !!backup.autoBackupEnabled : folderOn} onCheckedChange={(v) => backup.setDeviceBackup(!!v)} aria-label={t('backupTargets.device')} />
            </div>
          )}
        </Line>

        {/* the desktop app: every USB stick by itself. A browser: a folder on the drive, picked above; a phone or tablet has none */}
        {tauri && <Line
          title={t('backupTargets.drive')}
          status={
            !stickOn ? t('backupTargets.off')
                : sticks.length ? sticks.map(s => s.label).join(', ') + (auto?.status === 'ok' ? ` · ${t('backupTargets.driveCopied', { time: auto.at.toLocaleTimeString() })}` : '')
                  : t('backupTargets.driveNone')
          }
          hint={t('backupTargets.driveHint')}
        >
          {tauri && (
            <Switch
              size="lg"
              checked={stickOn}
              onCheckedChange={(v) => { setStickOn(!!v); setStickAutoEnabled(!!v) }}
              aria-label={t('backupTargets.drive')}
            />
          )}
        </Line>}
        {(backup.backupError || (backup.nativeMode && backup.autoBackupEnabled && nativeStatus.error)) && (
          <div role="alert" className="rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-xs text-red-700">{backup.backupError || nativeStatus.error}</div>
        )}
        {tauri && auto && auto.status !== 'ok' && auto.status !== 'noStick' && stickOn && (
          <div role="alert" className="rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-xs text-red-700" data-testid="stick-auto-error">
            {t('backupTargets.driveFailed')} {auto.error || auto.results?.find(r => !r.ok)?.message || ''}
          </div>
        )}
      </div>
    </details>
  )
}
