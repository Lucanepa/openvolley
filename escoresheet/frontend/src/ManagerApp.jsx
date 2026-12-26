import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink, LogIn, LogOut, Menu, RotateCw, ScrollText, UserPlus, Users } from 'lucide-react'
import { useAuth } from './contexts/AuthContext'
import ManageConsole, { manageTabsFor } from './components/manage/ManageConsole'
import LoginModal from './components/auth/LoginModal'
import SignUpForm from './components/auth/SignUpForm'
import { askLicence } from './components/auth/licenceAsk'
import LayeredModal from './components/Modal'
import { apiAuth } from './lib/apiClient'
import { takeHandoffFromLocation } from './utils/managerHandoff'
import { ConfirmEmailPage, ResetPasswordPage } from './components/auth/AuthLinkPages'
import { AppSpinner, Button, cn, consoleHeaderBtn, FOCUS_RING, GateScreen, MenuPopover, Modal } from './ui'
import LanguageSelect from './components/LanguageSelect'
import { scorerAppUrlFor, SIGN_UP_HASH } from './utils/managerSite'
import { parseAuthLinkHash, takeAuthLinkFromLocation } from './utils/authLinks'
import { useManagerBrand } from './managerBrand'
import LegalLinks from './legal/LegalLinks'
import { accessForApp } from './lib/access'
import { fetchMe, joinApp } from './lib/accountApi'
import { toast } from './ui/uiStore'
import DiagnosticsSection from './diagnostics/DiagnosticsSection'

/**
 * manager.openvolley.app: the manage console as a site of its own, for
 * admins (every tab) and competition managers (saved teams).
 *
 *   #reset?token= / #confirm?token= (the links of the account emails;
 *   manager-main.jsx strips them from the URL before the first render and
 *   passes them in as `authLink`; a link opened in a tab that already shows
 *   the site only changes the hash, useHashRoute takes it then) -> set a new
 *   password / confirm the email, whether or not someone is signed in. These
 *   are never routes or tabs.
 *   signed out                  -> sign-in card (the app's LoginModal)
 *   signed out, #signup         -> "Create account" page (SignUpForm); the
 *                                  scorer apps link here: accounts are made
 *                                  on this site only
 *   signed in, profile unknown  -> loading, then "try again"
 *   pending (no role yet)       -> "waiting for approval" ("confirm your email"
 *                                  first while the address is not)
 *   scorer, no manage role      -> "you're all set", with a request for a role
 *   other roles (referee only)  -> "no access", with a request for a role
 *   admin / competition manager -> ManageConsole, full screen
 *
 * Hiding tabs is cosmetic, as in the app: the server refuses every action
 * the account's roles do not allow.
 *
 * Built twice (src/managerBrand.js): OpenVolley's manager as above, and
 * OpenBeach's (manager-beach.openvolley.app), where the roles are the beach
 * ones and an account that has not joined OpenBeach yet first gets "Join
 * OpenBeach" (POST /api/account/join; one login for both apps, plan 1.1).
 */

// How long a signed-in account may show "loading" before offering a retry.
export const ACCOUNT_LOAD_TIMEOUT_MS = 8000


/**
 * The tab named in the URL hash, or null. No list of tab ids here: the
 * console owns them and opens its first allowed tab for an id it does not
 * know (or this account may not see), so a tab added to ManageConsole is
 * restored from the hash without a change in this file.
 */
