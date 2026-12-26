import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react'
import en from '../i18n/locales/en.json'
import de from '../i18n/locales/de.json'
import deCH from '../i18n/locales/de-CH.json'
import fr from '../i18n/locales/fr.json'
import it_ from '../i18n/locales/it.json'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, opts) => (typeof opts === 'string' ? opts : key),
    i18n: { language: 'en', changeLanguage: vi.fn() }
  })
}))

const auth = vi.hoisted(() => ({ value: null }))
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth.value }))

const handover = vi.hoisted(() => ({ peek: vi.fn(async () => ({ data: { user: { email: 'scorer@example.ch' } }, error: null })) }))
const api = vi.hoisted(() => ({
  admin: {
    listAccounts: vi.fn(async () => ({ data: { accounts: [] }, error: null, status: 200 })),
    listOfficialGames: vi.fn(async () => ({ data: { games: [] }, error: null, status: 200 })),
    listMatches: vi.fn(async () => ({ data: { matches: [] }, error: null, status: 200 })),
    listAudit: vi.fn(async () => ({ data: { entries: [], next_before: null }, error: null, status: 200 }))
  },
  savedTeamsApi: { fetchBundle: vi.fn(async () => ({ data: { version: '0', competitions: [], teams: [] }, error: null, status: 200 })) },
  scoresheetsApi: { list: vi.fn(async () => ({ data: { matches: [] }, error: null, status: 200 })), pdf: vi.fn() }
}))
vi.mock('../lib/accountApi', async (orig) => ({ ...(await orig()), admin: api.admin, savedTeamsApi: api.savedTeamsApi, scoresheetsApi: api.scoresheetsApi }))
vi.mock('../db/savedTeams', () => ({ storeSavedTeamsBundle: vi.fn(async () => []) }))
vi.mock('../lib/apiClient', () => ({
  apiAuth: new Proxy({ peekManagerHandover: (...a) => handover.peek(...a) }, { get: (t, k) => (k in t ? t[k] : vi.fn(async () => ({ data: null, error: null }))) }),
  // the profile tab's own calls (sessions, passkeys, security) answer nothing here
  apiFrom: () => {
    const b = { select: () => b, in: () => b, limit: () => b, then: (r) => Promise.resolve({ data: [], error: null }).then(r) }
    return b
  },
  apiRequest: vi.fn()
}))

import ManagerApp, { ACCOUNT_LOAD_TIMEOUT_MS, tabFromHash } from '../ManagerApp'
import { accessFromRoles, NO_ACCESS } from '../lib/access'

const CONFIRMED_AT = '2026-10-01T08:00:00Z'

function setAuth({ user: given = { id: 'u-1', email: 'admin@club.ch' }, roles = [], known = true, loading = false, profile, meLoaded = true } = {}) {
  // Confirmed unless the test says otherwise (email_confirmed_at: null)
  const user = given && !('email_confirmed_at' in given) ? { ...given, email_confirmed_at: CONFIRMED_AT } : given
  auth.value = {
    user,
    profile: profile ?? (user ? { user_id: user.id, first_name: 'Ada', last_name: 'Admin', roles } : null),
    access: user ? { ...accessFromRoles(roles), known } : NO_ACCESS,
    loading,
    // this page load's /api/me answered (the console waits for it)
    meLoaded: meLoaded && !!user,
    signIn: vi.fn(async () => ({ error: null })),
    signUp: vi.fn(async () => ({ data: { user: { id: 'u-new', email_confirmed_at: '2026-10-07T08:00:00Z' } }, error: null })),
    signOut: vi.fn(async () => ({ error: null })),
    resetPassword: vi.fn(),
    fetchProfile: vi.fn(async () => null),
    resendConfirmation: vi.fn(async () => ({ data: { sent: true }, error: null })),
    refreshUser: vi.fn(async () => null),
    signInWithHandover: vi.fn(async () => ({ data: null, error: null }))
  }
}

