import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import { pickLanguage, browserLanguages } from './detect.js'

const localeLoaders = {
  en: () => import('./locales/en.json'),
  fr: () => import('./locales/fr.json'),
  it: () => import('./locales/it.json'),
  de: () => import('./locales/de.json'),
  'de-CH': () => import('./locales/de-CH.json')
}

const supportedLngs = Object.keys(localeLoaders)

// ?lang=xx, else the saved choice, else the browser's language list (detect.js)
const getSavedLanguage = () => {
  let saved = null
  try { saved = localStorage.getItem('language') } catch { /* storage blocked */ }
  return pickLanguage({
    saved,
    search: typeof location === 'undefined' ? '' : location.search,
    languages: browserLanguages(),
    supported: supportedLngs
  })
}

const loadLocale = async (lng) => {
  if (i18n.hasResourceBundle(lng, 'translation')) return
  const mod = await localeLoaders[lng]?.()
  if (mod) {
    i18n.addResourceBundle(lng, 'translation', mod.default || mod)
  }
}

const initialLng = getSavedLanguage()

// Load the initial language synchronously via eager import, then init
const initModule = await localeLoaders[initialLng]()
const initialResource = initModule.default || initModule

i18n
  .use(initReactI18next)
  .init({
    resources: {
      [initialLng]: { translation: initialResource }
    },
    lng: initialLng,
    fallbackLng: 'en',
    supportedLngs,
    interpolation: {
      escapeValue: false // React already escapes values
    },
    // Only the first language is in the bundle; every other one is loaded
    // when it is chosen (loadLocale, below), after the languageChanged render.
    // Re-render when its bundle is added too, or the screen kept the old
    // language until a reload (languageSwitch.test.jsx)
    react: {
      bindI18nStore: 'added'
    }
  })

// Load fallback language in background if not already loaded
if (initialLng !== 'en') {
  loadLocale('en')
}

// Load the bundle before switching: switching first rendered every string in
// English (the fallback) until the bundle arrived, then the new language
const switchLanguage = i18n.changeLanguage.bind(i18n)
i18n.changeLanguage = async (lng, ...rest) => {
  if (lng) await loadLocale(lng).catch(() => { /* offline: the fallback shows */ })
  return switchLanguage(lng, ...rest)
}

const syncHtmlLang = (lng) => {
  if (typeof document !== 'undefined') document.documentElement.lang = lng
}
syncHtmlLang(initialLng)

i18n.on('languageChanged', (lng) => {
  try { localStorage.setItem('language', lng) } catch { /* storage blocked */ }
  syncHtmlLang(lng)
  loadLocale(lng)
})

export default i18n