export function tabFromHash() {
  try {
    const hash = window.location.hash
    // An email link (#reset?token= / #confirm?token=) is no tab
    if (parseAuthLinkHash(hash)) return null
    // A handover (utils/managerHandoff.js) is no tab either
    if (/^#?handoff=/.test(hash)) return null
    return hash.replace(/^#/, '') || null
  } catch {
    return null
  }
}

/**
 * The hash route of a signed-out visitor ('signup' or ''), kept in step with
 * the URL. An email link that arrives as a hash change (opened in a tab that
 * already shows the site: no reload, so manager-main.jsx never saw it) is no
 * route: it is taken out of the URL at once and handed to `onAuthLink`.
 */
function useHashRoute(onAuthLink) {
  const [route, setRoute] = useState(() => tabFromHash() || '')
  useEffect(() => {
    const onHash = () => {
      const link = takeAuthLinkFromLocation()
      if (link) {
        setRoute('')
        onAuthLink?.(link)
        return
      }
      setRoute(tabFromHash() || '')
    }
    window.addEventListener('hashchange', onHash)
    window.addEventListener('popstate', onHash)
    return () => {
      window.removeEventListener('hashchange', onHash)
      window.removeEventListener('popstate', onHash)
    }
  }, [onAuthLink])
  // A new history entry, so the browser's Back returns to the sign-in card
  const go = useCallback((next) => {
    try {
      const { pathname, search } = window.location
      window.history.pushState(window.history.state, '', next ? `#${next}` : `${pathname}${search}`)
    } catch { /* no history */ }
    setRoute(next || '')
  }, [])
  // The same, in place: no history entry (replaceState fires no hashchange,
  // so the route state is set here too, or it would keep the old hash)
  const replace = useCallback((next) => {
    try {
      const { pathname, search } = window.location
      window.history.replaceState(window.history.state, '', next ? `#${next}` : `${pathname}${search}`)
    } catch { /* no history */ }
    setRoute(next || '')
  }, [])
  return [route, go, replace]
}

/** The brand's text for `key`: OpenBeach's own (managerBeach.*) where it has one. */
function useBrandText() {
  const { t } = useTranslation()
  const brand = useManagerBrand()
  const beach = brand.app === 'beach'
  return {
    brand,
    beach,
    signInHeading: t(beach ? 'managerBeach.signInHeading' : 'managerSite.signInHeading'),
    signInBody: t(beach ? 'managerBeach.signInBody' : 'managerSite.signInBody'),
    noAccountYet: t(beach ? 'managerBeach.noAccountYet' : 'managerSite.noAccountYet'),
    // OpenVolley's sign-up has no line under the heading (owner's decision)
    signUpBody: beach ? t('managerBeach.signUpBody') : null,
    waitingBody: t(beach ? 'managerBeach.waitingBody' : 'managerSite.waitingBody'),
    allSetBody: t(beach ? 'managerBeach.allSetBody' : 'managerSite.allSetBody'),
    openApp: t(beach ? 'managerBeach.openApp' : 'managerSite.openApp'),
    openAppLong: t(beach ? 'managerBeach.openAppLong' : 'managerSite.openAppLong'),
    appUrl: scorerAppUrlFor(brand)
  }
}

function Logo({ className }) {
  const brand = useManagerBrand()
  return <img src={brand.lockup} alt={brand.name} className={className} />
}

// "Open the scorer app" as a full-width link button
function accountName(user, profile) {
  const name = [profile?.first_name, profile?.last_name].filter(Boolean).join(' ').trim()
  return name || user?.email || ''
}

/**
 * The gate's footer: the product and the version of the code it runs. The
 * version is OpenVolley's (one code base, two builds), so the OpenBeach
 * build names it as such instead of "OpenBeach 2.x" (OpenBeach has its own
 * version numbers).
 */
export function managerFooter(brand, version = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '') {
  const v = String(version || '').trim()
  if (brand?.app === 'beach') return v ? `${brand.name} · OpenVolley ${v}` : brand.name
  return `${brand?.name || 'OpenVolley'} ${v}`.trim()
}

function Gate({ width, className, children }) {
  const { t } = useTranslation()
  const brand = useManagerBrand()
  return (
    <GateScreen
      width={width}
      className={className}
      logo={<Logo className="h-9 w-auto" />}
      eyebrow={t('managerSite.eyebrow')}
      corner={<LanguageSelect compact />}
      footer={managerFooter(brand)}
      below={<div className="space-y-1.5"><div><ManagerLogsButton link /></div><LegalLinks className="text-[11px] text-stone-400" /></div>}
    >
      {children}
    </GateScreen>
  )
}

function SignInScreen({ initialMode = null, onCreateAccount }) {
  const { t } = useTranslation()
  const text = useBrandText()
  // initialMode 'signin' | 'forgot': opened from an email-link page
  const [open, setOpen] = useState(!!initialMode)
  return (
    <>
      <Gate>
        <div data-testid="manager-sign-in" className="text-center">
          <h1 className="text-xl font-bold tracking-tight text-stone-900">{text.signInHeading}</h1>
          <p className="mt-2 text-sm text-stone-600">{text.signInBody}</p>
          <Button variant="hero" block icon={LogIn} onClick={() => setOpen(true)} className="mt-6">
            {t('managerSite.signIn')}
          </Button>
          <div className="mt-5 border-t border-stone-100 pt-4">
            <p className="text-xs text-stone-500">{text.noAccountYet}</p>
            <Button variant="secondary" size="lg" block icon={UserPlus} onClick={onCreateAccount} className="mt-2">
              {t('managerSite.createAccount')}
            </Button>
          </div>
        </div>
      </Gate>
      <LoginModal
        open={open}
        initialForgot={initialMode === 'forgot'}
        onClose={() => setOpen(false)}
        onSwitchToSignUp={() => { setOpen(false); onCreateAccount() }}
      />
    </>
  )
}

/** #signup: accounts are made here (the scorer apps link to this page). */
function SignUpScreen({ onSignedUp, onBack }) {
  const { t } = useTranslation()
  const text = useBrandText()
  const [loginOpen, setLoginOpen] = useState(false)
  return (
    <>
      <Gate width="md" className="p-6 sm:p-8">
        <div data-testid="manager-sign-up">
          <div className="mb-5 text-center">
            <h1 className="text-xl font-bold tracking-tight text-stone-900">{t('managerSite.signUpHeading')}</h1>
            {text.signUpBody && <p className="mt-2 text-sm text-stone-600">{text.signUpBody}</p>}
          </div>
          <SignUpForm
            onSignedUp={onSignedUp}
            onSwitchToLogin={() => setLoginOpen(true)}
            // db/025: OpenVolley's sign-up says what the account does (clubs
            // are OpenVolley's: OpenBeach's sign-up asks nothing)
            askRoles={!text.beach}
            // OpenBeach: an address that already has an account (OpenVolley's
            // or OpenBeach's) signs in with its password and then joins
            existingAccountMessage={text.beach ? t('managerBeach.existingAccount') : undefined}
          />
          <p className="mt-2 text-center">
            <button type="button" onClick={onBack} className={cn('min-h-11 text-xs text-stone-500 transition-colors hover:text-stone-800', FOCUS_RING, 'rounded')}>
              {t('managerSite.backToSignIn')}
            </button>
          </p>
        </div>
      </Gate>
      <LoginModal open={loginOpen} onClose={() => setLoginOpen(false)} onSwitchToSignUp={() => setLoginOpen(false)} />
    </>
  )
}

/**
 * The header's Logs (OpenVolley's manager; manager-main.jsx installs the
 * technical log): diagnostics mode, its export and "Send to support", the
 * same section as the scorer app's Options › Logs. Signed in or not.
 */
function ManagerLogsButton({ link = false }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <>
      {link ? (
        // signed out: a quiet link under the card, not a header button over the logo
        <button type="button" className="text-[11px] text-stone-400 underline underline-offset-2 hover:text-stone-600" onClick={() => setOpen(true)} data-testid="manager-logs">
          {t('managerSite.logsLink')}
        </button>
      ) : (
        <button type="button" className={consoleHeaderBtn} onClick={() => setOpen(true)} aria-label={t('managerSite.logs')} title={t('managerSite.logs')} data-testid="manager-logs">
          <ScrollText size={14} aria-hidden />
          <span className="hidden sm:inline">{t('managerSite.logs')}</span>
        </button>
      )}
      <LogsModal open={open} onClose={() => setOpen(false)} />
    </>
  )
}

function LogsModal({ open, onClose }) {
  const { t } = useTranslation()
  return (
    <Modal open={open} onClose={onClose} title={t('managerSite.logs')} icon={ScrollText} closeLabel={t('common.close', 'Close')}>
      <DiagnosticsSection testIdPrefix="manager" tool="manager" app="indoor" db={null} showAlert={(message, type) => (type === 'error' ? toast.error(message) : toast.info(message))} />
    </Modal>
  )
}

function SignOutButton({ block = false }) {
  const { t } = useTranslation()
  const { signOut } = useAuth()
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    try { await signOut() } finally { setBusy(false) }
  }
  if (block) {
    return (
      <Button variant="secondary" block size="lg" icon={LogOut} loading={busy} onClick={run}>
        {t('managerSite.signOut')}
      </Button>
    )
  }
  return (
    <button type="button" className={consoleHeaderBtn} onClick={run} disabled={busy} aria-label={t('managerSite.signOut')} title={t('managerSite.signOut')}>
      <LogOut size={14} aria-hidden />
      <span className="hidden sm:inline">{t('managerSite.signOut')}</span>
    </button>
  )
}

