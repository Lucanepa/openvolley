import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check } from 'lucide-react'
import { useAuth } from '../../contexts/AuthContext'
import { confirmationLinkQueued, confirmationLinkSent, needsEmailConfirmation } from './signUpResult'
import { licenceInput, licenceOk, licenceValue } from './licenceNumber'
import SignUpRequestsFields from './SignUpRequestsFields'
import { fetchPublicClubs } from '../../lib/accountApi'
import { emptyRequestChoice, requestChoiceProblem, signUpRequestsOf } from '../../domain/signUpRequests'
import { Button, cn, Field, FOCUS_RING, Input, Select } from '../../ui'
import { LegalSentence } from '../../legal/LegalLinks'

export const MIN_PASSWORD_LENGTH = 10

/**
 * The sign-up form: first and last name, country, email, password +
 * confirmation and the licence number (4 to 7 digits), all required. No date
 * of birth (owner 2026-11-19); the licence number is required since
 * 23.11.2026 ("have registered people insert their licence n in
 * registration"; the server refuses a sign-up without one). Accounts are
 * made on manager.openvolley.app only; the scorer apps link there
 * (CreateAccountLink).
 *
 * Our backend lets a new account sign in at once: it either confirms the
 * address at sign-up (no mail server) or mails a confirmation link
 * (`email_confirmation: 'sent'`, see ./signUpResult). The user is signed in
 * right away and `onSignedUp({ signedIn: true, linkSentTo })` runs, with
 * `linkSentTo` the address the link went to (null when none was mailed); the
 * page then follows the account (pending -> waiting for approval) and says where
 * the link went. Otherwise the form shows "check your email" (or where the
 * link went, or "you can sign in now") with a sign-in button.
 *
 * @param {object} props
 * @param {(result: { signedIn: boolean, confirmByEmail: boolean, linkSentTo: string | null }) => void} [props.onSignedUp]
 * @param {() => void} [props.onSwitchToLogin] "Already have an account? Sign in"
 * @param {string} [props.existingAccountMessage] shown instead of the server's
 *   text when the address already has an account (the OpenBeach manager:
 *   "sign in with your existing password to join OpenBeach")
 * @param {boolean} [props.askRoles] OpenVolley's sign-up (db/025): "What do you
 *   do?" (scorer, referee, team manager / coach, club manager, with the club
 *   and teams), sent as the sign-up's `requests`. Optional for the user;
 *   nothing is granted until an approver says yes.
 */
