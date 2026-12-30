// The e-mail address the sign-in window fills in ("Remember my email", owner
// 30.12.2026): kept on this device only when it was ticked, also after a sign
// out; never the password. Off, a shared device or a deleted account: gone.
const KEY = 'ov_sign_in_email'

export function rememberedEmail() {
  try { return localStorage.getItem(KEY) || '' } catch { return '' }
}

/** @param {string} email '' forgets it */
export function rememberEmail(email) {
  try {
    if (email) localStorage.setItem(KEY, email)
    else localStorage.removeItem(KEY)
  } catch { /* private mode: asked again next time */ }
}