function SignedInAs() {
  const { t } = useTranslation()
  const { user, profile } = useAuth()
  const name = accountName(user, profile)
  if (!name) return null
  return <p className="mt-4 truncate text-xs text-stone-500">{t('managerSite.signedInAs', { name })}</p>
}

/** Signed in, but the profile (roles) is not known yet. */
function AccountLoadingScreen() {
  const { t } = useTranslation()
  const { user, fetchProfile } = useAuth()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => setFailed(true), ACCOUNT_LOAD_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [])

  const retry = async () => {
    setBusy(true)
    const row = await fetchProfile(user.id)
    setBusy(false)
    setFailed(!row)
  }

  return (
    <Gate>
      <div data-testid="manager-account-loading" className="text-center">
        {failed ? (
          <>
            <p role="alert" className="text-sm text-stone-700">{t('managerSite.accountNotLoaded')}</p>
            <Button variant="hero" block icon={RotateCw} loading={busy} onClick={retry} className="mt-5">
              {t('managerSite.retry')}
            </Button>
          </>
        ) : (
          <AppSpinner size={72} label={t('managerSite.loadingAccount')} srLabel={t('managerSite.loadingAccount')} />
        )}
        <SignedInAs />
        <div className="mt-4"><SignOutButton block /></div>
      </div>
    </Gate>
  )
}

