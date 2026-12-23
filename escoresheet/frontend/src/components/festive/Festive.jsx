import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { ART } from './art'
// Home's holiday looks (holidays.js picks the day): a drawing on the ball of
// the lockup, an effect over the screen and, on the day itself, a greeting.
// The same looks as kscw.ch (kscw-website public/js/festive.js). Nothing here
// takes a tap, and the effects stay off for reduced motion.
/**
 * The drawing over a logo, in the logo's own box (viewBox), with the ball at
 * cx/cy, radius r. Place it in a `relative` wrapper around the logo's <img>.
 * A failed image draws nothing: the plain ball shows. Class festive-art keeps
 * its colours in the dark theme (tailwind.css inverts the page, pictures turn back).
 */
export function FestiveLogo({ theme, viewBox, cx, cy, r }) {
  const art = ART[theme]
  if (!art) return null
  return (
    <svg aria-hidden="true" viewBox={viewBox} className="festive-art pointer-events-none absolute inset-0 h-full w-full overflow-visible">
      <g transform={`translate(${cx} ${cy}) scale(${r / 240}) translate(-256 -256)`}>
        <image href={`${import.meta.env.BASE_URL}festive/${art.file}`} x={art.x} y={art.y} width={art.w} height={art.h} />
      </g>
    </svg>
  )
}
const BAR_BG = {
  xmas: 'linear-gradient(120deg,#8e0b22,#c8102e)', nye: 'linear-gradient(120deg,#1b2350,#3D4A99)',
  newYear: 'linear-gradient(120deg,#3D4A99,#5865c2)', easter: 'linear-gradient(120deg,#2f7d5b,#57a57c)',
  aug1: 'linear-gradient(120deg,#b3001b,#e2001a)', halloween: 'linear-gradient(120deg,#2a1240,#c25e0a)'
}
const EMOJI = { xmas: '🎄', nye: '🥂', newYear: '🎉', easter: '🐣', aug1: '🇨🇭', halloween: '🎃' }

