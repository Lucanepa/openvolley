// The hall server's guide ("Tablets in the hall with the desktop app"): a
// section of the help, so it is bundled with the app (the locale files) and
// opens in a hall without internet, in every language: its steps as a
// numbered list, its checks as points, no request for it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, within, cleanup, fireEvent } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import i18n from '../../../i18n'
import en from '../../../i18n/locales/en.json'
import de from '../../../i18n/locales/de.json'
import deCH from '../../../i18n/locales/de-CH.json'
import fr from '../../../i18n/locales/fr.json'
import it_ from '../../../i18n/locales/it.json'
import ContextualHelpPanel from '../ContextualHelpPanel'
import { HALL_SERVER_GUIDE } from '../helpEvents'
import { HELP_SCREENS, helpSection, sectionVideo } from '../helpSections'
import { answerBlocks } from '../helpAnswer'

const LOCALES = { en, de, 'de-CH': deCH, fr, it: it_ }
const guide = helpSection('hall-server')
const question = (key) => document.querySelector(`[data-question-key="${key}"]`)
// The app loads a language's bundle (the same JSON) when it is chosen
// (i18n/index.js loadLocale); here at once, before the switch
async function switchLanguage(lng) {
  if (!i18n.hasResourceBundle(lng, 'translation')) i18n.addResourceBundle(lng, 'translation', LOCALES[lng])
  await i18n.changeLanguage(lng)
}

let onLine
beforeEach(() => {
  // a hall without internet: the browser says offline, and every request fails
  onLine = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(navigator), 'onLine')
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
  globalThis.fetch = vi.fn(() => Promise.reject(new TypeError('offline (test)')))
})
afterEach(async () => {
  cleanup()
  delete navigator.onLine
  if (onLine) Object.defineProperty(Object.getPrototypeOf(navigator), 'onLine', onLine)
  await i18n.changeLanguage('en')
  vi.restoreAllMocks()
})

describe('the hall server\'s guide in the help', () => {
  it('is a section of Connect tablets (after Connecting tablets), the tablets\' apps, Home, Match setup and the scoring screen', () => {
    expect(guide.faq.map(q => q.questionKey.split('.q_')[1])).toEqual(['before', 'steps', 'windowCloses', 'internetDrops', 'linux', 'macos', 'notConnecting', 'appWontStart'])
    expect(HELP_SCREENS.connectTablets.sections.slice(0, 2)).toEqual(['connections', 'hall-server'])
    for (const id of ['referee', 'bench', 'livescore', 'home', 'matchSetup', 'scoreboard']) expect(HELP_SCREENS[id].sections, id).toContain('hall-server')
    // no video: nothing in it comes from openvolley.app
    expect(sectionVideo('hall-server')).toBeNull()
    expect(HALL_SERVER_GUIDE).toEqual({ section: 'hall-server', question: 'steps' })
  })

  it.each(Object.keys(LOCALES))('%s: every answer has the same steps and points as English', (lng) => {
    const shape = (text) => answerBlocks(text).map(b => (b.type === 'p' ? 'p' : `${b.type}${b.items.length}`)).join(' ')
    for (const item of guide.faq) {
      const key = item.answerKey.split('.').slice(1)
      const text = key.reduce((o, k) => o[k], LOCALES[lng].contextHelp)
      const english = key.reduce((o, k) => o[k], en.contextHelp)
      expect(shape(text), `${lng} ${item.answerKey}`).toBe(shape(english))
    }
  })

  it.each(Object.keys(LOCALES))('%s: opens offline on the steps, a numbered list, with no request', async (lng) => {
    await switchLanguage(lng)
    const texts = LOCALES[lng].contextHelp
    render(
      <I18nextProvider i18n={i18n}>
        <ContextualHelpPanel open onClose={() => {}} screen="connectTablets" openSection="hall-server" openQuestion="steps" />
      </I18nextProvider>
    )
    const section = screen.getByTestId('help-section-hall-server')
    expect(within(section).getAllByRole('button')[0]).toHaveAttribute('aria-expanded', 'true')
    expect(section.textContent).toContain(texts.sections.hallServer)
    // Connecting tablets, the main section, stays folded
    expect(within(screen.getByTestId('help-section-connections')).getAllByRole('button')[0]).toHaveAttribute('aria-expanded', 'false')

    const steps = question('contextHelp.hallServer.q_steps')
    expect(steps.querySelector('button')).toHaveAttribute('aria-expanded', 'true')
    expect(steps.textContent).toContain(texts.hallServer.q_steps)
    const lines = texts.hallServer.a_steps.split('\n')
    expect(steps.querySelector('p').textContent).toBe(`A: ${lines[0]}`)
    const items = [...steps.querySelectorAll('ol > li')].map(li => li.textContent)
    expect(items).toEqual(lines.slice(1).map(l => l.replace(/^\d+\.\s+/, '')))
    expect(items).toHaveLength(6)
    // the other questions closed; no video, no image, no request
    expect(question('contextHelp.hallServer.q_before').querySelector('button')).toHaveAttribute('aria-expanded', 'false')
    expect(section.querySelector('video, img, iframe')).toBeNull()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it.each(Object.keys(LOCALES))('%s: every question opens, the checks as points, no key left untranslated', async (lng) => {
    await switchLanguage(lng)
    const texts = LOCALES[lng].contextHelp.hallServer
    render(
      <I18nextProvider i18n={i18n}>
        <ContextualHelpPanel open onClose={() => {}} screen="connectTablets" openSection="hall-server" />
      </I18nextProvider>
    )
    for (const item of guide.faq) {
      const row = question(item.questionKey)
      fireEvent.click(row.querySelector('button'))
      expect(row.textContent, item.questionKey).not.toContain('contextHelp.')
    }
    const checks = [...question('contextHelp.hallServer.q_notConnecting').querySelectorAll('ul > li')].map(li => li.textContent)
    expect(checks).toEqual(texts.a_notConnecting.split('\n').map(l => l.replace(/^•\s+/, '')))
    // one-paragraph answers stay one paragraph
    expect(question('contextHelp.hallServer.q_macos').querySelector('[data-testid="help-answer-blocks"]')).toBeNull()
    expect(question('contextHelp.hallServer.q_macos').textContent).toContain(texts.a_macos)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('a later opening without a question starts with the questions closed again', () => {
    const { rerender } = render(<ContextualHelpPanel open onClose={() => {}} screen="connectTablets" openSection="hall-server" openQuestion="steps" />)
    expect(question('contextHelp.hallServer.q_steps').querySelector('button')).toHaveAttribute('aria-expanded', 'true')
    rerender(<ContextualHelpPanel open={false} onClose={() => {}} screen="connectTablets" openSection="hall-server" openQuestion="steps" />)
    rerender(<ContextualHelpPanel open onClose={() => {}} screen="connectTablets" />)
    // the main section again, the guide folded
    expect(within(screen.getByTestId('help-section-connections')).getAllByRole('button')[0]).toHaveAttribute('aria-expanded', 'true')
    expect(question('contextHelp.hallServer.q_steps')).toBeNull()
  })
})
