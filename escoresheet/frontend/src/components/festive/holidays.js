// Holiday looks on Home, picked from the device's date alone, so they turn
// themselves on and off every year. Same dates as kscw.ch and Wiedisync:
//   xmas       1.–25. Dec              greeting 25.12
//   nye        31. Dec – 1. Jan        greeting 31.12 (nye) + 1.1 (newYear)
//   easter     Good Fri – Easter Mon   greeting Easter Sunday
//   aug1       1. Aug                  greeting (Swiss tool only: Festive.jsx)
//   halloween  31. Oct                 greeting
// ?holiday=<theme>|off previews a look for the tab session.

export const THEMES = ['xmas', 'nye', 'easter', 'aug1', 'halloween']
const NONE = { theme: null, greeting: null }

export function easterSunday(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451)
  const mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1
  return new Date(y, mo - 1, da)
}

export function holidayFor(date) {
  const m = date.getMonth() + 1, d = date.getDate()
  if (m === 12 && d <= 25) return { theme: 'xmas', greeting: d === 25 ? 'xmas' : null }
  if (m === 12 && d === 31) return { theme: 'nye', greeting: 'nye' }
  if (m === 1 && d === 1) return { theme: 'nye', greeting: 'newYear' }
  if (m === 8 && d === 1) return { theme: 'aug1', greeting: 'aug1' }
  if (m === 10 && d === 31) return { theme: 'halloween', greeting: 'halloween' }
  const day = new Date(date.getFullYear(), date.getMonth(), d).getTime()
  const off = Math.round((day - easterSunday(date.getFullYear()).getTime()) / 86400000)
  if (off >= -2 && off <= 1) return { theme: 'easter', greeting: off === 0 ? 'easter' : null }
  return NONE
}

/** Today's look, or the ?holiday= preview of this tab. */
export function currentHoliday(date = new Date()) {
  let preview = null
  try {
    const q = new URLSearchParams(window.location.search).get('holiday')
    if (q) sessionStorage.setItem('ov-holiday-preview', q)
    preview = q || sessionStorage.getItem('ov-holiday-preview')
  } catch { /* storage blocked */ }
  if (preview === 'off') return NONE
  if (THEMES.includes(preview)) return { theme: preview, greeting: preview }
  return holidayFor(date)
}
