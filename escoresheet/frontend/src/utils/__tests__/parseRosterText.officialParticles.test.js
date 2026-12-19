// Officials whose surname has a lowercase particle, as Volleymanager writes
// them ("Coach: #<SV> | <first> <last> (<year>)", docs/roster-photo-spec.md §2)
import { describe, it, expect, vi } from 'vitest'
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '/w.mjs' }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '/wl.mjs' }))
import { parseRosterText } from '../parseRosterPdf'

const header = 'Einsatzliste #12 | VBC Muster H1 (2L, ♂, SVRZ) #401104 | 12.12.2026 20:00 | VBC Muster H1 — Volley Beispiel H1 Generiert am: 10.12.2026'
const table = 'SV-Nr. Vorname Nachname M / F Geburtsdatum LK LAS E 123456 Tim von Muster M 14.05.2003 RLL 234567 Jan Beispiel M 16.06.2004 RLL'

describe('officials with a particle in the surname', () => {
  it('reads the coach, the particle in the last name', () => {
    const r = parseRosterText(`${header} Coach: #10001 | Peter von Allmen (1975) 1. Assistant Coach: #10002 | Hans Muster (1980) 2. Assistant Coach: - ${table}`)
    expect(r.coach).toMatchObject({ firstName: 'Peter', lastName: 'von Allmen', licence: '10001' })
    expect(r.ac1).toMatchObject({ firstName: 'Hans', lastName: 'Muster' })
    expect(r.ac2).toBeNull()
    expect(r.players.map(p => [p.firstName, p.lastName])).toEqual([['Tim', 'von Muster'], ['Jan', 'Beispiel']])
  })

  it('di and de too', () => {
    expect(parseRosterText(`${header} Coach: #10001 | Marco di Stefano (1975) ${table}`).coach).toMatchObject({ firstName: 'Marco', lastName: 'di Stefano' })
    expect(parseRosterText(`${header} Coach: #10001 | Luca de Weck (1982) ${table}`).coach).toMatchObject({ firstName: 'Luca', lastName: 'de Weck' })
  })
})
