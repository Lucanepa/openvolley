// The Swiss Volley regional associations the schedule holds (svrz_games.region,
// backend db/062; the backend reads the ones VM_GAME_CENTER_REGIONS names).
// Named as people there call them; the code goes in brackets after the name.
// Swiss Volley's national competitions (region SV: 1L and up) are not offered.
export const SCHEDULE_REGIONS = Object.freeze([
  ['SVRA', 'Aargau'],
  ['SVRBA', 'Basel'],
  ['SVRBESO', 'Bern/Solothurn'],
  ['SVRF', 'Fribourg/Freiburg'],
  ['SVRG', 'Genève'],
  ['SVRGSGL', 'GSGL (Chur, Glarus, Linth)'],
  ['SVRI', 'Innerschweiz'],
  ['SVRJS', 'Jura/Seeland'],
  ['SVRN', 'Neuchâtel'],
  ['SVRNO', 'Nordostschweiz'],
  ['SVRTM', 'Ticino'],
  ['SVRV', 'Vaud'],
  ['SVRW', 'Wallis/Valais'],
  ['SVRZ', 'Zürich']
].map(([code, name]) => Object.freeze({ code, name, label: `${name} (${code})` })))

export const DEFAULT_REGION = 'SVRZ'
const STORAGE_KEY = 'ov.scheduleRegion'

/** The region this device picked last, or DEFAULT_REGION. */
export function storedRegion() {
  try {
    const v = localStorage.getItem(STORAGE_KEY)
    if (SCHEDULE_REGIONS.some((r) => r.code === v)) return v
  } catch { /* private mode, blocked storage: the default */ }
  return DEFAULT_REGION
}

/** Remembers the picked region on this device (a convenience: may fail). */
export function storeRegion(code) {
  try { localStorage.setItem(STORAGE_KEY, code) } catch { /* not kept */ }
}
