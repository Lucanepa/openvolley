import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Clock, X } from 'lucide-react'
import { cn } from '../ui/cn.js'
import { FOCUS_RING } from '../ui/Button.jsx'
import { IconButton } from '../ui/IconButton.jsx'
import { clockLocale } from './scoreboard/ToolbarClock'
import ball from '../ball_fallback.png'

const RED = '#e2001a'
const INK = '#1c1917'

/** The angles of the three hands (degrees from 12) at a local time. */
export function handAngles(date) {
  const s = date.getSeconds()
  const m = date.getMinutes() + s / 60
  return { hour: ((date.getHours() % 12) + m / 60) * 30, minute: m * 6, second: s * 6 }
}

/**
 * The analog face, OpenVolley's own design (owner 30.12.2026: as easy to read
 * as a station clock, but not a copy of one): rounded bars, the quarters in
 * red, a thin red seconds hand without a disc and the ball in the middle.
 */
function ClockFace({ now }) {
  const { hour, minute, second } = handAngles(now)
  return (
    <svg viewBox="-100 -100 200 200" className="block h-full w-full" aria-hidden="true" data-testid="big-clock-face">
      <circle r="97" fill="#fff" stroke={INK} strokeWidth="4" />
      {Array.from({ length: 60 }, (_, i) => {
        const quarter = i % 15 === 0
        const five = i % 5 === 0
        return (
          <line key={i} transform={`rotate(${i * 6})`} x1="0" x2="0" y1={-88} y2={quarter ? -66 : five ? -72 : -83}
            stroke={quarter ? RED : INK} strokeWidth={five ? 6 : 1.8} strokeLinecap="round" />
        )
      })}
      <line data-hand="hour" transform={`rotate(${hour})`} x1="0" x2="0" y1="10" y2="-48" stroke={INK} strokeWidth="9" strokeLinecap="round" />
      <line data-hand="minute" transform={`rotate(${minute})`} x1="0" x2="0" y1="12" y2="-74" stroke={INK} strokeWidth="6" strokeLinecap="round" />
      <line data-hand="second" transform={`rotate(${second})`} x1="0" x2="0" y1="22" y2="-82" stroke={RED} strokeWidth="2.4" strokeLinecap="round" />
      <image href={ball} x="-9" y="-9" width="18" height="18" />
    </svg>
  )
}

/** The whole screen: the analog clock beside the digital one (upright: above it), always with seconds. */
export function BigClock({ onClose }) {
  const { t } = useTranslation()
  const [now, setNow] = useState(() => new Date())
  const boxRef = useRef(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    // on the second, so it never lags the device's clock by up to one
    let timer = null
    const next = () => { timer = setTimeout(() => { setNow(new Date()); next() }, 1000 - (Date.now() % 1000)) }
    next()
    return () => clearTimeout(timer)
  }, [])
  useEffect(() => {
    const before = document.activeElement
    boxRef.current?.querySelector('button')?.focus()
    const onKey = (e) => {
      // the scorer's keys (points, Escape) do nothing under it
      e.stopPropagation()
      if (e.key === 'Escape') { e.preventDefault(); closeRef.current() }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      before?.focus?.()
    }
  }, [])

  const locale = clockLocale()
  return createPortal(
    <div
      ref={boxRef}
      role="dialog"
      aria-modal="true"
      aria-label={t('header.bigClock')}
      data-testid="big-clock"
      className="ov-kit big-clock"
      onClick={(e) => e.stopPropagation()}
    >
      <IconButton variant="close" icon={X} label={t('common.close', 'Close')} onClick={onClose} data-modal-close="" className="absolute right-3 top-3" />
      <div className="big-clock__face"><ClockFace now={now} /></div>
      <div className="big-clock__digital">
        <div className="big-clock__time" role="timer">{now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}</div>
        <div className="big-clock__date">{now.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>
      </div>
    </div>,
    document.body
  )
}

/** The date and time as a button with a clock icon: a tap opens the big clock. */
export function ClockButton({ children, className, ...rest }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen(true) }}
        aria-label={t('header.bigClock')}
        title={t('header.bigClock')}
        className={cn('clock-button', FOCUS_RING, className)}
        {...rest}
      >
        <Clock aria-hidden="true" className="clock-button__icon" />
        <span className="clock-button__text">{children}</span>
      </button>
      {open && <BigClock onClose={() => setOpen(false)} />}
    </>
  )
}
