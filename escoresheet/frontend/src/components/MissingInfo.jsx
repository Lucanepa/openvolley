import { useTranslation } from 'react-i18next'
import { cn } from '../ui/cn.js'
import { useInfoPopover } from '../ui/infoPopover.js'

/**
 * What still blocks a page's main button (missing, wrong): a round "!" at its
 * left, a tap lists it all (owner 30.12.2026: the button keeps its place, no
 * sentence beside it). Nothing when nothing is missing. In a `relative` box
 * around the button it takes no room (`floating`).
 */
export default function MissingInfo({ items, id, floating = false, className }) {
  const { t } = useTranslation()
  const { open, wrapRef, triggerProps, panelProps } = useInfoPopover({ maxWidth: 340 })
  const list = (items || []).filter(Boolean)
  if (!list.length) return null
  return (
    <span ref={wrapRef} className={cn('ov-kit inline-flex shrink-0', floating ? 'absolute right-full top-1/2 mr-2.5 -translate-y-1/2' : 'relative', className)}>
      <button
        {...triggerProps}
        aria-label={t('warnings.clickForDetails')}
        title={t('warnings.clickForDetails')}
        data-testid={id}
        className="relative box-border inline-flex h-8 w-8 items-center justify-center rounded-full border border-amber-300 bg-amber-100 p-0 text-sm font-bold text-amber-800 transition-colors before:absolute before:-inset-1.5 before:content-[''] hover:bg-amber-200"
      >
        !
      </button>
      {open && (
        <span {...panelProps} className="z-[1100] block w-max whitespace-normal rounded-xl border border-amber-200 bg-white px-3.5 py-2.5 text-left text-xs font-normal leading-normal text-stone-700 shadow-xl">
          <span className="mb-1.5 block font-semibold text-amber-800">{t('warnings.missingRequired')}</span>
          {list.map((item, i) => <span key={i} className="block">• {item}</span>)}
        </span>
      )}
    </span>
  )
}
