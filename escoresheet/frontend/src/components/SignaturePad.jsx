import { useRef, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Smartphone } from 'lucide-react'
import Modal from './Modal'
import { Button } from '../ui/Button.jsx'
import PhoneSignPanel, { usePhoneSignTransports, useLocalOnlyMatch } from './signature/PhoneSignPanel'
import { REASON_KEYS } from '../utils/phoneSignTransport'

// A signature has to be a drawn thing: a 3 px flick or a dot is not one
// (A5-F20). The ink's bounding box must be this big in one direction (CSS px).
export const MIN_SIGNATURE_PX = 24
export function inkIsEnough(ink) {
  if (!ink) return false
  return (ink.maxX - ink.minX) >= MIN_SIGNATURE_PX || (ink.maxY - ink.minY) >= MIN_SIGNATURE_PX
}
function addInk(ink, x, y) {
  if (!ink) return { minX: x, maxX: x, minY: y, maxY: y }
  return { minX: Math.min(ink.minX, x), maxX: Math.max(ink.maxX, x), minY: Math.min(ink.minY, y), maxY: Math.max(ink.maxY, y) }
}

/**
 * The signature modal of every slot: draw on this device, or (with `phone`)
 * "Sign on phone" (docs/qr-signing-spec.md 5.3): a QR code the signer opens on
 * their own phone; the strokes come back and become the same kind of image.
 *
 * onSave(dataUrl, meta): meta = { source: 'device' } or
 * { source: 'phone', transport: 'cloud' | 'lan' }.
 *
 * @param {{ open: boolean, onClose: () => void, onSave: (dataUrl: string, meta: object) => void,
 *   title?: string, existingSignature?: string|null, readOnly?: boolean, zIndex?: number,
 *   phone?: { slot: string, matchKey?: string|null, context: object, gamePin?: string|null,
 *     onOpenConnectTablets?: () => void, locked?: boolean, lockedReason?: string } | null }} props
 *
 * `phone.locked` (MatchEnd: the match is approved, closed or final) keeps the
 * button but disables it, and no phone session is started or kept open.
 *
 * `closeOnSave` (default true): the pad calls onClose right after onSave.
 * False when the caller closes it with the saved signature on screen
 * (MatchEnd: the pad went a frame before the signature showed in its box).
 *
 * `allowResign` (with `readOnly`): a collected signature opens read-only with
 * a "Re-sign" button; only that opens an empty pad, and its Save passes
 * `meta.resigned: true`, so the caller can record the replacement.
 */
