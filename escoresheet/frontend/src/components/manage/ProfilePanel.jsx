import { useTranslation } from 'react-i18next'
import ProfileContent from '../auth/ProfileContent'
import RequestAccessForm, { OpenRequestsNote } from '../auth/RequestAccessForm'
import { useAuth } from '../../contexts/AuthContext'

/**
 * The Manager's Profile tab (every signed-in account has it). `askForRole`: an
 * account without a manage tab asks for a role here (OpenVolley only).
 */
export default function ProfilePanel({ askForRole = false }) {
  const { t } = useTranslation()
  const { access } = useAuth()
  return (
    <div className="max-w-xl">
      <ProfileContent />
      {askForRole && (
        <div className="mt-6 border-t border-stone-200 pt-4" data-testid="manager-request-roles">
          <OpenRequestsNote requests={access?.requests} />
          <p className="mb-2 text-sm text-stone-600">{t('managerSite.askForRolesBody')}</p>
          <RequestAccessForm />
        </div>
      )}
    </div>
  )
}
