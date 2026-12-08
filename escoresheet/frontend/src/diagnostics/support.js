/**
 * "Send to support" (Options › Logs, the manager's Logs): this device's
 * diagnostics log to OpenVolley's support, only when the person presses Send
 * (backend POST /api/support/logs, lib/supportLogs.js: anyone, signed in or
 * not; kept 90 days). The lines go as the device masked them (redact.js),
 * the newest MAX_LINES / MAX_BYTES of them; the answer is a reference code
 * the person quotes when writing to support.
 */
import { diagnosticsText } from './index'
import { appVersion, platformName, deviceId, currentSession } from '../utils/identity'
import { getCloudApiUrl } from '../utils/backendConfig'

export const MAX_LINES = 20000
export const MAX_BYTES = 3 * 1024 * 1024
export const NOTE_MAX = 500

const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null
const utf8Length = (s) => (encoder ? encoder.encode(s).length : s.length * 3)

/** The newest lines of `text` within the caps: { text, lines }. */
export function newestLines(text, { maxLines = MAX_LINES, maxBytes = MAX_BYTES } = {}) {
  const all = String(text || '').split('\n')
  const kept = []
  let bytes = 0
  for (let i = all.length - 1; i >= 0 && kept.length < maxLines; i--) {
    const line = all[i]
    if (!line.trim()) continue
    const n = utf8Length(line) + 1
    if (bytes + n > maxBytes) break
    kept.push(line)
    bytes += n
  }
  kept.reverse()
  return { text: kept.join('\n'), lines: kept.length }
}

/** What would go now: { text, lines } ({ text: '', lines: 0 } when the log is empty; null in a desktop pop-up). */
export async function supportLogPreview(opts) {
  const text = await diagnosticsText(opts)
  return text == null ? null : newestLines(text)
}

/**
 * Sends the log with the note. Returns { reference, lines } or { error: code }
 * ('empty', 'offline', 'rate', 'full', 'failed').
 * @param {{ note?: string, tool?: 'scorer'|'manager', app?: 'indoor'|'beach', win?: Window, fetchImpl?: Function }} [opts]
 */
export async function sendSupportLog({ note = '', tool = 'scorer', app = 'indoor', win = typeof window !== 'undefined' ? window : undefined, fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
  const preview = await supportLogPreview({ win })
  if (!preview?.lines) return { error: 'empty' }
  const url = getCloudApiUrl('/api/support/logs')
  if (!url) return { error: 'offline' }
  const session = currentSession()
  let res
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: `Bearer ${session.token}` } : {}) },
      body: JSON.stringify({
        text: preview.text,
        note: String(note || '').trim().slice(0, NOTE_MAX) || undefined,
        device_id: deviceId(),
        app,
        tool,
        app_version: appVersion(),
        platform: platformName(win)
      })
    })
  } catch {
    return { error: 'offline' }
  }
  if (res.status === 429) return { error: 'rate' }
  if (res.status === 507) return { error: 'full' }
  let body = null
  try { body = await res.json() } catch { /* not JSON */ }
  const reference = body?.data?.reference
  if (!res.ok || typeof reference !== 'string') return { error: 'failed' }
  return { reference, lines: body.data.lines ?? preview.lines }
}