export default function SignaturePad({ open, onClose, onSave, title = 'Sign', existingSignature = null, readOnly: readOnlyProp = false, allowResign = false, zIndex, phone = null, closeOnSave = true }) {
  const { t } = useTranslation()
  const canvasRef = useRef(null)
  const isDrawingRef = useRef(false)
  // the bounding box of all the ink drawn on this pad (null: none yet)
  const inkRef = useRef(null)
  const [isDrawing, setIsDrawing] = useState(false)
  const [hasSignature, setHasSignature] = useState(false)
  const [mode, setMode] = useState('draw') // 'draw' | 'phone'
  const [hallIp, setHallIp] = useState(null)
  // Re-sign was tapped on a read-only signature: an empty pad until closed
  const [resigning, setResigning] = useState(false)
  useEffect(() => {
    if (!open) setResigning(false)
  }, [open])
  const readOnly = readOnlyProp && !resigning
  const shownSignature = resigning ? null : existingSignature
  const phoneOffered = !!phone && !readOnly
  const phoneLocked = phoneOffered && !!phone.locked
  // Locked while on the phone view: unmounting PhoneSignPanel closes its session
  const showPhone = mode === 'phone' && phoneOffered && !phoneLocked
  // A guest or Global match signs on the phone with its game PIN, no account
  const localOnly = useLocalOnlyMatch(phone?.matchKey || null)
  const { transports, loading: phoneChecking } = usePhoneSignTransports(open && phoneOffered && !phoneLocked, { hallIp, localOnly })

  // Every opening starts on the pad, and a lock sends it back there
  useEffect(() => {
    if (!open || phoneLocked) setMode('draw')
  }, [open, phoneLocked])

  // closeOnSave false: the pad stays open after Save until the caller closes
  // it; a second tap meanwhile must not save (and upload) the signature again
  const savedRef = useRef(false)
  useEffect(() => {
    if (open) savedRef.current = false
  }, [open])

  useEffect(() => {
    if (!open || mode !== 'draw') {
      setHasSignature(false)
      return
    }
    
    let cleanup = null
    let timerId = null
    
    // Wait for modal to render before sizing canvas
    timerId = setTimeout(() => {
      const canvas = canvasRef.current
      if (!canvas) return
      const ctx = canvas.getContext('2d')
      
      // Set canvas size based on container
      const rect = canvas.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      canvas.width = rect.width * dpr
      canvas.height = rect.height * dpr
      
      // Scale context to match device pixel ratio
      ctx.scale(dpr, dpr)
      
      // Set drawing style
      ctx.strokeStyle = '#000000' // Black strokes
      ctx.lineWidth = 4 // Thicker lines for better visibility in PDF
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      
      // Load existing signature if provided, otherwise clear canvas
      if (!shownSignature) inkRef.current = null
      if (shownSignature) {
        const img = new Image()
        img.onload = () => {
          // Draw the existing signature to fill the canvas
          // Note: ctx is already scaled by dpr, so we draw at the display size
          ctx.drawImage(img, 0, 0, rect.width, rect.height)
          setHasSignature(true)
        }
        img.onerror = () => {
          // If image fails to load, clear canvas
          ctx.clearRect(0, 0, rect.width, rect.height)
          setHasSignature(false)
        }
        img.src = shownSignature
      } else {
        // Clear canvas (transparent background)
        ctx.clearRect(0, 0, rect.width, rect.height)
        setHasSignature(false)
      }
      
      // Add touch event listeners with passive: false to allow preventDefault
      const getPointForTouch = (e) => {
        const rect = canvas.getBoundingClientRect()
        if (e.touches && e.touches.length > 0) {
          return {
            x: e.touches[0].clientX - rect.left,
            y: e.touches[0].clientY - rect.top
          }
        }
        return {
          x: e.clientX - rect.left,
          y: e.clientY - rect.top
        }
      }
      
      const touchStartHandler = (e) => {
        e.preventDefault()
        isDrawingRef.current = true
        setIsDrawing(true)
        const point = getPointForTouch(e)
        inkRef.current = addInk(inkRef.current, point.x, point.y)
        ctx.beginPath()
        ctx.moveTo(point.x, point.y)
      }
      const touchMoveHandler = (e) => {
        if (!isDrawingRef.current) return
        e.preventDefault()
        const point = getPointForTouch(e)
        inkRef.current = addInk(inkRef.current, point.x, point.y)
        ctx.lineTo(point.x, point.y)
        ctx.stroke()
        setHasSignature(inkIsEnough(inkRef.current))
      }
      const touchEndHandler = (e) => {
        e.preventDefault()
        isDrawingRef.current = false
        setIsDrawing(false)
      }
      
      // Only add drawing event listeners if not read-only
      if (!readOnly) {
        canvas.addEventListener('touchstart', touchStartHandler, { passive: false })
        canvas.addEventListener('touchmove', touchMoveHandler, { passive: false })
        canvas.addEventListener('touchend', touchEndHandler, { passive: false })

        cleanup = () => {
          canvas.removeEventListener('touchstart', touchStartHandler)
          canvas.removeEventListener('touchmove', touchMoveHandler)
          canvas.removeEventListener('touchend', touchEndHandler)
        }
      }
    }, 100)
    
    return () => {
      if (timerId) clearTimeout(timerId)
      if (cleanup) cleanup()
    }
  }, [open, shownSignature, readOnly, mode])

  function getPoint(e) {
    const canvas = canvasRef.current
    const rect = canvas.getBoundingClientRect()
    if (e.touches && e.touches.length > 0) {
      return {
        x: e.touches[0].clientX - rect.left,
        y: e.touches[0].clientY - rect.top
      }
    }
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top
    }
  }

  function startDrawing(e) {
    e.preventDefault()
    isDrawingRef.current = true
    setIsDrawing(true)
    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
    const point = getPoint(e)
    inkRef.current = addInk(inkRef.current, point.x, point.y)
    ctx.beginPath()
    ctx.moveTo(point.x, point.y)
    // a stroke released off the pad still ends (the pointer left the canvas)
    window.addEventListener('mouseup', stopDrawing, { once: true })
  }

  function draw(e) {
    if (!isDrawingRef.current) return
    e.preventDefault()
    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
    const point = getPoint(e)
    inkRef.current = addInk(inkRef.current, point.x, point.y)
    ctx.lineTo(point.x, point.y)
    ctx.stroke()
    setHasSignature(inkIsEnough(inkRef.current))
  }

  function stopDrawing(e) {
    e?.preventDefault?.()
    isDrawingRef.current = false
    setIsDrawing(false)
  }

  function clear() {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    const rect = canvas.getBoundingClientRect()
    // Clear canvas (transparent)
    ctx.clearRect(0, 0, rect.width, rect.height)
    inkRef.current = null
    setHasSignature(false)
  }

  function save() {
    const canvas = canvasRef.current
    if (!canvas || !hasSignature || savedRef.current) return
    const dataURL = canvas.toDataURL('image/png')
    if (!closeOnSave) savedRef.current = true
    onSave(dataURL, resigning ? { source: 'device', resigned: true } : { source: 'device' })
    if (closeOnSave) onClose()
  }

  function acceptPhoneSignature(dataUrl, meta) {
    if (savedRef.current) return
    if (!closeOnSave) savedRef.current = true
    onSave(dataUrl, resigning ? { ...(meta || {}), resigned: true } : meta)
    if (closeOnSave) onClose()
  }

  function handleCancel() {
    // Just close without saving - don't clear existing signature
    onClose()
  }

  const phoneReason = phoneLocked
    ? (phone.lockedReason || t('matchEnd.signatureLocked'))
    // no reason while the local server check runs: it may yet offer the hall network
    : phoneOffered && !phoneChecking && !transports.default ? t(REASON_KEYS[transports.reason] || REASON_KEYS.none) : null

  return (
    <Modal title={title} open={open} onClose={onClose} width={showPhone ? 640 : 600} zIndex={zIndex}>
      {/* `phone` can go away while the modal is open (the caller's data
          reloading): back on the pad rather than reading a null */}
      {showPhone ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <PhoneSignPanel
            transports={transports}
            slot={phone.slot}
            matchKey={phone.matchKey || null}
            context={phone.context}
            gamePin={phone.gamePin || null}
            onUse={acceptPhoneSignature}
            onHallIp={setHallIp}
            onOpenConnectTablets={phone.onOpenConnectTablets}
          />
          <div className="ov-kit flex flex-wrap items-center gap-2 border-t border-stone-200 pt-3">
            <Button variant="ghost" size="xl" className="font-medium" onClick={() => setMode('draw')} data-testid="sign-here-instead">{t('phoneSign.signHereInstead')}</Button>
            <Button variant="secondary" size="xl" className="ml-auto font-medium" onClick={handleCancel}>{t('signature.cancel', 'Cancel')}</Button>
          </div>
        </div>
      ) : (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {/* Drawing surface: white (the saved PNG is transparent and lands on
            the white paper sheet), a stone-300 hairline, one radius step
            inside the dialog. */}
        <div
          className="relative overflow-hidden rounded-xl border border-stone-300 bg-white"
          style={{ touchAction: 'none' }}
        >
          <canvas
            ref={canvasRef}
            style={{
              width: '100%',
              height: '200px',
              display: 'block',
              cursor: readOnly ? 'default' : 'crosshair',
              background: '#ffffff'
            }}
            onMouseDown={readOnly ? undefined : startDrawing}
            onMouseMove={readOnly ? undefined : draw}
            onMouseUp={readOnly ? undefined : stopDrawing}
          />
        </div>
        {/* Footer: Clear is a quiet tool on the left; Cancel then the commit
            on the right (emerald = saving). h-11: signed courtside. */}
        <div className="ov-kit flex flex-wrap items-center gap-2">
          {readOnly ? (
            <>
              {allowResign && (
                <Button variant="secondary" size="xl" className="font-medium" onClick={() => setResigning(true)} data-testid="signature-resign">
                  {t('signature.resign', 'Re-sign')}
                </Button>
              )}
              <Button variant="dark" size="xl" className="ml-auto" onClick={onClose}>{t('signature.close', 'Close')}</Button>
            </>
          ) : (
            <>
              {phoneOffered && (
                <Button
                  variant="secondary"
                  size="xl"
                  icon={Smartphone}
                  className="font-medium"
                  onClick={() => { if (!phoneLocked) setMode('phone') }}
                  disabled={phoneLocked || !transports.default}
                  title={phoneReason || undefined}
                  data-testid="sign-on-phone"
                >
                  {t('phoneSign.signOnPhone')}
                </Button>
              )}
              <Button variant="ghost" size="xl" className="font-medium" onClick={clear}>{t('signature.clear', 'Clear')}</Button>
              <Button variant="secondary" size="xl" className="ml-auto font-medium" onClick={handleCancel}>{t('signature.cancel', 'Cancel')}</Button>
              {!hasSignature && (
                <span data-testid="signature-save-hint" className="self-center text-sm text-stone-600">{t('signature.saveNeedsInk', 'Draw the signature in the box first. A tap or a dot does not count.')}</span>
              )}
              <Button variant="positive" size="xl" onClick={save} disabled={!hasSignature}>{t('signature.save', 'Save')}</Button>
            </>
          )}
        </div>
        {phoneReason && (
          <p className="text-xs leading-snug text-stone-500" data-testid="sign-on-phone-reason">{phoneReason}</p>
        )}
      </div>
      )}
    </Modal>
  )
}

