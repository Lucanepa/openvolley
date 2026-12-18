// Which language a visitor gets: ?lang=xx in the address, else the saved
// choice, else the first language of navigator.languages (the browser's list,
// in the visitor's order) that we have. Swiss German (de-CH) is opt-in only: a
// de-CH browser gets standard German, the dialect comes from the language menu.
export const BASE_LANGS = ['de', 'fr', 'it', 'en']

const base = (tag) => String(tag || '').toLowerCase().split(/[-_]/)[0]

export function pickLanguage({ saved, search = '', languages = [], supported = BASE_LANGS } = {}) {
  let wanted = ''
  try { wanted = new URLSearchParams(search).get('lang') || '' } catch { /* bad search string */ }
  wanted = wanted.toLowerCase()
  if (BASE_LANGS.includes(wanted) && supported.includes(wanted)) return wanted
  if (saved && supported.includes(saved)) return saved
  for (const tag of languages) {
    const b = base(tag)
    if (BASE_LANGS.includes(b) && supported.includes(b)) return b
  }
  return 'en'
}

// The browser's list; older WebViews only have navigator.language
export const browserLanguages = () => {
  const n = typeof navigator === 'undefined' ? {} : navigator
  return n.languages && n.languages.length ? [...n.languages] : [n.language].filter(Boolean)
}