/** "Desktop / Android app? Just sign in there" + the link to the web app. */
function ConsoleHeaderActions() {
  const text = useBrandText()
  const { user, profile } = useAuth()
  const name = accountName(user, profile)
  return (
    <>
      {name && <span className="hidden min-w-0 max-w-[16rem] truncate text-xs text-stone-500 lg:inline" title={name}>{name}</span>}
      <div className="hidden items-center gap-3 lg:flex">
        <a href={text.appUrl} className={consoleHeaderBtn} aria-label={text.openAppLong} title={text.openAppLong}>
          <ExternalLink size={14} aria-hidden />
          <span>{text.openApp}</span>
        </a>
        <ManagerLogsButton />
        <LanguageSelect compact />
        <SignOutButton />
      </div>
      <ConsolePhoneMenu name={name} />
    </>
  )
}

const PHONE_MENU_ITEM = cn('flex min-h-11 w-full items-center gap-3 rounded-lg border-0 bg-transparent px-3 text-left text-sm font-medium text-stone-700 no-underline transition-colors hover:bg-stone-100', FOCUS_RING)

/** Below lg (phones, tablets) the header has room for one button of these (owner 26.12.2026: the row ran off the screen, Sign out with it). */
function ConsolePhoneMenu({ name }) {
  const { t } = useTranslation()
  const text = useBrandText()
  const { signOut } = useAuth()
  const [open, setOpen] = useState(false)
  const [logsOpen, setLogsOpen] = useState(false)
  const buttonRef = useRef(null)
  const close = () => setOpen(false)
  return (
    <>
      <button ref={buttonRef} type="button" className={cn(consoleHeaderBtn, 'px-2 lg:hidden')} onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={t('header.menu')} title={t('header.menu')} data-testid="manager-menu">
        <Menu size={16} aria-hidden />
      </button>
      {/* above the console (z 1100) */}
      <MenuPopover open={open} onClose={close} anchorRef={buttonRef} label={t('header.menu')} role="group" modal={false} zIndex={1200} className="min-w-[230px]">
        {name && <p className="m-0 truncate px-3 pb-1 pt-2 text-xs text-stone-500">{name}</p>}
        <a href={text.appUrl} className={PHONE_MENU_ITEM}><ExternalLink size={16} aria-hidden />{text.openApp}</a>
        <button type="button" className={PHONE_MENU_ITEM} onClick={() => { close(); setLogsOpen(true) }} data-testid="manager-menu-logs"><ScrollText size={16} aria-hidden />{t('managerSite.logs')}</button>
        <div className="px-3 py-1.5"><LanguageSelect /></div>
        <button type="button" className={PHONE_MENU_ITEM} onClick={() => { close(); signOut() }} data-testid="manager-menu-sign-out"><LogOut size={16} aria-hidden />{t('managerSite.signOut')}</button>
      </MenuPopover>
      <LogsModal open={logsOpen} onClose={() => setLogsOpen(false)} />
    </>
  )
}

