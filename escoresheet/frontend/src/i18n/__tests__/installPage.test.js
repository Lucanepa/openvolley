// get.openvolley.app (deploy/pkgs/index.html): the page picks its language from the browser's list,
// remembers a choice, ?lang= wins, and every text has a German, French and Italian version.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { JSDOM } from 'jsdom'

const html = readFileSync(resolve(process.cwd(), '../deploy/pkgs/index.html'), 'utf8')
  .replace(/@[A-Z_]+@/g, 'x')

function open({ languages, search = '', saved } = {}) {
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    url: 'https://get.openvolley.app/' + search,
    beforeParse(w) {
      Object.defineProperty(w.navigator, 'languages', { value: languages || ['en-US'] })
      if (saved) w.localStorage.setItem('language', saved)
    },
  })
  return dom.window
}

describe('install page language', () => {
  const cases = [
    [['de-CH', 'en'], 'de'], [['fr'], 'fr'], [['it-IT', 'de'], 'it'],
    [['pt-BR', 'de-DE'], 'de'], [['pt-BR'], 'en'],
  ]
  for (const [languages, want] of cases) {
    it(`${languages.join(',')} -> ${want}`, () => {
      const w = open({ languages })
      expect(w.document.documentElement.lang).toBe(want)
    })
  }
  it('saved choice wins, ?lang= beats it and is remembered', () => {
    expect(open({ languages: ['fr'], saved: 'it' }).document.documentElement.lang).toBe('it')
    const w = open({ languages: ['fr'], saved: 'it', search: '?lang=de' })
    expect(w.document.documentElement.lang).toBe('de')
    expect(w.localStorage.getItem('language')).toBe('de')
    expect(open({ languages: ['fr'], search: '?lang=zz' }).document.documentElement.lang).toBe('fr')
  })
  it('the switcher changes the language and the address', () => {
    const w = open({ languages: ['en'] })
    w.document.querySelector('.langbar button[lang=fr]').click()
    expect(w.document.documentElement.lang).toBe('fr')
    expect(w.location.search).toBe('?lang=fr')
    expect(w.document.querySelector('h1').textContent).toBe('Installer OpenVolley')
    w.document.querySelector('.langbar button[lang=en]').click()
    expect(w.document.querySelector('h1').textContent).toBe('Install OpenVolley')
  })
  it('every text has de, fr and it, and keeps its commands', () => {
    const w = open({ languages: ['en'] })
    const D = w.OV_I18N
    const norm = (s) => s.replace(/\s+/g, ' ').trim()
    const missing = []
    const walk = (el) => {
      for (const c of el.children) {
        if (c.matches('script,style,pre,code,kbd,svg,.cmd,.fp,.copy,.langbar')) continue
        if ([...c.childNodes].some((n) => n.nodeType === 3 && /\p{L}/u.test(n.textContent))) {
          const k = norm(c.innerHTML)
          // names, paths and addresses stay as they are; any sentence needs a translation
          if (/[a-z]{3,} [a-z]{3,}/i.test(k.replace(/<[^>]+>/g, '')) && !D[k]) missing.push(k.slice(0, 70))
        } else walk(c)
      }
    }
    walk(w.document.body)
    expect(missing).toEqual([])
    for (const [k, v] of Object.entries(D)) {
      for (const l of ['de', 'fr', 'it']) {
        expect(v[l], `${l}: ${k.slice(0, 50)}`).toBeTruthy()
        expect(v[l], `${l}: ${k.slice(0, 50)}`).not.toMatch(/ß/)
        // the same placeholders and links as the English text
        expect(v[l].match(/@[A-Z_]+@|href="[^"]+"/g) || [], `${l}: ${k.slice(0, 50)}`).toEqual(k.match(/@[A-Z_]+@|href="[^"]+"/g) || [])
      }
    }
  })
})
