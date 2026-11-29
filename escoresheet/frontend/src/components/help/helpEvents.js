// A dialog's help button opens the scorer app's help panel on the dialog's
// own screen (helpSections.js HELP_SCREENS): the panel lives in App, the
// dialogs are opened from several places (header menu, Options, the scoring
// screen), so they ask for it with a window event, as OPEN_RESTORE_EVENT does.

export const OPEN_HELP_EVENT = 'ov:open-help'

// The hall server's guide (section hall-server, its steps): Connect tablets'
// "How to set up the hall server" and the tablets' Connect to server screen
export const HALL_SERVER_GUIDE = Object.freeze({ section: 'hall-server', question: 'steps' })

/**
 * Opens the help panel on `screen` (App listens); `section` / `question`:
 * a section of that screen open first, and one of its questions open
 * (ContextualHelpPanel openSection / openQuestion).
 */
export function openHelp(screen, { section = null, question = null } = {}, win = typeof window !== 'undefined' ? window : undefined) {
  if (!win || !screen) return
  win.dispatchEvent(new CustomEvent(OPEN_HELP_EVENT, { detail: { screen, section, question } }))
}
