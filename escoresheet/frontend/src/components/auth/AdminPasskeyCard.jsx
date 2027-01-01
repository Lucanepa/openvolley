import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Fingerprint } from 'lucide-react'
import { useAuth } from '../../contexts/AuthContext'
import { apiAuth } from '../../lib/apiClient'
import { isPasskeyCancel, markPasskeyHere, runPasskeySetUp, runPasskeySignIn } from '../../lib/passkeys'
import { Button, Field, Input, toast } from '../../ui'
import { passkeyErrorText } from './passkeyErrors'

/**
 * The console of an account whose admin rights need a passkey on this session
 * (ADMIN_PASSKEY_REQUIRED, backend db/072): "Use passkey" confirms the session
 * with one (reauth), "Set up passkey" adds one with the password and the code
 * mailed to the address: the first one, or one for this device when the
 * account's passkey does not work here. The access is read again after either.
 */
export default function AdminPasskeyCard() {
  const { t, i18n } = useTranslation()
  const { user, access, reloadAccess } = useAuth()
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  // apart from `busy`: a broken passkey app may never answer, and the way out below must stay open
  const [using, setUsing] = useState(false)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')
  if (!access?.adminLocked || !user) return null
  const usePasskey = async () => {
    if (using) return
    setError('')
    setUsing(true)
    try {
      const { error: refused } = await apiAuth.reauth({}, runPasskeySignIn)
      if (refused) setError(passkeyErrorText(t, refused))
      else reloadAccess()
    } catch (err) {
      if (!isPasskeyCancel(err)) setError(passkeyErrorText(t, err))
    } finally {
      setUsing(false)
    }
  }
  const sendCode = async () => {
    if (busy || !password) return
    setError('')
    setBusy(true)
    try {
      const { error: refused } = await apiAuth.requestPasskeySetupCode({ password, lang: i18n.language })
      if (refused) setError(passkeyErrorText(t, refused))
      else {
        setSent(true)
        toast.success(t('adminPasskey.codeSent'))
      }
    } finally {
      setBusy(false)
    }
  }
  const setUp = async (e) => {
    e.preventDefault()
    if (!sent) return sendCode()
    if (busy || !password || code.length !== 6) return
    setError('')
    setBusy(true)
    try {
      const { error: refused } = await apiAuth.addPasskey({ password, code, lang: i18n.language }, runPasskeySetUp)
      if (refused) {
        setError(passkeyErrorText(t, refused))
        return
      }
      markPasskeyHere(user.id, true)
      reloadAccess()
    } catch (err) {
      if (!isPasskeyCancel(err)) setError(passkeyErrorText(t, err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="rounded-xl border border-stone-200 bg-white p-4 shadow-sm" aria-labelledby="admin-passkey-title" data-testid="admin-passkey-card">
      <h2 id="admin-passkey-title" className="m-0 flex items-center gap-2 text-base font-semibold text-stone-900">
        <Fingerprint size={18} aria-hidden="true" className="text-stone-500" />
        {t('adminPasskey.title')}
      </h2>
      {error && <p role="alert" className="m-0 mt-2 text-sm text-red-700">{error}</p>}
      {access.hasPasskey && !adding ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="dark" size="xl" className="rounded-lg font-medium" onClick={usePasskey} disabled={using} loading={using} data-testid="admin-passkey-use">
            {t('adminPasskey.usePasskey')}
          </Button>
          <Button variant="ghost" size="xl" className="rounded-lg font-medium" onClick={() => { setError(''); setAdding(true) }} data-testid="admin-passkey-add">
            {t('passkeys.add')}
          </Button>
        </div>
      ) : (
        <form onSubmit={setUp} className="mt-3 max-w-sm space-y-3" data-testid="admin-passkey-setup">
          {!sent ? (
            <>
              <Field label={t('adminPasskey.password')}>
                <Input size="lg" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
              </Field>
              <Button variant="dark" size="xl" type="submit" className="rounded-lg font-medium" disabled={busy || !password} loading={busy} data-testid="admin-passkey-send-code">
                {t('adminPasskey.sendCode')}
              </Button>
            </>
          ) : (
            <>
              <Field label={t('adminPasskey.code')}>
                <Input size="lg" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button variant="dark" size="xl" type="submit" className="rounded-lg font-medium" disabled={busy || code.length !== 6} loading={busy} data-testid="admin-passkey-set-up">
                  {t('adminPasskey.setUp')}
                </Button>
                <Button variant="ghost" size="xl" type="button" className="rounded-lg font-medium" disabled={busy} onClick={sendCode} data-testid="admin-passkey-send-again">
                  {t('adminPasskey.sendCode')}
                </Button>
              </div>
            </>
          )}
        </form>
      )}
    </section>
  )
}
