const TITLES = {
  'home-coach': ['homeCoach', 'Home coach signature'],
  'home-captain': ['homeCaptain', 'Home captain signature'],
  'away-coach': ['awayCoach', 'Away coach signature'],
  'away-captain': ['awayCaptain', 'Away captain signature']
}

/** The signature pad's title for a pre-match slot ('home-coach', ...), in the UI language. */
export function signaturePadTitle(slot, t) {
  const [key, fallback] = TITLES[slot] || ['title', 'Signature']
  return t(`signature.${key}`, fallback)
}
