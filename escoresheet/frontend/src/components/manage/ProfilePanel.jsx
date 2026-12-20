import { useTranslation } from 'react-i18next'
import { CircleCheck, MailCheck } from 'lucide-react'
import ProfileContent from '../auth/ProfileContent'
import RequestAccessForm, { OpenRequestsNote } from '../auth/RequestAccessForm'
import { useAuth } from '../../contexts/AuthContext'

/**
 * The Manager's Profile tab (every signed-in account has it). `askForRole`: an
 * account without a manage tab asks for a role here (OpenVolley only).
 */
export default function ProfilePanel({ askForRole = false, signUpNotes = null }) {
  const { t } = useTranslation()
  const { access } = useAuth()
  const { justSignedUp = false, linkSentTo = null, linkQueued = false } = signUpNotes || {}
  return (
    <div className="max-w-xl">
      {/* what the sign-up of this session said (the account was made here) */}
      {justSignedUp && (
        <p role="status" className="mb-4 flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm font-medium text-green-800">
          <CircleCheck size={16} aria-hidden className="shrink-0 text-green-600" />
          {t('managerSite.accountCreated')}
        </p>
      )}
      {justSignedUp && linkSentTo && (
        <p role="status" data-testid="signup-link-sent" className="mb-4 flex items-start gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-800">
          <MailCheck size={16} aria-hidden className="mt-0.5 shrink-0 text-sky-600" />
          {t(linkQueued ? 'authEmail.signUpLinkQueued' : 'authEmail.signUpLinkSent', { email: linkSentTo })}
        </p>
      )}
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