// jsdom runs on localhost: the dev server serves the app on this origin
const APP_URL = `${window.location.origin}/`
const railButtons = () => within(screen.getAllByRole('navigation')[0]).getAllByRole('button')

describe('ManagerApp (manager.openvolley.app)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.history.replaceState(null, '', '/')
  })
  afterEach(() => vi.useRealTimers())

  it('waits for the session with a labelled spinner', () => {
    setAuth({ user: null, loading: true })
    render(<ManagerApp />)
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(screen.queryByTestId('manager-sign-in')).toBeNull()
  })

  it('signed out: the sign-in card opens the app sign-in dialog; "Create account" opens #signup', () => {
    setAuth({ user: null })
    render(<ManagerApp />)
    const card = screen.getByTestId('manager-sign-in')
    expect(within(card).getByRole('heading', { name: 'managerSite.signInHeading' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: 'managerSite.signIn' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByLabelText('Email')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Password')).toBeInTheDocument()
    expect(screen.queryByTestId('manage-console')).toBeNull()
    // the dialog's "Don't have an account?" stays on this site (no link to the scorer app)
    expect(within(dialog).queryByTestId('create-account-link')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create account' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByTestId('manager-sign-up')).toBeInTheDocument()
    expect(window.location.hash).toBe('#signup')
  })

  it('links the legal pages under the card and on the sign-up page, with the terms sentence', () => {
    setAuth({ user: null })
    render(<ManagerApp />)
    const hrefs = () => [...screen.getAllByTestId('legal-links')[0].querySelectorAll('a')].map((a) => a.getAttribute('href'))
    expect(hrefs()).toEqual([
      'https://openvolley.app/en/privacy', 'https://openvolley.app/en/terms',
      'https://openvolley.app/en/imprint', 'https://openvolley.app/en/open-source'
    ])
    fireEvent.click(screen.getByRole('button', { name: 'managerSite.createAccount' }))
    // the sentence's links: src/legal/__tests__ (t() here returns the key)
    const sentence = within(screen.getByTestId('manager-sign-up')).getByTestId('signup-legal')
    expect(sentence).toHaveTextContent('legal.signUpConsent')
    // above the submit button
    expect(sentence.compareDocumentPosition(within(screen.getByTestId('signup-form')).getByRole('button', { name: 'Create account' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // no tick box: a free service, the sentence is enough (the only boxes are
    // "What do you do?", db/025: what the account asks for, not a consent)
    const requests = within(screen.getByTestId('signup-form')).getByTestId('signup-requests')
    expect(within(screen.getByTestId('signup-form')).queryAllByRole('checkbox').filter((box) => !requests.contains(box))).toEqual([])
  })

  it('signed out: the card\'s own "Create account" button opens the sign-up page, "back" returns', () => {
    setAuth({ user: null })
    render(<ManagerApp />)
    fireEvent.click(screen.getByRole('button', { name: 'managerSite.createAccount' }))
    expect(window.location.hash).toBe('#signup')
    const page = screen.getByTestId('manager-sign-up')
    fireEvent.click(within(page).getByRole('button', { name: 'managerSite.backToSignIn' }))
    expect(window.location.hash).toBe('')
    expect(screen.getByTestId('manager-sign-in')).toBeInTheDocument()
  })

  it('admin: the full console, no "back to the app", a link to the app and sign out', async () => {
    setAuth({ roles: ['admin'] })
    render(<ManagerApp />)
    expect(screen.getByTestId('manage-console')).toBeInTheDocument()
    expect(railButtons().map(b => b.textContent)).toEqual([
      'manage.tabs.accounts', 'manage.accounts.filterPending', 'manage.accounts.filterAll', 'manage.tabs.clubs', 'manage.tabs.games',
      'manage.tabs.matches', 'manage.tabs.scoresheets', 'manage.tabs.calendar', 'manage.tabs.audit', 'manage.tabs.activity', 'manage.tabs.teams', 'manage.tabs.settings', 'manage.tabs.profile'
    ])
    expect(screen.queryByRole('button', { name: 'manage.backToApp' })).toBeNull()
    expect(screen.getByRole('link', { name: 'managerSite.openAppLong' })).toHaveAttribute('href', APP_URL)
    expect(screen.getByTitle('Ada Admin')).toBeInTheDocument()
    await waitFor(() => expect(api.admin.listAccounts).toHaveBeenCalled())

    fireEvent.click(screen.getByRole('button', { name: 'managerSite.signOut' }))
    await waitFor(() => expect(auth.value.signOut).toHaveBeenCalled())
  })

  it('Logs: signed in or not, the header opens diagnostics mode and "Send to support"', async () => {
    setAuth({ user: null })
    const { unmount } = render(<ManagerApp />)
    fireEvent.click(screen.getByTestId('manager-logs'))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByTestId('manager-diagnostics-switch')).toBeInTheDocument()
    expect(within(dialog).getByTestId('manager-support-log-open')).toBeInTheDocument()
    unmount()
    setAuth({ roles: ['admin'] })
    render(<ManagerApp />)
    expect(screen.getByTestId('manager-logs')).toBeInTheDocument()
    await waitFor(() => expect(api.admin.listAccounts).toHaveBeenCalled())
  })

  it('phone: the header menu holds the scorer app, the Logs, the language and Sign out', async () => {
    setAuth({ roles: ['admin'] })
    render(<ManagerApp />)
    await waitFor(() => expect(api.admin.listAccounts).toHaveBeenCalled())
    const menu = () => screen.getByRole('group', { name: 'header.menu' })
    fireEvent.click(screen.getByTestId('manager-menu'))
    expect(within(menu()).getByRole('link')).toHaveAttribute('href', APP_URL)
    expect(within(menu()).getByLabelText('managerSite.language')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('manager-menu-logs'))
    expect(within(screen.getByRole('dialog')).getByTestId('manager-diagnostics-switch')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'header.menu' })).toBeNull()
    fireEvent.click(screen.getByTestId('manager-menu'))
    fireEvent.click(screen.getByTestId('manager-menu-sign-out'))
    expect(auth.value.signOut).toHaveBeenCalled()
  })

  it('admin: the tab follows the URL hash both ways', async () => {
    window.history.replaceState(null, '', '/#audit')
    setAuth({ roles: ['admin'] })
    render(<ManagerApp />)
    expect(railButtons().find(b => b.getAttribute('aria-current') === 'page').textContent).toBe('manage.tabs.audit')
    await waitFor(() => expect(api.admin.listAudit).toHaveBeenCalled())
    fireEvent.click(railButtons().find(b => b.textContent === 'manage.tabs.clubs'))
    expect(window.location.hash).toBe('#clubs')
    expect(railButtons().find(b => b.getAttribute('aria-current') === 'page').textContent).toBe('manage.tabs.clubs')
  })

  it('the hash is handed to the console as is: a tab added there is restored too', () => {
    // no copy of the console's tab ids in ManagerApp (they would go stale)
    window.history.replaceState(null, '', '/#competitions')
    expect(tabFromHash()).toBe('competitions')
    window.history.replaceState(null, '', '/#teams')
    expect(tabFromHash()).toBe('teams')
    window.history.replaceState(null, '', '/')
    expect(tabFromHash()).toBeNull()
  })

  it('admin: an unknown tab in the hash opens the first tab', async () => {
    window.history.replaceState(null, '', '/#no-such-tab')
    setAuth({ roles: ['admin'] })
    render(<ManagerApp />)
    expect(railButtons().find(b => b.getAttribute('aria-current') === 'page').textContent).toBe('manage.accounts.filterPending')
    await waitFor(() => expect(api.admin.listAccounts).toHaveBeenCalled())
  })

  it('competition manager: scoresheets and saved teams, whatever the hash asks', async () => {
    window.history.replaceState(null, '', '/#accounts')
    setAuth({ roles: ['competition_manager'] })
    render(<ManagerApp />)
    expect(railButtons().map(b => b.textContent)).toEqual(['manage.tabs.scoresheets', 'manage.matches.filterAll', 'manage.matches.filterClosed', 'manage.matches.filterOpen', 'manage.tabs.calendar', 'manage.tabs.teams', 'manage.tabs.settings', 'manage.tabs.profile'])
    await waitFor(() => expect(api.scoresheetsApi.list).toHaveBeenCalledWith(expect.objectContaining({ app: 'indoor' })))
    expect(api.admin.listAccounts).not.toHaveBeenCalled()
  })

  it('pending account, confirmed elsewhere: "already confirmed" re-reads the user', async () => {
    setAuth({ user: { id: 'u-2', email: 'lea@club.ch', email_confirmed_at: null }, roles: [] })
    auth.value.resendConfirmation = vi.fn(async () => ({ data: { sent: false, already_confirmed: true }, error: null }))
    render(<ManagerApp />)
    fireEvent.click(screen.getByRole('button', { name: 'authEmail.resend' }))
    await waitFor(() => expect(auth.value.refreshUser).toHaveBeenCalledTimes(1))
  })

  it('signed in on #signup: the hash is dropped and the console opens its first tab', async () => {
    window.history.replaceState(null, '', '/#signup')
    setAuth({ roles: ['admin'] })
    render(<ManagerApp />)
    expect(screen.getByTestId('manage-console')).toBeInTheDocument()
    await waitFor(() => expect(window.location.hash).toBe(''))
    expect(railButtons().find(b => b.getAttribute('aria-current') === 'page').textContent).toBe('manage.accounts.filterPending')
  })

  it('signed in but roles not known yet: loading, then a retry that re-reads the profile', async () => {
    vi.useFakeTimers()
    setAuth({ roles: [], known: false, profile: null })
    render(<ManagerApp />)
    const page = screen.getByTestId('manager-account-loading')
    expect(within(page).getByRole('status')).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(ACCOUNT_LOAD_TIMEOUT_MS) })
    expect(within(page).getByRole('alert')).toHaveTextContent('managerSite.accountNotLoaded')
    vi.useRealTimers()
    fireEvent.click(within(page).getByRole('button', { name: 'managerSite.retry' }))
    await waitFor(() => expect(auth.value.fetchProfile).toHaveBeenCalledWith('u-1'))
  })
  it('a scorer without a manage role: the profile is the only tab, no "no access" screen', async () => {
    setAuth({ roles: ['scorer'] })
    render(<ManagerApp />)
    expect(await screen.findByTestId('profile-content')).toBeInTheDocument()
    expect(railButtons().map(b => b.textContent)).toEqual(['manage.tabs.profile'])
    expect(screen.queryByTestId('manager-no-access')).toBeNull()
  })

  it('a pending account lands on its profile (the pending banner is there), not on a waiting screen', async () => {
    setAuth({ roles: [], known: true })
    render(<ManagerApp />)
    expect(await screen.findByTestId('profile-content')).toBeInTheDocument()
    expect(screen.queryByTestId('manager-waiting')).toBeNull()
  })
})

describe('ManagerApp #signup (accounts are made here)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.history.replaceState(null, '', '/#signup')
  })
  afterEach(() => window.history.replaceState(null, '', '/'))

  const fill = (page, values) => {
    for (const [label, value] of Object.entries(values)) {
      fireEvent.change(within(page).getByLabelText(label), { target: { value } })
    }
  }
  const valid = {
    'First name': 'Lea',
    'Last name': 'Muster',
    Email: 'lea@club.ch',
    Password: 'secret1234',
    'Confirm password': 'secret1234',
    // required since 23.11.2026 (owner: "have registered people insert their licence n")
    'auth.licenceNumber': '123456'
  }

  it('the page: every field of the sign-up, the licence number required, no date of birth, a way back to sign in', () => {
    setAuth({ user: null })
    render(<ManagerApp />)
    const page = screen.getByTestId('manager-sign-up')
    expect(within(page).getByRole('heading', { name: 'managerSite.signUpHeading' })).toBeInTheDocument()
    for (const label of ['First name', 'Last name', 'Country', 'auth.licenceNumber', 'Email', 'Password', 'Confirm password']) {
      expect(within(page).getByLabelText(label)).toBeInTheDocument()
    }
    // db/048 (owner 2026-11-19): no date of birth at sign-up
    expect(within(page).queryByLabelText(/birth/i)).toBeNull()
    expect(within(page).getByLabelText('First name')).toBeRequired()
    expect(within(page).getByLabelText('Last name')).toBeRequired()
    // a dropdown with Switzerland only, for now
    const country = within(page).getByLabelText('Country')
    expect(country.tagName).toBe('SELECT')
    expect(country).toHaveValue('CHE')
    expect(within(country).getAllByRole('option').map(o => o.value)).toEqual(['CHE'])
    // no line under the heading on OpenVolley (OpenBeach keeps its own)
    expect(within(page).queryByText('managerSite.signUpBody')).toBeNull()
    // the licence number: required (owner 23.11.2026), empty, digits only, at most 7
    const licence = within(page).getByLabelText('auth.licenceNumber')
    expect(licence).toHaveValue('')
    expect(licence).toBeRequired()
    expect(licence).toHaveAttribute('inputmode', 'numeric')
    expect(within(page).getByText('auth.licenceNumberHint')).toBeInTheDocument()
    fireEvent.change(licence, { target: { value: 'SV 12 34-567 89' } })
    expect(licence).toHaveValue('1234567')
    expect(within(page).getByText('access.signUpPendingNote')).toBeInTheDocument()
    // "Already have an account? Sign in" opens the sign-in dialog here
    fireEvent.click(within(page).getByRole('button', { name: 'Sign in' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('checks the names, the passwords and the licence number before asking the server', async () => {
    setAuth({ user: null })
    render(<ManagerApp />)
    const page = screen.getByTestId('manager-sign-up')
    const submit = () => fireEvent.click(within(page).getByRole('button', { name: 'Create account' }))

    fill(page, { ...valid, 'Confirm password': 'other12' })
    submit()
    expect(await within(page).findByRole('alert')).toHaveTextContent('Passwords do not match')

    fill(page, { ...valid, Password: 'abc', 'Confirm password': 'abc' })
    submit()
    expect(await within(page).findByRole('alert')).toHaveTextContent('Password must be at least 10 characters')

    fill(page, { ...valid, 'Last name': '  ' })
    submit()
    expect(await within(page).findByRole('alert')).toHaveTextContent('auth.nameRequired')

    fill(page, { ...valid, 'auth.licenceNumber': '123' })
    submit()
    expect(await within(page).findByText('auth.licenceNumberInvalid')).toBeInTheDocument()
    expect(within(page).getByLabelText('auth.licenceNumber')).toHaveAttribute('aria-invalid', 'true')

    // none at all: the browser holds the form (required), nothing is sent
    fill(page, { ...valid, 'auth.licenceNumber': 'SV' })
    expect(within(page).getByLabelText('auth.licenceNumber')).toHaveValue('')
    submit()
    expect(within(page).getByLabelText('auth.licenceNumber').validity.valueMissing).toBe(true)
    expect(auth.value.signUp).not.toHaveBeenCalled()
  })

  it('sends the trimmed fields and the licence number, never a date of birth', async () => {
    setAuth({ user: null })
    render(<ManagerApp />)
    const page = screen.getByTestId('manager-sign-up')
    fill(page, { ...valid, Email: ' lea@club.ch ', 'First name': ' Lea ' })
    fireEvent.click(within(page).getByRole('button', { name: 'Create account' }))
    await waitFor(() => expect(auth.value.signUp).toHaveBeenCalledWith('lea@club.ch', 'secret1234', {
      firstName: 'Lea', lastName: 'Muster', country: 'CHE', licenceNumber: '123456'
    }, { requests: [] }))
  })

  it('an account that must be confirmed by email: "check your email" and a sign-in button', async () => {
    setAuth({ user: null })
    auth.value.signUp = vi.fn(async () => ({ data: { user: { id: 'u-new', email_confirmed_at: null } }, error: null }))
    render(<ManagerApp />)
    const page = screen.getByTestId('manager-sign-up')
    fill(page, { ...valid, 'auth.licenceNumber': '0123456' })
    fireEvent.click(within(page).getByRole('button', { name: 'Create account' }))
    const done = await within(page).findByTestId('signup-done')
    expect(done).toHaveTextContent('Check your email to confirm your account')
    expect(auth.value.signUp.mock.calls[0][2]).toEqual({ firstName: 'Lea', lastName: 'Muster', country: 'CHE', licenceNumber: '0123456' })
    expect(auth.value.signIn).not.toHaveBeenCalled()
    fireEvent.click(within(done).getByRole('button', { name: 'Sign in' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('a server error shows in the form', async () => {
    setAuth({ user: null })
    auth.value.signUp = vi.fn(async () => ({ data: null, error: { message: 'This email is already registered' } }))
    render(<ManagerApp />)
    const page = screen.getByTestId('manager-sign-up')
    fill(page, valid)
    fireEvent.click(within(page).getByRole('button', { name: 'Create account' }))
    expect(await within(page).findByRole('alert')).toHaveTextContent('This email is already registered')
  })
})

describe('managerSite strings', () => {
  const locales = { en, de, 'de-CH': deCH, fr, it: it_ }
  it.each(Object.keys(locales))('%s has every managerSite key', (lng) => {
    expect(Object.keys(locales[lng].managerSite).sort()).toEqual(Object.keys(en.managerSite).sort())
    for (const [k, v] of Object.entries(locales[lng].managerSite)) expect(v, `${lng} ${k}`).toBeTruthy()
    expect(locales[lng].managerSite.openManager).toContain('{{host}}')
    expect(locales[lng].managerSite.signedInAs).toContain('{{name}}')
  })
  it('Swiss German writes ss', () => {
    expect(JSON.stringify(deCH.managerSite)).not.toContain('ß')
  })
})

// The Manager's handover (utils/managerHandoff.js): an exchange follows a click, always
describe('ManagerApp handover from a scorer app', () => {
  const TOKEN = 'a'.repeat(43)
  beforeEach(() => { handover.peek.mockClear() })

  it('signed out: asks first, and exchanges only after the button', async () => {
    setAuth({ user: null })
    render(<ManagerApp handoff={TOKEN} />)
    expect(await screen.findByTestId('handoff-switch')).toBeInTheDocument()
    expect(handover.peek).toHaveBeenCalledWith(TOKEN)
    expect(auth.value.signInWithHandover).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('handoff-switch-confirm'))
    await waitFor(() => expect(auth.value.signInWithHandover).toHaveBeenCalledWith(TOKEN))
  })

  it('the same account already signed in (by address): no question, no exchange', async () => {
    setAuth({ user: { id: 'u-9', email: 'Scorer@example.ch' }, roles: ['scorer'] })
    render(<ManagerApp handoff={TOKEN} />)
    await waitFor(() => expect(handover.peek).toHaveBeenCalled())
    expect(screen.queryByTestId('handoff-switch')).toBeNull()
    expect(auth.value.signInWithHandover).not.toHaveBeenCalled()
  })

  it('another account signed in: asked, and the old sign-in ends only on the button', async () => {
    setAuth({ user: { id: 'u-1', email: 'other@club.ch' }, roles: ['scorer'] })
    render(<ManagerApp handoff={TOKEN} />)
    expect(await screen.findByTestId('handoff-switch')).toBeInTheDocument()
    expect(auth.value.signOut).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('handoff-switch-confirm'))
    await waitFor(() => expect(auth.value.signInWithHandover).toHaveBeenCalledWith(TOKEN))
    expect(auth.value.signOut).toHaveBeenCalled()
  })
})
