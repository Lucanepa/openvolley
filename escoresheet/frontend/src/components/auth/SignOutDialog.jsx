import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Modal from '../Modal'
import { Banner, Button, Checkbox } from '../../ui'
import { useAuth } from '../../contexts/AuthContext'
import { isSharedDevice, markSharedDevice, passkeysPossible } from '../../lib/passkeys'
import { rememberEmail } from '../../lib/rememberedEmail'
import { removeDeviceMatches, unsentOnDevice } from '../../utils/deviceWipe'

/**
 * Sign out. Two ticks, both off unless set before: "Shared device" (the one of the
 * sign-in dialog, where a passkey could be offered) and "Remove this device's
 * matches" (owner 19.12.2026: nothing of any match stays here; utils/deviceWipe).
 * Matches with changes not sent to the server are named, and removing them needs
 * its own tick: without it nothing is removed and the button stays off.
 */
export default function SignOutDialog({ open, onClose, unsentOf = unsentOnDevice, wipe = removeDeviceMatches, reload = () => window.location.reload() }) {
  const { t } = useTranslation()
  const { signOut } = useAuth()
  const [canShared] = useState(() => passkeysPossible())
  const [shared, setShared] = useState(() => isSharedDevice())
  const [remove, setRemove] = useState(false)
  const [unsent, setUnsent] = useState(null) // null: not read yet
  const [loss, setLoss] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) { setRemove(false); setLoss(false); setUnsent(null); return undefined }
    let alive = true
    unsentOf().then(rows => { if (alive) setUnsent(rows) }).catch(() => { if (alive) setUnsent([]) })
    return () => { alive = false }
  }, [open, unsentOf])

  if (!open) return null
  const lost = remove && unsent?.length > 0
  // the count is read before anything can be removed: no answer, no removal
  const ready = !remove || (unsent !== null && (!lost || loss))

  const submit = async () => {
    if (busy || !ready) return
    setBusy(true)
    if (canShared) markSharedDevice(shared)
    if (canShared && shared) rememberEmail('')
    const wipeToo = remove
    await signOut()
    if (wipeToo) {
      try { await wipe() } catch (e) { console.warn('[SignOut] could not remove the matches:', e?.message || e) }
      reload()
    }
  }

  return (
    <Modal title={t('auth.signOutDialog.title')} open onClose={busy ? () => {} : onClose} width={460} zIndex={10050}>
      <div className="ov-kit space-y-4" data-testid="signout-dialog">
        {canShared && (
          <Checkbox
            label={t('passkeys.sharedDevice')}
            hint={t('passkeys.sharedDeviceHint')}
            checked={shared}
            onChange={e => setShared(e.target.checked)}
            data-testid="signout-shared-device"
          />
        )}
        <Checkbox
          label={t('auth.signOutDialog.removeLabel')}
          hint={t('auth.signOutDialog.removeHint')}
          checked={remove}
          onChange={e => { setRemove(e.target.checked); setLoss(false) }}
          data-testid="signout-remove-matches"
        />
        {lost && (
          <Banner tone="danger" data-testid="signout-loss">
            <div className="font-semibold">{t('auth.signOutDialog.lossTitle')}</div>
            <ul className="m-0 mt-1 list-none p-0">
              {unsent.map((r, i) => (
                <li key={i}>
                  {r.local
                    ? t('auth.signOutDialog.lossLocal', { game: r.game ?? '?' })
                    : r.game != null
                      ? t('auth.signOutDialog.lossGame', { game: r.game, count: r.changes })
                      : t('auth.signOutDialog.lossOther', { count: r.changes })}
                </li>
              ))}
            </ul>
            <div className="mt-2">
              <Checkbox
                label={t('auth.signOutDialog.confirmLoss')}
                checked={loss}
                onChange={e => setLoss(e.target.checked)}
                data-testid="signout-confirm-loss"
              />
            </div>
          </Banner>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>{t('common.cancel')}</Button>
          <Button variant={remove ? 'danger' : 'primary'} className="disabled:opacity-50" onClick={submit} disabled={!ready || busy} loading={busy} data-testid="signout-submit">
            {remove ? t('auth.signOutDialog.submit') : t('auth.signOut')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
