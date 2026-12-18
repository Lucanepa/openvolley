import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Copy, LifeBuoy, Send } from 'lucide-react'
import { Button, InfoDot, Notice, Switch, Textarea, cn, toast } from '../ui'
import { db as scorerDb } from '../db/db'
import { diagnosticsState, setDiagnosticsEnabled, exportDiagnostics } from './index'
import { sendSupportLog, supportLogPreview, NOTE_MAX } from './support'

const BTN_OUTLINE = 'inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-stone-300 bg-white px-4 text-sm font-medium text-stone-700 hover:bg-stone-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/60 focus-visible:ring-offset-1'

/**
 * Options > Logs > Diagnostics mode: the switch (this device), the export
 * (desktop: the log folder with diagnostics-<date>.jsonl; elsewhere a .jsonl
 * download of the stored lines) and "Send to support" (support.js: this
 * device's log to OpenVolley's support, only on Send; a reference to quote).
 * A row of the options' settings list; the manager shows it in its Logs
 * dialog (`tool` 'manager', no scorer database).
 */
export default function DiagnosticsSection({ showAlert, testIdPrefix = 'options', tool = 'scorer', app = 'indoor', db = scorerDb }) {
  const { t } = useTranslation()
  const [state, setState] = useState(diagnosticsState)
  const [busy, setBusy] = useState(false)
  const [support, setSupport] = useState(null) // null | { lines, note, sending, reference, error }
  const forced = state.on && (state.source === 'url' || state.source === 'env')
  const fileSink = state.sink === 'file' || (!state.sink && typeof window !== 'undefined' && !!window.__TAURI_INTERNALS__)
  const id = (s) => `${testIdPrefix}-${s}`

  const toggle = async (next) => {
    setBusy(true)
    try {
      setState(await setDiagnosticsEnabled(next, { db }))
    } finally {
      setBusy(false)
    }
  }

  const onExport = async () => {
    try {
      const result = await exportDiagnostics()
      if (result === 'empty') showAlert?.(t('options.diagnosticsEmpty'), 'info')
      else if (!result) showAlert?.(t('options.diagnosticsExportFailed'), 'error')
    } catch (err) {
      console.error('[Options] diagnostics export failed:', err)
      showAlert?.(t('options.diagnosticsExportFailed'), 'error')
    }
  }

  const openSupport = async () => {
    setSupport({ lines: null, note: '' })
    let preview = null
    try { preview = await supportLogPreview() } catch { /* read as empty */ }
    setSupport((s) => (s ? { ...s, lines: preview?.lines ?? 0 } : s))
  }

  const send = async () => {
    setSupport((s) => ({ ...s, sending: true, error: null }))
    const r = await sendSupportLog({ note: support?.note, tool, app })
    setSupport((s) => (s ? { ...s, sending: false, ...(r.reference ? { reference: r.reference, lines: r.lines } : { error: r.error }) } : s))
  }

  const copyReference = async () => {
    try {
      await navigator.clipboard.writeText(support.reference)
      toast.success(t('options.supportLog.copied'))
    } catch { /* the reference stays on screen */ }
  }

  return (
    <div className="flex min-h-12 shrink-0 flex-col items-stretch gap-3 py-3" data-testid={`${testIdPrefix}-diagnostics`}>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          {/* what it records, and what never: in the (i) beside the name */}
          <div className="flex items-center gap-1.5">
            <div id={id('diagnostics-title')} className="text-sm font-semibold text-stone-900">{t('options.diagnosticsMode')}</div>
            <InfoDot title={t('options.diagnosticsModeInfo')} />
          </div>
          {forced && (
            <p className="mt-1 text-xs font-medium text-amber-700">
              {t(state.source === 'env' ? 'options.diagnosticsOnByEnv' : 'options.diagnosticsOnByLink')}
            </p>
          )}
          {/* a support link (?diag=1) only asks: the user switches it on (audit L6) */}
          {state.asked && !state.on && (
            <p className="mt-1 text-xs font-medium text-amber-700" data-testid={id('diagnostics-asked')}>
              {t('options.diagnosticsAskedByLink', 'A support link asks for diagnostics mode. Switch it on only if support asked you to.')}
            </p>
          )}
          <p className="mt-1 text-xs text-stone-500">{t('options.technicalLog')}</p>
        </div>
        <Switch
          size="lg"
          checked={state.on}
          disabled={busy || forced}
          onCheckedChange={toggle}
          aria-labelledby={id('diagnostics-title')}
          className={cn('shrink-0', state.on && 'bg-slate-900')}
          data-testid={id('diagnostics-switch')}
        />
      </div>
      <button type="button" onClick={onExport} className={cn(BTN_OUTLINE, 'w-full')} data-testid={id('diagnostics-export')}>
        {fileSink ? t('options.openLogFolder') : t('options.exportDiagnostics')}
      </button>
      {!support && (
        <button type="button" onClick={openSupport} className={cn(BTN_OUTLINE, 'w-full')} data-testid={id('support-log-open')}>
          <LifeBuoy size={16} aria-hidden />
          {t('options.supportLog.open')}
        </button>
      )}
      {support && (
        <div role="group" aria-labelledby={id('support-log-title')} className="rounded-lg border border-stone-200 bg-stone-50 p-3" data-testid={id('support-log')}>
          <h3 id={id('support-log-title')} className="text-sm font-semibold text-stone-900">{t('options.supportLog.title')}</h3>
          {support.reference ? (
            <div className="mt-2 space-y-2" role="status">
              <p className="text-sm text-stone-700">{t('options.supportLog.sent')}</p>
              <p className="font-mono text-2xl font-semibold tracking-wider text-stone-900 select-all" data-testid={id('support-log-reference')}>{support.reference}</p>
              <p className="text-xs text-stone-600">{t('options.supportLog.quote')}</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" icon={Copy} onClick={copyReference}>{t('options.supportLog.copy')}</Button>
                <Button variant="dark" size="sm" onClick={() => setSupport(null)}>{t('options.supportLog.done')}</Button>
              </div>
            </div>
          ) : (
            <div className="mt-2 space-y-2">
              <p className="text-xs text-stone-600">{t('options.supportLog.what')}</p>
              <p className="text-xs text-stone-600">{t(state.on ? 'options.supportLog.fullOn' : 'options.supportLog.fullOff')}</p>
              {support.lines === 0 && <Notice>{t('options.supportLog.empty')}</Notice>}
              {support.lines > 0 && <p className="text-xs tabular-nums text-stone-500">{t('options.supportLog.lines', { count: support.lines })}</p>}
              {!state.on && !forced && (
                <Button variant="secondary" size="sm" disabled={busy} onClick={async () => { await toggle(true); setSupport(null) }} data-testid={id('support-log-switch-on')}>{t('options.supportLog.switchOn')}</Button>
              )}
              <label className="block text-xs font-medium text-stone-700" htmlFor={id('support-log-note')}>{t('options.supportLog.note')}</label>
              <Textarea
                id={id('support-log-note')}
                size="sm"
                rows={3}
                maxLength={NOTE_MAX}
                value={support.note}
                placeholder={t('options.supportLog.notePlaceholder')}
                onChange={(e) => { const note = e.target.value; setSupport((s) => ({ ...s, note })) }}
              />
              {support.error && <Notice>{t(`options.supportLog.errors.${support.error}`, t('options.supportLog.errors.failed'))}</Notice>}
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="ghost" size="sm" disabled={support.sending} onClick={() => setSupport(null)}>{t('options.supportLog.cancel')}</Button>
                <Button variant="dark" size="sm" icon={Send} loading={support.sending} disabled={!support.lines || support.sending} onClick={send} data-testid={id('support-log-send')}>{t('options.supportLog.send')}</Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