/**
 * OpenBeach's manager: has the signed-in account joined OpenBeach? A role of
 * the app or the global admin counts as joined (as on the server); otherwise
 * GET /api/me says. null while unknown. OpenVolley's manager never asks (an
 * account without any membership counts as indoor there).
 */
function useAppMembership(app, userId, ownAccess) {
  // Nothing to ask: OpenVolley's manager, nobody signed in, roles not known
  // yet, or a role of the app / the global admin (members by definition)
  const ask = app === 'beach' && !!userId && !!ownAccess && !ownAccess.isAdmin && !(ownAccess.roles?.length > 0)
  const key = ask ? `${app}:${userId}` : null
  const [state, setState] = useState({ key: null, member: null })
  useEffect(() => {
    if (!key) return undefined
    let live = true
    fetchMe().then((res) => {
      if (!live) return
      // Unreadable (offline, server error): carry on to the waiting or no-access step
      setState({ key, member: res?.error ? true : res?.data?.apps?.[app]?.member !== false })
    })
    return () => { live = false }
  }, [key, app])
  const joined = useCallback(() => setState({ key, member: true }), [key])
  if (!key) return { member: true, joined }
  return { member: state.key === key ? state.member : null, joined }
}

/** Signed in on OpenBeach's manager with an account that has not joined OpenBeach. */
function JoinAppScreen({ app, onJoined }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const join = async () => {
    setBusy(true)
    setError('')
    const res = await joinApp(app)
    setBusy(false)
    if (res?.error) return setError(t('managerBeach.joinFailed'))
    onJoined()
  }
  return (
    <Gate>
      <div data-testid="manager-join-app">
        <div className="text-center">
          <Users className="mx-auto h-8 w-8 text-stone-400" aria-hidden />
          <h1 className="mt-3 text-base font-semibold text-stone-900">{t('managerBeach.joinTitle')}</h1>
          <p className="mt-1.5 text-sm text-stone-600">{t('managerBeach.joinBody')}</p>
        </div>
        {error && <p role="alert" className="mt-4 text-xs font-medium text-red-600">{error}</p>}
        <Button variant="hero" block icon={UserPlus} loading={busy} disabled={busy} onClick={join} className="mt-5">
          {t('managerBeach.joinButton')}
        </Button>
        <div className="text-center"><SignedInAs /></div>
        <div className="mt-4"><SignOutButton block /></div>
      </div>
    </Gate>
  )
}

/** The page behind an email link, in the gate card. */
function AuthLinkScreen({ link, onDone }) {
  return (
    <Gate>
      {link.page === 'reset'
        ? <ResetPasswordPage token={link.token} lang={link.lang} onSignIn={() => onDone('signin')} onRequestNew={() => onDone('forgot')} />
        : <ConfirmEmailPage token={link.token} onSignIn={() => onDone('signin')} />}
    </Gate>
  )
}

