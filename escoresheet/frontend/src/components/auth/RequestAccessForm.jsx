import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { UserPlus } from 'lucide-react'
import { useAuth } from '../../contexts/AuthContext'
import { errorKeyOf, fetchPublicClubs } from '../../lib/accountApi'
import { emptyRequestChoice, requestChoiceProblem, requestPartLabel, signUpRequestsOf, sortRequestParts } from '../../domain/signUpRequests'
import SignUpRequestsFields from './SignUpRequestsFields'
import KitModal from '../manage/KitModal'
import { Button, toast } from '../../ui'

/**
 * What the account asked for and is still open, with who approves it. Nothing
 * when nothing is open.
 */
export function OpenRequestsNote({ requests }) {
  const { t } = useTranslation()
  if (!requests?.length) return null
  return (
    <div role="status" data-testid="manager-open-requests" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <p className="font-medium">{t('access.requests.yourRequest')}</p>
      <ul className="mt-1 list-disc pl-5">
        {sortRequestParts(requests).map((p) => <li key={p.id}>{requestPartLabel(p, t)}</li>)}
      </ul>
      <p className="mt-1.5 text-xs text-amber-800">{t('access.requests.yourRequestBody')}</p>
    </div>
  )
}

/**
 * Ask for roles while signed in (POST /api/account/requests): the same
 * "What do you do?" picker as the sign-up. Nothing is granted here: an admin,
 * a regional admin, a club manager or a team manager approves it.
 */
export default function RequestAccessForm({ className = '', onRequested }) {
  const { t } = useTranslation()
  const { requestAccess } = useAuth()
  const [choice, setChoice] = useState(emptyRequestChoice)
  const [problem, setProblem] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [clubs, setClubs] = useState(null)
  const [clubsFailed, setClubsFailed] = useState(false)

  useEffect(() => {
    let live = true
    const load = async () => {
      const res = await fetchPublicClubs()
      if (!live) return
      if (res?.error || !Array.isArray(res?.data?.clubs)) {
        setClubs([])
        setClubsFailed(true)
        return
      }
      setClubs(res.data.clubs.map((c) => ({ id: c.id, name: c.name, region: c.region ?? null, sv_club_number: c.sv_club_number ?? null, teams: Array.isArray(c.teams) ? c.teams : [] })))
    }
    load()
    return () => { live = false }
  }, [])

  const submit = async (e) => {
    e.preventDefault()
    const found = requestChoiceProblem(choice)
    setProblem(found)
    if (found) {
      setError(t(found.key))
      return
    }
    setBusy(true)
    setError('')
    const res = await requestAccess(signUpRequestsOf(choice))
    setBusy(false)
    if (res?.error) {
      // a validation refusal (400/422) names what is wrong: the server's words
      const validation = res.error.status === 400 || res.error.status === 422
      setError(validation && res.error.message ? res.error.message : t(errorKeyOf(res.error)))
      return
    }
    setChoice(emptyRequestChoice())
    toast.success(t('access.requests.sent'))
    onRequested?.(res?.data)
  }

  return (
    <form onSubmit={submit} className={className} noValidate data-testid="request-access-form">
      <SignUpRequestsFields
        value={choice}
        onChange={(next) => { setChoice(next); setProblem(null); setError('') }}
        clubs={clubs}
        clubsFailed={clubsFailed}
        problem={problem}
      />
      {error && <p role="alert" className="mt-2 text-xs font-medium text-red-600">{error}</p>}
      <Button type="submit" size="md" block loading={busy} disabled={busy} className="mt-3">
        {t('access.requests.send')}
      </Button>
    </form>
  )
}

/** The request form in a dialog (user menu "Ask for access"), for a signed-in account. */
export function RequestAccessModal({ open, onClose }) {
  const { t } = useTranslation()
  const { access } = useAuth()
  return (
    <KitModal open={open} onClose={onClose} decision title={t('manage.menuAskAccess')} icon={UserPlus} closeLabel={t('common.close', 'Close')}>
      <p className="mb-3 text-sm text-stone-600">{t('access.requests.askBody')}</p>
      <OpenRequestsNote requests={access?.requests} />
      <RequestAccessForm onRequested={() => onClose?.()} />
    </KitModal>
  )
}
