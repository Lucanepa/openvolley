import { useTranslation } from 'react-i18next'
import { Select, cn, FOCUS_RING } from '../ui'

export const LANGUAGES = [
  { code: 'en', short: 'EN', name: 'English' },
  { code: 'de', short: 'DE', name: 'Deutsch' },
  { code: 'de-CH', short: 'DE-CH', name: 'Schweizerdeutsch' },
  { code: 'fr', short: 'FR', name: 'Français' },
  { code: 'it', short: 'IT', name: 'Italiano' }
]

// The small language menu of the pages without a header menu (manager, scoresheet archive)
export default function LanguageSelect({ compact = false }) {
  const { t, i18n } = useTranslation()
  const label = t('managerSite.language')
  const current = LANGUAGES.some(l => l.code === i18n.language) ? i18n.language : 'en'
  return (
    <Select
      aria-label={label}
      title={label}
      value={current}
      onChange={e => i18n.changeLanguage(e.target.value)}
      className={cn('border-stone-200 pl-2.5 pr-7 text-xs leading-[34px] font-medium text-stone-600 transition-colors hover:bg-stone-100 focus:ring-0', FOCUS_RING)}
    >
      {LANGUAGES.map(l => <option key={l.code} value={l.code}>{compact ? l.short : l.name}</option>)}
    </Select>
  )
}