function ManagerPages({ authLink = null }) {
  const { t, i18n } = useTranslation()
  const { user, profile, access, meLoaded, loading, signOut, refreshUser } = useAuth()
  const brand = useManagerBrand()
  // OpenVolley's manager: the access itself; OpenBeach's: the beach flags
  const own = accessForApp(access, brand.app)
  const membership = useAppMembership(brand.app, user?.id ?? null, user && access?.known ? own : null)
  const [tab, setTab] = useState(tabFromHash)
  const [link, setLink] = useState(authLink)
  const [signInMode, setSignInMode] = useState(null)
  const takeLink = useCallback((next) => {
    setLink(next)
    setSignInMode(null)
  }, [])
  const [route, goRoute, replaceRoute] = useHashRoute(takeLink)
  // After sign-up, the profile shows "account created" and where the link went
  // (this session only; kept from the waiting screen, owner 19.12.2026)
  const [justSignedUp, setJustSignedUp] = useState(false)
  const [linkSentTo, setLinkSentTo] = useState(null)
  const [linkQueued, setLinkQueued] = useState(false)

  // The link carries the language the email was written in (en/de/fr/it):
  // follow it unless the site already shows that language (de-CH for de).
  const linkLang = link?.lang
  useEffect(() => {
    if (linkLang && String(i18n.language || '').split('-')[0] !== linkLang) i18n.changeLanguage(linkLang)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkLang])

  const leaveLink = useCallback(async (mode) => {
    // After a reset every session of the account is revoked: drop this one too.
    if (link?.page === 'reset' && user) {
      try { await signOut() } catch { /* the server already revoked it */ }
    }
    // Confirmed while signed in: the session still holds the unconfirmed user
    if (link?.page === 'confirm' && user) refreshUser?.()
    setLink(null)
    setSignInMode(mode)
  }, [link, user, signOut, refreshUser])

  // Signed in: #signup has done its job (and is no console tab). The route is
  // cleared too, so signing out later shows the sign-in card, not the sign-up page
  useEffect(() => {
    if (!user || route !== SIGN_UP_HASH) return
    replaceRoute('')
    setTab(null)
  }, [user, route, replaceRoute])

  // An account without a licence number is asked for it once the manager opens
  // (LicenceAskHost; owner 23.11.2026), unless it said "Later" here since its
  // last sign-in
  const userId = user?.id ?? null
  useEffect(() => { if (userId) askLicence(userId) }, [userId])

  // "Account created" belongs to the session that made the account only
  const isSignedIn = Boolean(user)
  useEffect(() => {
    if (isSignedIn) return
    setJustSignedUp(false)
    setLinkSentTo(null)
  }, [isSignedIn])

  const openSignUp = useCallback(() => {
    // "Back to sign in" shows the card, not the dialog an email link opened
    setSignInMode(null)
    goRoute(SIGN_UP_HASH)
  }, [goRoute])

  const onSignedUp = useCallback(({ signedIn, linkSentTo: sentTo = null, linkQueued: queued = false }) => {
    if (!signedIn) return
    setJustSignedUp(true)
    setLinkSentTo(sentTo)
    setLinkQueued(queued)
  }, [])

  // The open tab lives in the URL hash, so a reload or a bookmark keeps it.
  // `push`: a page of its own (a game's roster), so Back returns to the tab
  const selectTab = useCallback((id, { push = false } = {}) => {
    setTab(id)
    try {
      if (push) window.history.pushState(window.history.state, '', `#${id}`)
      else window.history.replaceState(window.history.state, '', `#${id}`)
    } catch { /* no history */ }
  }, [])
  // Back and Forward (and an address typed in) open the tab or page of the URL
  useEffect(() => {
    const onPop = () => {
      const next = tabFromHash()
      if (next) setTab(next)
    }
    window.addEventListener('popstate', onPop)
    window.addEventListener('hashchange', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      window.removeEventListener('hashchange', onPop)
    }
  }, [])

  // the account this page load's profile and /api/me answered for (the gate below)
  const loadedFor = useRef(null)

  if (link) return <div className="ov-kit"><AuthLinkScreen link={link} onDone={leaveLink} /></div>

  if (loading) {
    return (
      <div className="ov-kit flex min-h-[var(--ov-vh100)] items-center justify-center bg-gradient-to-br from-stone-100 via-stone-50 to-stone-100 p-4">
        <AppSpinner size={72} label={t('managerSite.loadingAccount')} srLabel={t('managerSite.loadingAccount')} />
      </div>
    )
  }
  if (!user) {
    return (
      <div className="ov-kit">
        {route === SIGN_UP_HASH
          ? <SignUpScreen onSignedUp={onSignedUp} onBack={() => goRoute('')} />
          : <SignInScreen initialMode={signInMode} onCreateAccount={openSignUp} />}
      </div>
    )
  }
  if (!access.known) return <div className="ov-kit"><AccountLoadingScreen /></div>
  // This page load's own answers first: the profile (roles) and /api/me (the
  // clubs and teams managed). Decided from the cache, a team or club manager
  // saw the waiting screen, My club / My teams popped in, and #myteams
  // opened Accounts first (owner 2026-11-11, "doesn't look loaded together").
  // Offline the cache is all there is. Once in, a later failed profile read
  // (a token refresh) does not take the console away.
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false
  if (profile && meLoaded) loadedFor.current = user.id
  if (!offline && loadedFor.current !== user.id) return <div className="ov-kit"><AccountLoadingScreen /></div>
  // Every account has the profile tab (ManageConsole); OpenBeach's accounts
  // without a role there first join it (JoinAppScreen)
  if (manageTabsFor(access, brand).length <= 1) {
    if (membership.member === null) return <div className="ov-kit"><AccountLoadingScreen /></div>
    if (membership.member === false) return <div className="ov-kit"><JoinAppScreen app={brand.app} onJoined={membership.joined} /></div>
  }

  // No onClose: there is no app to go back to; the header links to it instead.
  return <ManageConsole tab={tab} onTab={selectTab} headerActions={<ConsoleHeaderActions />} signUpNotes={{ justSignedUp, linkSentTo, linkQueued }} />
}

