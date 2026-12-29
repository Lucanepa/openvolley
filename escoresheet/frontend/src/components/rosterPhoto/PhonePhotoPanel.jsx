import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { QRCodeSVG } from 'qrcode.react'
import { Loader2, RotateCw } from 'lucide-react'
import { Banner, Button, Skeleton } from '../../ui'
import { usePhoneWidth } from '../../hooks/usePhoneWidth'
import { getCloudApiBaseUrl, isCloudBlockedOnThisPort } from '../../utils/backendConfig'
import { closePhotoDrop, receivePhoto, startPhotoDrop } from '../../lib/photoDropApi'

/**
 * The server a phone can send a picture through, or null: not on a phone
 * itself, not without the internet, and not on a page the browser gives no
 * encryption to (http over the hall network).
 */
export function usePhonePhotoBase() {
  const phone = usePhoneWidth()
  const [online, setOnline] = useState(() => navigator.onLine !== false)
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update) }
  }, [])
  if (phone || !online || !globalThis.crypto?.subtle || isCloudBlockedOnThisPort()) return null
  return getCloudApiBaseUrl() || null
}

/** The QR code of a new link; onPhoto(blob) once the phone sent its picture. */
export default function PhonePhotoPanel({ base, onPhoto }) {
  const { t } = useTranslation()
  const [drop, setDrop] = useState(null)
  const [failed, setFailed] = useState(null) // 'start' | 'ended'
  const [round, setRound] = useState(0)
  const onPhotoRef = useRef(onPhoto)
  onPhotoRef.current = onPhoto

  useEffect(() => {
    const ac = new AbortController()
    let mine = null
    let taken = false
    setDrop(null)
    setFailed(null)
    ;(async () => {
      try {
        mine = await startPhotoDrop(base, { signal: ac.signal })
        if (ac.signal.aborted) return closePhotoDrop(mine)
        setDrop(mine)
        const blob = await receivePhoto(mine, { signal: ac.signal })
        taken = true
        if (!ac.signal.aborted) onPhotoRef.current(blob)
      } catch (err) {
        if (ac.signal.aborted) return
        console.warn('[RosterPhoto] photo from the phone:', err?.code || err?.name)
        setDrop(null)
        setFailed(mine ? 'ended' : 'start')
      }
    })()
    return () => {
      ac.abort()
      if (mine && !taken) closePhotoDrop(mine)
    }
  }, [base, round])

  if (failed) {
    return (
      <div className="flex flex-col items-start gap-3" data-testid="roster-photo-phone-failed">
        <Banner tone="danger">{t(failed === 'start' ? 'rosterPhoto.phone.failed' : 'rosterPhoto.phone.ended')}</Banner>
        <Button variant="secondary" size="xl" icon={RotateCw} onClick={() => setRound((n) => n + 1)} data-testid="roster-photo-phone-again">{t('rosterPhoto.phone.newCode')}</Button>
      </div>
    )
  }
  return (
    <div className="flex flex-col items-center gap-3 text-center" data-testid="roster-photo-phone">
      {drop
        ? <span className="rounded-xl border border-stone-200 bg-white p-3"><QRCodeSVG value={drop.url} size={220} level="M" marginSize={2} title={t('rosterPhoto.phone.scan')} /></span>
        : <Skeleton className="h-[246px] w-[246px] rounded-xl" />}
      <p className="m-0 text-base font-semibold text-stone-900">{t('rosterPhoto.phone.scan')}</p>
      <p className="m-0 flex items-center gap-1.5 text-sm text-amber-700" role="status"><Loader2 size={14} className="animate-spin" aria-hidden="true" />{t('rosterPhoto.phone.waiting')}</p>
      <p className="m-0 text-xs text-stone-500">{t('rosterPhoto.phone.privacy')}</p>
    </div>
  )
}
