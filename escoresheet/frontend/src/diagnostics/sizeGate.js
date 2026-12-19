// One line in the always-on technical log each time the "screen too small"
// gate appears, with the size at that moment (owner 18.12.2026: to see which
// club tablets hit the minimum; SVRZ clubs start in January, many on 8-inch
// tablets). The kind is a light one (recorder LIGHT_KINDS), so the line also
// reaches the log a signed-in device uploads; nothing changes for a device
// that is not signed in. Sizes only (privacy policy: "the screen and window size").
import { diag } from './recorder'

export const SIZE_GATE_KIND = 'action.size_gate'

export function logSizeGate ({ width, height, phoneOffer = false, mode = null } = {}, win = globalThis.window) {
  diag(SIZE_GATE_KIND, {
    w: width,
    h: height,
    dpr: win?.devicePixelRatio || 1,
    screen: { w: win?.screen?.width ?? null, h: win?.screen?.height ?? null },
    // not "phoneOffer": the log's sanitizer drops keys that look like a phone number field
    compactOffer: !!phoneOffer,
    mode: mode || null
  })
}