/** The profile tab of the open console (ManageConsole reads the hash; the page is told). */
function showProfileTab() {
  try { window.history.replaceState(window.history.state, '', '#profile') } catch { /* no history */ }
  window.dispatchEvent(new Event('hashchange'))
}

/**
 * A handover from a scorer app (utils/managerHandoff.js): the profile opens
 * signed in as the account that asked. The same account already here: nothing
 * is exchanged, the profile just shows (the token runs out). Another account
 * here: asked first, its sign-in here ends. Nobody here: signed in at once.
 */
function HandoffHost({ token, onDone }) {
  const { t } = useTranslation()
  const { user, loading, signOut, signInWithHandover } = useAuth()
  const [ask, setAsk] = useState(null) // { email, proceed } while a switch waits for the answer
  const started = useRef(false)

  useEffect(() => {
    if (loading || started.current) return
    started.current = true
    const exchange = async () => {
      if (user) await signOut()
      const r = await signInWithHandover(token)
      if (r.error) toast.error(t('auth.handoffExpired'))
      else showProfileTab()
      onDone()
    }
    const run = async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        toast.info(t('auth.profileNeedsInternet'))
        onDone()
        return
      }
      const peeked = await apiAuth.peekManagerHandover(token)
      if (peeked.error) {
        toast.error(t('auth.handoffExpired'))
        onDone()
        return
      }
      // whose token it is: the address only. The same account already here:
      // nothing to exchange. Otherwise an exchange follows a click (never a
      // silent sign-in, so a link cannot sign this browser in unasked)
      const target = peeked.data.user
      const same = !!user?.email && user.email.toLowerCase() === String(target.email).toLowerCase()
      if (same) {
        showProfileTab()
        onDone()
        return
      }
      setAsk({ email: target.email, switching: !!user, proceed: () => { setAsk(null); void exchange() } })
    }
    void run()
  }, [loading, user, token, signOut, signInWithHandover, onDone, t])

  if (!ask) return null
  return (
    // above the console (z 1100): the question comes while the console is up
    <LayeredModal title={ask.switching ? t('auth.handoffSwitchTitle') : t('auth.handoffSignInTitle')} open onClose={onDone} width={420} zIndex={10050}>
      <div className="ov-kit space-y-4" data-testid="handoff-switch">
        <p className="text-sm text-stone-600">
          {ask.switching
            ? t('auth.handoffSwitchBody', { current: user?.email || '', next: ask.email })
            : t('auth.handoffSignInBody', { next: ask.email })}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" size="lg" onClick={onDone}>{t('common.cancel', 'Cancel')}</Button>
          <Button variant="primary" size="lg" onClick={ask.proceed} data-testid="handoff-switch-confirm">
            {ask.switching ? t('auth.handoffSwitchConfirm') : t('auth.handoffSignInConfirm')}
          </Button>
        </div>
      </div>
    </LayeredModal>
  )
}

// `handoff`: a token read before the first render (managerRoot.jsx); a later one
// (the page is open already) comes by hash change.
export default function ManagerApp({ authLink = null, handoff: initialHandoff = null }) {
  const [handoff, setHandoff] = useState(initialHandoff)
  useEffect(() => {
    const onHash = () => {
      const token = takeHandoffFromLocation()
      if (token) setHandoff(token)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  return (
    <>
      {handoff && <HandoffHost key={handoff} token={handoff} onDone={() => setHandoff(null)} />}
      <ManagerPages authLink={authLink} />
    </>
  )
}
