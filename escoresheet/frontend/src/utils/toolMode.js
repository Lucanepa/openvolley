import { useSyncExternalStore } from 'react'

/**
 * Swiss (club games, Einsatzliste, cloud account) or Global (any tournament:
 * no sign-in, no game list, teams and players stay on the device). Chosen once
 * per device in a first-open dialog, changed in Options, and locked while a
 * match is on the device (owner 2026-11-14). null = not chosen yet.
 */
const KEY = 'ov-tool-mode'
const EVENT = 'ov-tool-mode'

export function getToolMode() {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'global' || v === 'swiss' ? v : null
  } catch { return null }
}

export function setToolMode(mode) {
  if (mode !== 'swiss' && mode !== 'global') return
  try { localStorage.setItem(KEY, mode) } catch { /* private window: lasts until reload */ }
  try { window.dispatchEvent(new Event(EVENT)) } catch { /* no window */ }
}

const subscribe = (cb) => {
  window.addEventListener(EVENT, cb)
  window.addEventListener('storage', cb)
  return () => { window.removeEventListener(EVENT, cb); window.removeEventListener('storage', cb) }
}

export function useToolMode() {
  return useSyncExternalStore(subscribe, getToolMode, () => null)
}

/** A match is on the device: the tool cannot change (delete it first). */
export const toolModeLocked = (...currentMatches) => currentMatches.some(Boolean)

/** The mode a match on the device implies, for devices that never chose. */
export const impliedToolMode = (match) => (!match ? null : match.global === true ? 'global' : match.test === true ? null : 'swiss')

/** Swiss Volley covers Switzerland and Liechtenstein; every other country is Global. */
export const toolModeForCountry = (cc) => (!cc ? null : cc === 'CH' || cc === 'LI' ? 'swiss' : 'global')

/**
 * The tool for this device's IP country (backend GET /api/geo, Cloudflare's
 * country), or null when offline, slow or unknown: then the chooser asks.
 */
export async function toolModeFromIp(url, fetchImpl = fetch, timeoutMs = 3000) {
  if (!url) return null
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null
  try {
    const res = await fetchImpl(url, { cache: 'no-store', credentials: 'omit', signal: ctrl?.signal })
    const body = await res.json()
    return res.ok ? toolModeForCountry(body?.data?.country) : null
  } catch { return null } finally { clearTimeout(timer) }
}

/** The tool the IP lookup sets, or null: a known country, a different tool, and no match on the device unless nothing was chosen yet. */
export const ipToolModeToApply = (ipMode, current, locked) => (ipMode && ipMode !== current && (!current || !locked) ? ipMode : null)
