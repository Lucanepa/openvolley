import { Suspense, lazy, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, ChevronDown, ChevronRight, ExternalLink, FileText, PlayCircle } from 'lucide-react'
import { FOCUS_RING } from '../../ui/Button.jsx'
import { cn } from '../../ui/cn.js'
import { openAppWindow } from '../../utils/openAppWindow'
import { VIDEO_LANGUAGES, supportPageUrl } from './helpSections'
import { HELP_FILES_CHANGED_EVENT, formatBytes, guideLanguage, readSavedHelpFiles } from '../../lib/helpFiles'
// The viewer (and pdf.js behind it) loads when a guide is opened: the help
// panel is on every page, the referee and bench apps' too. Its chunk is in
// the service worker's precache (web) and in the apps' bundle (offline).
const HelpFileViewer = lazy(() => import('./HelpFileViewer'))

// The walkthrough as one video on the website ("Your first match"): it has no help section
const FIRST_MATCH = 'first-match'

const titleIn = (title, lang, fallback) => title?.[lang] || title?.en || fallback

// 372.4 -> 6:12
function formatDuration(sec) {
  const s = Math.floor(Number(sec) || 0)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * The help's "Guides" (owner 28./29.11.2026): the guide PDFs Prepare for
 * offline saved on this device (lib/helpFiles.js), in the app's language
 * (else English), and "Your first match" when the videos are saved too. A row
 * opens the saved copy in the app (HelpFileViewer), with or without internet.
 * Nothing saved: online, the guides on openvolley.app; offline, how to save
 * them. At the end of every screen's help, folded.
 */
export default function OfflineGuides({ open = true, online = true }) {
  const { t, i18n } = useTranslation()
  const lang = i18n?.resolvedLanguage || i18n?.language || 'en'
  const listId = useId()
  const [held, setHeld] = useState(null)
  const [expanded, setExpanded] = useState(false)
  const [viewing, setViewing] = useState(null)
  const listRef = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    let live = true
    const read = () => { readSavedHelpFiles({ lang }).then((h) => { if (live) setHeld(h) }).catch(() => {}) }
    read()
    window.addEventListener(HELP_FILES_CHANGED_EVENT, read)
    return () => {
      live = false
      window.removeEventListener(HELP_FILES_CHANGED_EVENT, read)
    }
  }, [open, lang])

  // each opening of the help starts folded
  useEffect(() => { if (!open) { setExpanded(false); setViewing(null) } }, [open])
  // opened at the end of the help: its list scrolls into view
  useEffect(() => {
    if (expanded) listRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [expanded])

  if (!held) return null
  const want = guideLanguage(lang)
  const firstMatch = held.videos.find((v) => v.id === FIRST_MATCH) || null
  const count = held.guides.length
  const summary = count
    ? t('offlinePrep.guides.onDevice', { count, size: formatBytes(held.guides.reduce((n, g) => n + g.bytes, 0), t) })
    : online ? t('offlinePrep.guides.onSite') : t('offlinePrep.detail.helpNone')
  const openSite = () => openAppWindow(supportPageUrl('guides', lang))

  return (
    <section data-testid="help-guides" data-count={count} className="mx-2 mt-3 mb-2 rounded-xl border border-stone-200/70 bg-stone-50/60">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((v) => !v)}
        data-testid="help-guides-toggle"
        className={cn('flex min-h-12 w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left', FOCUS_RING)}
      >
        <BookOpen size={18} aria-hidden="true" className="shrink-0 text-stone-400" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-stone-900">{t('offlinePrep.guides.title')}</span>
          <span className="mt-0.5 block text-xs tabular-nums text-stone-600">{summary}</span>
        </span>
        <ChevronDown size={16} aria-hidden="true" className={cn('shrink-0 text-stone-400 transition-transform', expanded && 'rotate-180')} />
      </button>
      {expanded && (
        <div id={listId} ref={listRef} className="px-2 pb-2">
          {(count > 0 || firstMatch) && (
            <ul className="m-0 list-none divide-y divide-stone-100 rounded-lg bg-white p-0">
              {held.guides.map((g) => {
                const title = titleIn(g.title, want, g.key)
                const other = g.lang !== want ? VIDEO_LANGUAGES.find((v) => v.lang === g.lang)?.label || g.lang : null
                return (
                  <li key={g.key}>
                    <button
                      type="button"
                      onClick={() => setViewing({ kind: 'pdf', url: g.url, title })}
                      data-testid={`help-guide-${g.key}`}
                      className={cn('flex min-h-12 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left transition-colors hover:bg-stone-50', FOCUS_RING)}
                    >
                      <FileText size={16} aria-hidden="true" className="shrink-0 text-stone-400" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm text-stone-800">{title}</span>
                        <span className="block text-[11px] tabular-nums text-stone-500">
                          {[t('offlinePrep.guides.pdf'), formatBytes(g.bytes, t), other].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-stone-300" />
                    </button>
                  </li>
                )
              })}
              {firstMatch && (
                <li>
                  <button
                    type="button"
                    onClick={() => setViewing({
                      kind: 'video',
                      url: firstMatch.url,
                      title: titleIn(firstMatch.title, want, FIRST_MATCH),
                      poster: firstMatch.poster,
                      track: firstMatch.track ? { ...firstMatch.track, label: VIDEO_LANGUAGES.find((v) => v.lang === firstMatch.track.lang)?.label } : null
                    })}
                    data-testid="help-guide-first-match"
                    className={cn('flex min-h-12 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left transition-colors hover:bg-stone-50', FOCUS_RING)}
                  >
                    <PlayCircle size={16} aria-hidden="true" className="shrink-0 text-stone-400" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm text-stone-800">{titleIn(firstMatch.title, want, FIRST_MATCH)}</span>
                      <span className="block text-[11px] tabular-nums text-stone-500">
                        {[t('offlinePrep.guides.video'), firstMatch.durationSec ? formatDuration(firstMatch.durationSec) : null, formatBytes(firstMatch.bytes, t)].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-stone-300" />
                  </button>
                </li>
              )}
            </ul>
          )}
          {count === 0 && <p className="m-0 px-1 pt-1 text-xs leading-relaxed text-stone-600">{t('offlinePrep.guides.howTo')}</p>}
          {online && (
            <button
              type="button"
              onClick={openSite}
              className={cn('mt-1.5 inline-flex h-9 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-stone-700 transition-colors hover:bg-stone-100', FOCUS_RING)}
            >
              <ExternalLink size={15} aria-hidden="true" className="text-stone-400" />
              {t('offlinePrep.guides.allOnSite')}
            </button>
          )}
        </div>
      )}
      {viewing && (
        <Suspense fallback={null}>
          <HelpFileViewer file={viewing} onClose={() => setViewing(null)} />
        </Suspense>
      )}
    </section>
  )
}