/** The day's greeting; closed, it stays closed for the year on this device. */
export function FestiveGreeting({ greeting, className }) {
  const { t } = useTranslation()
  const key = `ov-greeting-${greeting}-${new Date().getFullYear()}`
  const [closed, setClosed] = useState(() => {
    try { return localStorage.getItem(key) === '1' } catch { return false }
  })
  if (!greeting || !BAR_BG[greeting] || closed) return null
  return (
    <div
      className={`relative flex items-center justify-center gap-2 rounded-xl py-2 pl-4 pr-11 text-center text-sm text-white ${className || ''}`}
      style={{ background: BAR_BG[greeting] }}
    >
      <span aria-hidden="true">{EMOJI[greeting]}</span>
      <span><b className="font-semibold">{t(`festive.${greeting}.title`)}</b> {t(`festive.${greeting}.body`)}</span>
      <button
        type="button"
        aria-label={t('festive.close')}
        onClick={() => {
          try { localStorage.setItem(key, '1') } catch { /* closed for this visit */ }
          setClosed(true)
        }}
        className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-white/85 hover:text-white"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  )
}

const MAKERS = {
  xmas(w) {
    const flakes = Array.from({ length: Math.round(Math.min(70, Math.max(30, w / 20))) }, () => ({
      x: Math.random() * w, y: Math.random() * innerHeight, r: 1 + Math.random() * 2.2, v: 0.25 + Math.random() * 0.55, p: Math.random() * 6
    }))
    return (ctx, w, h, t) => {
      ctx.fillStyle = 'rgba(110,130,190,.55)'
      for (const f of flakes) {
        f.y += f.v
        if (f.y > h + 4) { f.y = -4; f.x = Math.random() * w }
        ctx.beginPath(); ctx.arc(f.x + Math.sin(t / 1800 + f.p) * 8, f.y, f.r, 0, Math.PI * 2); ctx.fill()
      }
    }
  },
  nye() {
    let sparks = [], next = 0, start = -1
    const cols = ['#FDDC29', '#e2001a', '#3D4A99', '#ff5a7a', '#2fb57a']
    return (ctx, w, h, t) => {
      if (start < 0) start = t
      if (t > next) {
        next = t + (t - start < 8000 ? 600 + Math.random() * 600 : 3500 + Math.random() * 3000)
        const cx = w * (0.15 + Math.random() * 0.7), cy = h * (0.12 + Math.random() * 0.3), c = cols[Math.floor(Math.random() * cols.length)]
        for (let i = 0; i < 60; i++) {
          const a = i / 60 * Math.PI * 2, v = 1.5 + Math.random() * 2.2
          sparks.push({ x: cx, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v, a: 1, c })
        }
      }
      for (const s of sparks) {
        s.x += s.vx; s.y += s.vy; s.vy += 0.03; s.vx *= 0.985; s.a -= 0.011
        if (s.a > 0) { ctx.globalAlpha = s.a; ctx.fillStyle = s.c; ctx.fillRect(s.x, s.y, 3, 3) }
      }
      ctx.globalAlpha = 1
      sparks = sparks.filter((s) => s.a > 0)
    }
  },
  aug1(w) {
    const cr = Array.from({ length: Math.round(Math.min(24, Math.max(10, w / 50))) }, () => ({
      x: Math.random() * w, y: Math.random() * innerHeight, v: 0.2 + Math.random() * 0.4, z: 7 + Math.random() * 7
    }))
    return (ctx, w, h) => {
      ctx.globalAlpha = 0.5
      for (const c of cr) {
        c.y -= c.v
        if (c.y < -14) { c.y = h + 14; c.x = Math.random() * w }
        const z = c.z
        ctx.fillStyle = '#e2001a'; ctx.fillRect(c.x - z / 2, c.y - z / 2, z, z)
        ctx.fillStyle = '#fff'; ctx.fillRect(c.x - z * 0.1, c.y - z * 0.32, z * 0.2, z * 0.64); ctx.fillRect(c.x - z * 0.32, c.y - z * 0.1, z * 0.64, z * 0.2)
      }
      ctx.globalAlpha = 1
    }
  },
  halloween(w) {
    const bats = Array.from({ length: 5 }, (_, i) => ({ x: Math.random() * w, y: 30 + Math.random() * innerHeight * 0.45, v: 0.6 + Math.random() * 0.8, p: i * 1.7 }))
    return (ctx, w, h, t) => {
      ctx.fillStyle = '#2a1838'
      for (const b of bats) {
        b.x += b.v; if (b.x > w + 20) b.x = -20
        const f = Math.sin(t / 90 + b.p) * 5, y = b.y + Math.sin(t / 600 + b.p) * 6, x = b.x
        ctx.beginPath(); ctx.moveTo(x, y)
        ctx.quadraticCurveTo(x - 6, y - 6 - f, x - 13, y - 1 + f * 0.4); ctx.quadraticCurveTo(x - 7, y + 1, x, y + 3)
        ctx.quadraticCurveTo(x + 7, y + 1, x + 13, y - 1 + f * 0.4); ctx.quadraticCurveTo(x + 6, y - 6 - f, x, y); ctx.fill()
      }
    }
  }
}

// The cobweb in the top right corner on Halloween (the same as kscw.ch)
const RAYS = [0, 15, 30, 45, 60, 75, 90].map((a) => a * Math.PI / 180)
const WEB = RAYS.map((r) => `M100 0L${(100 - Math.cos(r) * 100).toFixed(1)} ${(Math.sin(r) * 100).toFixed(1)}`)
  .concat([28, 50, 72, 94].map((d) => RAYS.map((r, i) => `${i ? 'L' : 'M'}${(100 - Math.cos(r) * d).toFixed(1)} ${(Math.sin(r) * d).toFixed(1)}`).join(' ')))

/** Snow, fireworks, Swiss crosses or bats over the whole screen, while Home shows;
 *  under dialogs (z-50 and up). */
export function FestiveEffects({ theme }) {
  const ref = useRef(null)
  useEffect(() => {
    const c = ref.current
    const make = MAKERS[theme]
    // off for reduced motion and for Options › Animations off (data-no-motion)
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.hasAttribute('data-no-motion')
    if (!c || !make || still) return undefined
    const ctx = c.getContext('2d')
    if (!ctx) return undefined
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    let w = 0, h = 0, frame = 0
    const size = () => { w = innerWidth; h = innerHeight; c.width = w * dpr; c.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0) }
    size()
    addEventListener('resize', size)
    const step = make(w, h)
    const run = (t) => { ctx.clearRect(0, 0, w, h); step(ctx, w, h, t || 0); frame = requestAnimationFrame(run) }
    frame = requestAnimationFrame(run)
    return () => { cancelAnimationFrame(frame); removeEventListener('resize', size) }
  }, [theme])
  if (!MAKERS[theme]) return null
  return (
    <>
      <canvas ref={ref} aria-hidden="true" className="pointer-events-none fixed inset-0 z-40 h-full w-full" />
      {theme === 'aug1' && (
        <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 z-40 h-1.5"
          style={{ background: 'repeating-linear-gradient(90deg,#e2001a 0 24px,#fff 24px 48px)' }} />
      )}
      {theme === 'halloween' && (
        <svg aria-hidden="true" viewBox="0 0 100 100" className="pointer-events-none fixed right-0 top-0 z-40 h-24 w-24 opacity-45">
          <path d={WEB.join(' ')} fill="none" stroke="#a8a29e" strokeWidth=".7" />
        </svg>
      )}
    </>
  )
}