export default function SignUpForm({ onSignedUp, onSwitchToLogin, existingAccountMessage, askRoles = false }) {
  const { t } = useTranslation()
  const { signUp, signIn } = useAuth()

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [country, setCountry] = useState('CHE')
  // The licence number (db/048): required (owner 23.11.2026), digits only
  const [licence, setLicence] = useState('')
  const [licenceError, setLicenceError] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  const [confirmByEmail, setConfirmByEmail] = useState(false)
  const [linkSentTo, setLinkSentTo] = useState(null)
  const [linkQueued, setLinkQueued] = useState(false)
  // db/025: what the account asks for, and the clubs to pick from
  const [choice, setChoice] = useState(emptyRequestChoice)
  const [choiceProblem, setChoiceProblem] = useState(null)
  const [clubs, setClubs] = useState(null)
  const [clubsFailed, setClubsFailed] = useState(false)
  const loadClubs = useCallback(async () => {
    const res = await fetchPublicClubs()
    if (res?.error || !Array.isArray(res?.data?.clubs)) {
      setClubs([])
      setClubsFailed(true)
      return
    }
    setClubsFailed(false)
    // db/065: the region and number for the pickers' filter
    setClubs(res.data.clubs.map((c) => ({ id: c.id, name: c.name, region: c.region ?? null, sv_club_number: c.sv_club_number ?? null, teams: Array.isArray(c.teams) ? c.teams : [] })))
  }, [])
  useEffect(() => {
    if (askRoles) loadClubs()
  }, [askRoles, loadClubs])

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')

    if (!firstName.trim() || !lastName.trim()) {
      setError(t('auth.nameRequired'))
      return
    }
    if (!licenceValue(licence)) {
      setLicenceError(t('auth.licenceNumberRequired'))
      return
    }
    if (!licenceOk(licence)) {
      setLicenceError(t('auth.licenceNumberInvalid'))
      return
    }
    if (password !== confirmPassword) {
      setError(t('auth.passwordsDoNotMatch', 'Passwords do not match'))
      return
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(t('auth.passwordTooShort', 'Password must be at least 10 characters'))
      return
    }
    const problem = askRoles ? requestChoiceProblem(choice) : null
    setChoiceProblem(problem)
    if (problem) {
      setError(t(problem.key))
      return
    }
    const requests = askRoles ? signUpRequestsOf(choice) : []

    setLoading(true)
    const { data: signUpData, error: signUpError } = await signUp(email.trim(), password, {
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      country,
      licenceNumber: licenceValue(licence)
    }, { requests })

    if (signUpError) {
      // a club or team picked here is gone meanwhile (the server refuses the
      // whole sign-up): the list again, and the user picks again
      const requestRefused = requests.length > 0 && signUpError.code === 'validation_failed' && /club|team|request/i.test(String(signUpError.message || ''))
      if (requestRefused) {
        setError(t('access.requests.signUpRefused'))
        setChoice(emptyRequestChoice())
        loadClubs()
      } else if (signUpError.code === 'licence_required') {
        setLicenceError(t('auth.licenceNumberRequired'))
      } else {
        setError(existingAccountMessage && signUpError.code === 'user_already_exists' ? existingAccountMessage : signUpError.message)
      }
      setLoading(false)
      return
    }

    // The backend confirms the account at sign-up, or mails a link and lets it
    // sign in anyway: sign the user in right away. Only an account the server
    // will not let in before the confirmation gets the "check your email" step.
    const mustConfirm = needsEmailConfirmation(signUpData)
    // A confirmation link went out, but the account may sign in already
    // ... or holds it back for its hourly budget (the app is told, not "sent")
    const queued = confirmationLinkQueued(signUpData)
    const sentTo = confirmationLinkSent(signUpData) || queued ? email.trim() : null
    setConfirmByEmail(mustConfirm)
    setLinkSentTo(sentTo)
    setLinkQueued(queued)
    if (!mustConfirm) {
      const { error: signInError } = await signIn(email.trim(), password)
      if (!signInError) {
        setLoading(false)
        onSignedUp?.({ signedIn: true, confirmByEmail: false, linkSentTo: sentTo, linkQueued: queued })
        return
      }
    }
    setSuccess(true)
    setLoading(false)
    onSignedUp?.({ signedIn: false, confirmByEmail: mustConfirm, linkSentTo: sentTo, linkQueued: queued })
  }

  if (success) {
    return (
      <div className="py-2 text-center" data-testid="signup-done">
        <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-green-50 text-green-600">
          <Check size={26} strokeWidth={2.25} aria-hidden="true" />
        </div>
        <p className="mb-1 text-sm font-semibold text-stone-900">{t('auth.accountCreated', 'Account created successfully!')}</p>
        <p className="text-sm text-stone-600">
          {confirmByEmail
            ? t('auth.checkEmail', 'Check your email to confirm your account')
            : linkSentTo
              ? t(linkQueued ? 'authEmail.signUpLinkQueued' : 'authEmail.signUpLinkSent', { email: linkSentTo })
              : t('auth.accountReady', 'Your account is ready. You can sign in now.')}
        </p>
        {onSwitchToLogin && (
          <Button variant="hero" block onClick={onSwitchToLogin} className="mt-5">
            {t('auth.signIn', 'Sign in')}
          </Button>
        )}
      </div>
    )
  }

  return (
    <>
      {error && (
        <p role="alert" className="mb-4 rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      <form onSubmit={handleSubmit} className="space-y-3" data-testid="signup-form">
        {/* Two per row on a wide screen, one per row in portrait / on a phone */}
        <div className="grid grid-cols-2 gap-3 stack:grid-cols-1">
          <Field label={t('auth.firstName', 'First name')}>
            <Input size="lg" type="text" value={firstName} onChange={e => setFirstName(e.target.value)} autoComplete="given-name" required maxLength={80} />
          </Field>
          <Field label={t('auth.lastName', 'Last name')}>
            <Input size="lg" type="text" value={lastName} onChange={e => setLastName(e.target.value)} autoComplete="family-name" required maxLength={80} />
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-3 stack:grid-cols-1">
          <Field label={t('auth.country', 'Country')}>
            {/* Switzerland only for now (owner's decision); more countries go in options */}
            <Select
              size="lg"
              block
              value={country}
              onChange={e => setCountry(e.target.value)}
              options={[{ value: 'CHE', label: 'CHE' }]}
            />
          </Field>
          <Field label={t('auth.licenceNumber')} hint={t('auth.licenceNumberHint')} error={licenceError}>
            <Input
              size="lg"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              value={licence}
              onChange={e => { setLicence(licenceInput(e.target.value)); setLicenceError('') }}
              autoComplete="off"
              required
              aria-required="true"
              data-testid="signup-licence"
            />
          </Field>
        </div>

        <Field label={t('auth.email', 'Email')}>
          <Input size="lg" type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" required />
        </Field>

        <Field label={t('auth.password', 'Password')}>
          <Input size="lg" type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" required />
        </Field>

        <Field label={t('auth.confirmPassword', 'Confirm password')}>
          <Input size="lg" type="password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} autoComplete="new-password" required />
        </Field>

        {askRoles && (
          <SignUpRequestsFields
            value={choice}
            onChange={(next) => { setChoice(next); setChoiceProblem(null); setError('') }}
            clubs={clubs}
            clubsFailed={clubsFailed}
            problem={choiceProblem}
          />
        )}

        {/* Free service: no tick box, but the sentence and the links (owner's decision) */}
        <LegalSentence i18nKey="legal.signUpConsent" data-testid="signup-legal" className="!mt-4 text-xs leading-relaxed text-stone-500" />
        <Button variant="hero" block type="submit" disabled={loading} loading={loading} className="!mt-3">
          {loading ? t('auth.creatingAccount', 'Creating account...') : t('auth.createAccount', 'Create account')}
        </Button>
      </form>

      <p className="mt-3 text-xs text-stone-500">{t('access.signUpPendingNote')}</p>

      {onSwitchToLogin && (
        <div className="mt-4 border-t border-stone-100 pt-4 text-center text-sm text-stone-500">
          {t('auth.haveAccount', 'Already have an account?')}{' '}
          <button
            type="button"
            onClick={onSwitchToLogin}
            className={cn('min-h-11 rounded px-1 font-medium text-red-600 underline decoration-red-300 underline-offset-2 transition-colors hover:text-red-700 hover:decoration-red-500', FOCUS_RING)}
          >
            {t('auth.signIn', 'Sign in')}
          </button>
        </div>
      )}
    </>
  )
}
