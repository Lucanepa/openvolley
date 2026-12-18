import { useTranslation } from 'react-i18next'

/**
 * What blocks a disabled primary button, in words, all at once, under the
 * button (the amber "!" beside it stays as extra). Renders nothing when
 * nothing is missing.
 */
export default function MissingNote({ items, id, className = '' }) {
  const { t } = useTranslation()
  const list = (items || []).filter(Boolean)
  if (list.length === 0) return null
  return (
    <p id={id} role="status" data-testid={id} className={`m-0 text-xs font-medium text-amber-800 ${className}`}>
      {t('warnings.stillMissing', { list: list.join(', '), defaultValue: 'Still missing: {{list}}' })}
    </p>
  )
}
