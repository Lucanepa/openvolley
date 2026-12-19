import { describe, it, expect, afterEach, vi } from 'vitest'
import { startRecorder, stopRecorder, flushDiagnostics, setDiagTap, LIGHT_KINDS } from '../recorder'
import { logSizeGate, SIZE_GATE_KIND } from '../sizeGate'

describe('the size gate line (owner 18.12.2026)', () => {
  afterEach(async () => { setDiagTap(null); await stopRecorder() })

  it('is a light kind: it reaches the always-on log and the upload tap, with the sizes of that moment', async () => {
    expect(LIGHT_KINDS.test(SIZE_GATE_KIND)).toBe(true)
    const lines = []
    const tapped = []
    setDiagTap((l) => tapped.push(l))
    startRecorder({ sink: { write: vi.fn(async (b) => { lines.push(...b) }) }, sessionId: 'gate', storage: window.sessionStorage, level: 'light' })
    logSizeGate({ width: 962, height: 553, phoneOffer: false, mode: 'tablet' }, { devicePixelRatio: 1.5, screen: { width: 1340, height: 800 } })
    await flushDiagnostics()
    const line = JSON.parse(lines.find((l) => JSON.parse(l).k === SIZE_GATE_KIND))
    expect(line.d).toEqual({ w: 962, h: 553, dpr: 1.5, screen: { w: 1340, h: 800 }, compactOffer: false, mode: 'tablet' })
    expect(tapped.map((l) => JSON.parse(l).k)).toContain(SIZE_GATE_KIND)
  })
})
