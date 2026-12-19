/** "09:58": the wait of a lock-out as the messages show it (seconds in, at least 00:01). */
export function waitLabel(seconds) {
  const s = Math.max(1, Math.ceil(Number(seconds) || 0))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}
