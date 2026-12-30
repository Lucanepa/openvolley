import { useState, useEffect, useMemo, useRef } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useTranslation } from 'react-i18next'
import { useAlert } from '../contexts/AlertContext'
import { useScaledLayout } from '../hooks/useScaledLayout'
import { db } from '../db/db'
import { matchInfoFromLocal, benchPlays } from '../db/matchRepository'
import { getToolMode } from '../utils/toolMode'
import { apiFrom } from '../lib/apiClient'
import SignaturePad from './SignaturePad'
import { saveMatchSignature, clearMatchSignatures } from '../utils/saveSignature'
import { rosterSignatureKey, staleSignatureFields, signaturesClearedRemark, signatureReplacedRemark } from '../domain/rosterSignatures'
import { cloudGameN } from '../domain/sheetInputs'
import { phoneSignContext, signatureSource, signatureUpdate, SLOT_OF_ROLE, PRE_MATCH_SIGNATURE_FIELD as SIGNATURE_FIELD_OF_ROLE } from '../domain/phoneSignature'
import { coinTossConfirmIssues, rosterNumberIssues } from '../domain/coinTossChecks'
import { coinTossChoiceOf, coinTossDraftOf } from '../domain/coinTossDraft'
import Modal from './Modal'
import MenuList from './MenuList'
import ballFallback from '../ball_fallback.png'
import { isLocalOnly } from '../domain/matchKind'

// Primary ball image (with a bundled copy as fallback)
// The bundled, content-hashed ball (brand/ball.svg): an unhashed /ball.png could
// stay cached (old green ball) after an update
const ballImage = ballFallback
import { exportMatchData } from '../utils/backupManager'
import { uploadBackupToCloud, uploadLogsToCloud } from '../utils/logger'
import { sendsCloudBackup } from '../utils/globalCloud'
import { uploadScoresheetAsync } from '../utils/scoresheetUploader'
import { getBackendUrl } from '../utils/backendConfig'
import { relayMatchKey } from '../utils/serverDataSync'
import { runConnectionChecks, checksOutcome, readOfflineMode } from '../utils/preMatchChecks'
import { setExtId, eventExtId } from '../utils/syncIds'
import { openAppWindow, openFailedMessageKey } from '../utils/openAppWindow'
import { teamBoxStyle } from '../utils/teamColours'
import { deriveTeamShortLabel } from '../domain/teamIdentity'
import { FileTextIcon, SearchIcon, TrashIcon } from './icons'
import { ArrowLeft, ArrowLeftRight, ArrowRight } from 'lucide-react'
import { Button } from '../ui/Button.jsx'
import IdField from './IdField'
import { idLabelOf, idModeOf } from '../domain/idMode'
import StackLabel from './StackLabel'
import { MenuPopover } from '../ui/MenuPopover.jsx'
import { useFormStack } from '../hooks/useFormStack'
import { usePhoneWidth } from '../hooks/usePhoneWidth'
import { focusLeaves, steadyOrder } from '../utils/rosterOrder'
import { isShirtNumber, typedShirtNumber, shirtNumberProblem } from '../domain/roster'
import MissingInfo from './MissingInfo'
import { liberoChoices, liberoValueOf, newPlayerLibero, withLoneLiberoAsL1 } from '../domain/liberoChoices'
import { isWalkthroughMatch } from './walkthrough/walkthroughStore'
import { askConfirm } from '../utils/askConfirm.js'
import { signaturePadTitle } from './signature/signaturePadTitle'

// volleyui (RESTYLE-SPEC P3b). Sign A/B and the coach/captain sign buttons are
// the kit outline button until signed, then the emerald success state: a
// collected signature is "done", not "selected".
const SIGNED_CLASS = 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-50'
// The Scoresheet menu trigger: the kit toolbar button (white, stone-200
// hairline, shadow-sm), h-11 for the tablet.
const TOOLBAR_TRIGGER = 'inline-flex items-center justify-center gap-2 h-11 px-4 rounded-lg border border-stone-200 bg-white text-sm font-medium text-stone-700 shadow-sm hover:bg-stone-50 transition-colors'
// Section head inside the roster dialog: a name on the dark 1.5px rule
// (kit SectionHeader); the count stays in the translated string.
const SECTION_HEAD = 'flex items-center justify-between gap-2 border-b-[1.5px] border-stone-800 pb-1.5 mb-2'
const SECTION_TITLE = 'text-[11px] font-bold uppercase tracking-wider text-stone-800'
// Row tool: a square icon button that turns red on hover (delete).
const ROW_ICON_BTN = 'relative after:absolute after:-inset-1.5 h-8 w-8 inline-flex items-center justify-center rounded-lg border border-stone-200 bg-white text-stone-500 hover:bg-red-50 hover:text-red-600 hover:border-red-200 transition-colors'
// A field in the roster dialog's table: no box until it has the focus, its text
// still in line with the column's head (the padding hangs out to the left)
const ROSTER_CELL_FIELD = { width: 'calc(100% + 8px)', marginLeft: '-8px', padding: '4px 8px', background: 'transparent', border: 'none', borderRadius: '6px', color: 'var(--text)', fontSize: '12px' }
// Form label (one tone per form: the kit "form" label).
const FIELD_LABEL = 'block text-xs font-medium text-stone-500 mb-1'
// Neutral, labelled spinner ring (kit: spinners are stone and always labelled).
const SPINNER_RING = { border: '4px solid #e7e5e4', borderTop: '4px solid #57534e' }

// Generate a placeholder signature image (wavy line) for test matches
function generatePlaceholderSignature() {
  const canvas = document.createElement('canvas')
  canvas.width = 200
  canvas.height = 60
  const ctx = canvas.getContext('2d')
  ctx.strokeStyle = '#333'
  ctx.lineWidth = 2
  ctx.beginPath()
  const startX = 20
  const startY = 35
  ctx.moveTo(startX, startY)
  for (let x = startX; x < 180; x += 5) {
    ctx.lineTo(x, startY + Math.sin((x - startX) * 0.1) * 8 + (Math.random() - 0.5) * 4)
  }
  ctx.stroke()
  return canvas.toDataURL('image/png')
}

// Hook to detect if we should use compact sizing
function useCompactMode() {
  const [isCompact, setIsCompact] = useState(() => window.innerHeight < 700 || window.innerWidth < 600)

  useEffect(() => {
    const checkSize = () => {
      setIsCompact(window.innerHeight < 700 || window.innerWidth < 600)
    }
    window.addEventListener('resize', checkSize)
    return () => window.removeEventListener('resize', checkSize)
  }, [])

  return isCompact
}

// Bench roles constant
const BENCH_ROLES = [
  { value: 'Coach', label: 'C', fullLabel: 'Coach' },
  { value: 'Assistant Coach 1', label: 'AC1', fullLabel: 'Assistant Coach 1' },
  { value: 'Assistant Coach 2', label: 'AC2', fullLabel: 'Assistant Coach 2' },
  { value: 'Physiotherapist', label: 'P', fullLabel: 'Physiotherapist' },
  { value: 'Medic', label: 'M', fullLabel: 'Medic' }
]

// Date formatting helpers
function formatDateToDDMMYYYY(dateStr) {
  if (!dateStr) return ''
  const parts = dateStr.split('-')
  if (parts.length !== 3) return dateStr
  const [year, month, day] = parts
  return `${day}.${month}.${year}`
}

function formatDateToISO(dateStr) {
  if (!dateStr) return ''
  // Handle both dot and slash separators (dd.mm.yyyy or dd/mm/yyyy)
  const separator = dateStr.includes('/') ? '/' : '.'
  const parts = dateStr.split(separator)
  if (parts.length !== 3) return dateStr
  const [day, month, year] = parts
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
}

// Normalize DOB to dd.mm.yyyy format
function normalizeDob(dob) {
  if (!dob) return ''
  // If already in ISO format (yyyy-mm-dd), convert to dd.mm.yyyy
  if (dob.includes('-') && dob.length === 10 && dob.indexOf('-') === 4) {
    const [year, month, day] = dob.split('-')
    return `${day}.${month}.${year}`
  }
  // If using slashes (dd/mm/yyyy), convert to dots
  if (dob.includes('/')) {
    return dob.replace(/\//g, '.')
  }
  return dob
}

const getRoleOrder = (role) => {
  const roleMap = {
    'Coach': 0,
    'Assistant Coach 1': 1,
    'Assistant Coach 2': 2,
    'Physiotherapist': 3,
    'Medic': 4
  }
  return roleMap[role] ?? 999
}

const sortBenchByHierarchy = (bench) => {
  return [...bench].sort((a, b) => getRoleOrder(a.role) - getRoleOrder(b.role))
}

const initBench = role => ({ role, firstName: '', lastName: '', dob: '' })

// Team name in landscape: two lines, then the ellipsis
const TEAM_NAME_CLAMP = { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' }

export default function CoinToss({ matchId, onConfirm, onBack, lfpTrackingEnabled = false }) {
  const { t, i18n } = useTranslation()
  const { showAlert } = useAlert()
  const { vmin } = useScaledLayout()
  // Portrait: the libero select's empty option reads "No libero" (its column
  // head is hidden there); landscape keeps the blank option. The option is
  // keyed on the orientation, so turning back replaces the node: a select
  // keeps the width of a longer text when only its option's text changes.
  const formStack = useFormStack()
  // A phone held upright (under 640 px): the screen takes its content's
  // height, sizes in rem (they follow the Android font size) and labels that
  // fit on one line. It was the tablet layout squeezed: names cut to
  // "VBC Muster…", Back over the title, buttons on three lines, the ball in a
  // tall empty middle (the owner, 2026-10-21).
  const phone = usePhoneWidth()
  // The roster rows' libero select: no libero, L1, L2 (domain/liberoChoices
  // says which a row offers). Its empty option in a portrait row (its column
  // head is hidden there): "No libero", small and grey while nothing is
  // chosen (.libero-unset, as the setup roster); it read "Libero", which
  // made "Libero / L1 / L2" look like three kinds (the owner, 27.11.2026).
  // Keyed on the text: see formStack above.
  const liberoNone = !formStack
    ? { key: 'blank', text: '' }
    : { key: 'stack', text: t('matchSetup.noLibero', 'No libero') }
  const LIBERO_SHORT = { libero1: 'L1', libero2: 'L2' }

  // Compact mode disabled - always use full layout
  const isCompact = false

  // Responsive sizing - scales with viewport height
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768
  const vhScale = Math.max(0.6, Math.min(1.4, vh / 900)) // scale factor based on viewport height
  const sizes = isCompact ? {
    headerFont: `${Math.round(22 * vhScale)}px`,
    teamButtonFont: `${Math.round(15 * vhScale)}px`,
    teamButtonPadding: `${Math.round(10 * vhScale)}px ${Math.round(14 * vhScale)}px`,
    volleyballSize: `${Math.round(60 * vhScale)}px`,
    // Unified button size for roster, sign, and switch buttons
    actionButtonFont: `${Math.round(14 * vhScale)}px`,
    actionButtonPadding: `${Math.round(10 * vhScale)}px clamp(8px, 3vw, ${Math.round(20 * vhScale)}px)`,
    actionButtonMinWidth: `min(${Math.round(180 * vhScale)}px, 100%)`,
    actionButtonMinHeight: `${Math.round(44 * vhScale)}px`,
    confirmButtonFont: `${Math.round(16 * vhScale)}px`,
    confirmButtonPadding: `${Math.round(14 * vhScale)}px ${Math.round(28 * vhScale)}px`,
    gap: Math.round(12 * vhScale),
    marginBottom: Math.round(24 * vhScale)
  } : {
    headerFont: `${Math.round(32 * vhScale)}px`,
    teamButtonFont: `${Math.round(22 * vhScale)}px`,
    teamButtonPadding: `${Math.round(14 * vhScale)}px ${Math.round(24 * vhScale)}px`,
    volleyballSize: `${Math.round(100 * vhScale)}px`,
    // Unified button size for roster, sign, and switch buttons
    actionButtonFont: `${Math.round(18 * vhScale)}px`,
    // The sides shrink on a phone, or "Show roster (12)" broke onto three
    // lines and spilled out of its button
    actionButtonPadding: `${Math.round(12 * vhScale)}px clamp(8px, 3vw, ${Math.round(28 * vhScale)}px)`,
    // Never wider than its half of the screen: on a phone the fixed width
    // ran the roster and sign buttons past the card's edges (2026-10-13)
    actionButtonMinWidth: `min(${Math.round(220 * vhScale)}px, 100%)`,
    actionButtonMinHeight: `${Math.round(52 * vhScale)}px`,
    confirmButtonFont: `${Math.round(20 * vhScale)}px`,
    confirmButtonPadding: `${Math.round(18 * vhScale)}px ${Math.round(36 * vhScale)}px`,
    gap: Math.round(24 * vhScale),
    marginBottom: Math.round(32 * vhScale)
  }
  if (phone) Object.assign(sizes, {
    headerFont: '1.5rem',
    teamButtonFont: '1.125rem',
    teamButtonPadding: '10px 8px',
    actionButtonFont: '0.9375rem',
    actionButtonPadding: '10px',
    actionButtonMinWidth: '100%',
    actionButtonMinHeight: '48px',
    confirmButtonFont: '1rem',
    confirmButtonPadding: '14px 12px',
    gap: 12
  })

  // Team info state (loaded from DB)
  const [home, setHome] = useState(t('common.homeTeam'))
  const [away, setAway] = useState(t('common.awayTeam'))

  // Rosters
  const [homeRoster, setHomeRoster] = useState([])
  const [awayRoster, setAwayRoster] = useState([])

  // Add player form state
  const [homeNum, setHomeNum] = useState('')
  const [homeFirst, setHomeFirst] = useState('')
  const [homeLast, setHomeLast] = useState('')
  const [homeDob, setHomeDob] = useState('')
  const [homeLibero, setHomeLibero] = useState('')
  const [homeCaptain, setHomeCaptain] = useState(false)
  const [awayNum, setAwayNum] = useState('')
  const [awayFirst, setAwayFirst] = useState('')
  const [awayLast, setAwayLast] = useState('')
  const [awayDob, setAwayDob] = useState('')
  const [awayLibero, setAwayLibero] = useState('')
  const [awayCaptain, setAwayCaptain] = useState(false)

  // Bench
  const [benchHome, setBenchHome] = useState([initBench('Coach')])
  const [benchAway, setBenchAway] = useState([initBench('Coach')])

  // Coin toss state
  const [teamA, setTeamA] = useState('home')
  const [teamB, setTeamB] = useState('away')
  const [serveA, setServeA] = useState(true)
  const [serveB, setServeB] = useState(false)

  // UI state
  const [rosterModal, setRosterModal] = useState(null) // 'teamA' | 'teamB' | null
  // The roster's row order while focus is in it: a row keeps its place while
  // its number is typed (utils/rosterOrder)
  const [rosterEditOrder, setRosterEditOrder] = useState(null)
  // (a list closed with focus in it fires no blur)
  useEffect(() => { setRosterEditOrder(null) }, [rosterModal])
  const [signatureMenuA, setSignatureMenuA] = useState(false)
  const [signatureMenuB, setSignatureMenuB] = useState(false)
  // The Sign A / Sign B buttons: their coach / captain menu hangs from them (ui/MenuPopover.jsx)
  const signAButtonRef = useRef(null)
  const signBButtonRef = useRef(null)
  const [addPlayerModal, setAddPlayerModal] = useState(null)
  const [deletePlayerModal, setDeletePlayerModal] = useState(null)
  const [noticeModal, setNoticeModal] = useState(null)
  const [initModal, setInitModal] = useState(null) // { status: 'syncing' | 'verifying' | 'success' | 'error', message: string }
  const [starting, setStarting] = useState(false) // the confirmed coin toss is starting the match
  const [openSignature, setOpenSignature] = useState(null)
  const [rosterModalSignature, setRosterModalSignature] = useState(null) // 'coach' | 'captain' | null - for signing within roster modal

  // Track original roster/bench data when modal opens for change detection
  const originalRosterDataRef = useRef(null) // { roster: [], bench: [] }
  // The roster each signature given in the open roster dialog was given for
  // (match-row field -> domain/rosterSignatures rosterSignatureKey)
  const rosterSignedForRef = useRef({})

  // Signatures
  const [homeCoachSignature, setHomeCoachSignature] = useState(null)
  const [homeCaptainSignature, setHomeCaptainSignature] = useState(null)
  const [awayCoachSignature, setAwayCoachSignature] = useState(null)
  const [awayCaptainSignature, setAwayCaptainSignature] = useState(null)
  const [savedSignatures, setSavedSignatures] = useState({
    homeCoach: null, homeCaptain: null, awayCoach: null, awayCaptain: null
  })
  // "Signed on phone" of the signatures given here (field -> source | null),
  // written with the images on confirm (docs/qr-signing-spec.md 5.6)
  const [signatureSources, setSignatureSources] = useState({})
  const noteSignatureSource = (role, dataUrl, meta) => {
    const field = SIGNATURE_FIELD_OF_ROLE[role]
    if (field) setSignatureSources(prev => ({ ...prev, [field]: signatureSource(dataUrl, meta) }))
  }

  // Helper function to compare roster/bench for changes
  const hasRosterChanges = (originalRoster, currentRoster, originalBench, currentBench) => {
    if (!originalRoster || !originalBench) return false
    if (originalRoster.length !== currentRoster.length) return true
    if (originalBench.length !== currentBench.length) return true

    // Compare each player
    for (let i = 0; i < originalRoster.length; i++) {
      const orig = originalRoster[i]
      const curr = currentRoster[i]
      if (orig.number !== curr.number || orig.firstName !== curr.firstName ||
        orig.lastName !== curr.lastName || orig.dob !== curr.dob ||
        orig.libero !== curr.libero || orig.isCaptain !== curr.isCaptain) {
        return true
      }
    }

    // Compare each bench official
    for (let i = 0; i < originalBench.length; i++) {
      const orig = originalBench[i]
      const curr = currentBench[i]
      if (orig.role !== curr.role || orig.firstName !== curr.firstName ||
        orig.lastName !== curr.lastName || orig.dob !== curr.dob) {
        return true
      }
    }

    return false
  }

  // Sync roster changes to database
  const syncRosterToDatabase = async (teamType, roster, bench) => {
    if (!match) return

    const teamId = teamType === 'home' ? match.homeTeamId : match.awayTeamId
    if (!teamId) return

    try {
      await db.transaction('rw', db.players, db.matches, db.sync_queue, async () => {
        // Get existing players
        const existingPlayers = await db.players.where('teamId').equals(teamId).toArray()

        // Update or add players: by shirt number, else by name (two players
        // without a number are not the same player: null === null matched
        // every numberless player to the first one)
        const sameNumber = (a, b) => a.number != null && a.number !== '' && b.number != null && b.number !== '' && Number(a.number) === Number(b.number)
        const samePlayer = (a, b) => sameNumber(a, b) || (a.lastName === b.lastName && a.firstName === b.firstName)
        for (const player of roster) {
          const existingPlayer = existingPlayers.find(ep => samePlayer(ep, player))

          if (existingPlayer) {
            await db.players.update(existingPlayer.id, {
              number: player.number,
              firstName: player.firstName,
              lastName: player.lastName,
              dob: player.dob,
              libero: player.libero,
              isCaptain: player.isCaptain
            })
          } else {
            await db.players.add({
              teamId,
              number: player.number,
              firstName: player.firstName,
              lastName: player.lastName,
              dob: player.dob,
              libero: player.libero || '',
              isCaptain: player.isCaptain || false
            })
          }
        }

        // Delete players that are no longer in roster
        for (const ep of existingPlayers) {
          const stillExists = roster.some(p => samePlayer(ep, p))
          if (!stillExists) {
            await db.players.delete(ep.id)
          }
        }

        // Update bench in match
        const benchField = teamType === 'home' ? 'bench_home' : 'bench_away'
        await db.matches.update(match.id, { [benchField]: bench })
      })

      console.log(`[CoinToss] Roster synced for ${teamType} team (local)`)

      // Also sync to Supabase if match has seed_key
      if (match.seed_key) {
        try {
          const isHome = teamType === 'home'
          const teamKey = isHome ? 'home_team' : 'away_team'
          const playersKey = isHome ? 'players_home' : 'players_away'
          const benchKey = isHome ? 'bench_home' : 'bench_away'
          const teamName = isHome ? home : away
          const color = isHome ? homeColor : awayColor

          // Update matches table. The proxy does not return written rows, so the
          // cloud UUID for match_live_state is looked up separately below.
          await apiFrom('matches')
            .update({
              [teamKey]: {
                name: teamName?.trim() || '',
                color: color
              },
              [playersKey]: roster.map(p => ({
                number: p.number || null,
                first_name: p.firstName || '',
                last_name: p.lastName || '',
                dob: p.dob || null,
                is_captain: !!p.isCaptain,
                is_lfp: !!p.isLfp,
                libero: p.libero || null
              })),
              [benchKey]: bench || []
            })
            .eq('external_id', match.seed_key)

          console.log(`[CoinToss] Roster synced for ${teamType} team (Supabase)`)

          const { data: supabaseMatch } = await apiFrom('matches')
            .select('id')
            .eq('external_id', match.seed_key)
            .maybeSingle()

          // Also update match_live_state if it exists (just team info, not deprecated columns)
          if (supabaseMatch?.id) {
            const coinTossTeamA = match.coinTossTeamA || 'home'
            const homeIsTeamA = coinTossTeamA === 'home'
            // Determine if this team is Team A or Team B
            const isTeamA = (isHome && homeIsTeamA) || (!isHome && !homeIsTeamA)
            const colorLiveKey = isTeamA ? 'team_a_color' : 'team_b_color'
            const shortLiveKey = isTeamA ? 'team_a_short' : 'team_b_short'
            const nameLiveKey = isTeamA ? 'team_a_name' : 'team_b_name'

            await apiFrom('match_live_state')
              .update({
                [colorLiveKey]: color,
                [shortLiveKey]: deriveTeamShortLabel(teamName),
                [nameLiveKey]: teamName?.trim() || '',
                updated_at: new Date().toISOString()
              })
              .eq('match_id', supabaseMatch.id)

            console.log(`[CoinToss] Team info synced for ${teamType} team (match_live_state)`)
          }
        } catch (supabaseErr) {
          console.warn('[CoinToss] Failed to sync roster to Supabase:', supabaseErr)
        }
      }
    } catch (error) {
      console.error('[CoinToss] Failed to sync roster:', error)
    }
  }

  // Load match data
  const match = useLiveQuery(async () => {
    if (!matchId) return null
    try {
      return await db.matches.get(matchId)
    } catch (error) {
      console.error('Unable to load match', error)
      return null
    }
  }, [matchId])
  // An easy match (domain/easyMatch.js): no rosters or signatures to show
  const isEasyMatch = match?.easy === true
  // What the column beside a name holds (domain/idMode): the licence (or a
  // date of birth) in a Swiss match; a Global match's own choice
  const idMode = idModeOf(match)
  const idLabel = idLabelOf(t, idMode, t('roster.dateOfBirth'))
  const idHeading = idLabelOf(t, idMode, t('roster.dob'))

  // Colours can't change here. The team's own colour first, as on the
  // scoreboard (Manual Adjustments edits only the team, a test match sets
  // only the teams), then the match's copy
  const [teamColours, setTeamColours] = useState({ home: null, away: null })
  const homeColor = teamColours.home || match?.homeColor || '#ef4444'
  const awayColor = teamColours.away || match?.awayColor || '#3b82f6'

  // Check if coin toss was previously confirmed
  // Use the dedicated coinTossConfirmed field instead of signature comparison
  // This prevents false positives when signatures were already set in MatchSetup
  const isCoinTossConfirmed = useMemo(() => {
    return !!match?.coinTossConfirmed
  }, [match?.coinTossConfirmed])

  // Load initial data from DB
  useEffect(() => {
    if (!matchId || !match) return

    async function loadData() {
      try {
        // Load teams
        const [homeTeam, awayTeam] = await Promise.all([
          match.homeTeamId ? db.teams.get(match.homeTeamId) : null,
          match.awayTeamId ? db.teams.get(match.awayTeamId) : null
        ])
        setTeamColours({ home: homeTeam?.color || null, away: awayTeam?.color || null })

        if (homeTeam) {
          setHome(homeTeam.name || t('common.homeTeam'))
        }
        if (awayTeam) {
          setAway(awayTeam.name || t('common.awayTeam'))
        }

        // Load rosters
        const [homePlayers, awayPlayers] = await Promise.all([
          match.homeTeamId ? db.players.where('teamId').equals(match.homeTeamId).toArray() : [],
          match.awayTeamId ? db.players.where('teamId').equals(match.awayTeamId).toArray() : []
        ])

        if (homePlayers.length) {
          setHomeRoster(homePlayers.map(p => ({
            number: p.number,
            lastName: p.lastName || (p.name ? p.name.split(' ')[0] : ''),
            firstName: p.firstName || (p.name ? p.name.split(' ').slice(1).join(' ') : ''),
            dob: normalizeDob(p.dob) || '',
            libero: p.libero || '',
            isCaptain: p.isCaptain || false,
            isLfp: p.isLfp || false
          })).sort((a, b) => (a.number || 999) - (b.number || 999)))
        }

        if (awayPlayers.length) {
          setAwayRoster(awayPlayers.map(p => ({
            number: p.number,
            lastName: p.lastName || (p.name ? p.name.split(' ')[0] : ''),
            firstName: p.firstName || (p.name ? p.name.split(' ').slice(1).join(' ') : ''),
            dob: normalizeDob(p.dob) || '',
            libero: p.libero || '',
            isCaptain: p.isCaptain || false,
            isLfp: p.isLfp || false
          })).sort((a, b) => (a.number || 999) - (b.number || 999)))
        }

        // Load bench officials - check match object first, then team
        const homeBenchData = match.bench_home?.length ? match.bench_home : homeTeam?.benchOfficials
        const awayBenchData = match.bench_away?.length ? match.bench_away : awayTeam?.benchOfficials

        if (homeBenchData?.length) {
          setBenchHome(homeBenchData.map(b => ({
            ...b,
            dob: normalizeDob(b.dob) || ''
          })))
        }
        if (awayBenchData?.length) {
          setBenchAway(awayBenchData.map(b => ({
            ...b,
            dob: normalizeDob(b.dob) || ''
          })))
        }

        // The toss as left (its draft, after Back) or as confirmed
        // (domain/coinTossDraft)
        const choice = coinTossChoiceOf(match)
        setTeamA(choice.teamA)
        setTeamB(choice.teamB)
        setServeA(choice.serveA)
        setServeB(choice.serveB)

        // Load signatures
        if (match.homeCoachSignature) {
          setHomeCoachSignature(match.homeCoachSignature)
          setSavedSignatures(prev => ({ ...prev, homeCoach: match.homeCoachSignature }))
        }
        if (match.homeCaptainSignature) {
          setHomeCaptainSignature(match.homeCaptainSignature)
          setSavedSignatures(prev => ({ ...prev, homeCaptain: match.homeCaptainSignature }))
        }
        if (match.awayCoachSignature) {
          setAwayCoachSignature(match.awayCoachSignature)
          setSavedSignatures(prev => ({ ...prev, awayCoach: match.awayCoachSignature }))
        }
        if (match.awayCaptainSignature) {
          setAwayCaptainSignature(match.awayCaptainSignature)
          setSavedSignatures(prev => ({ ...prev, awayCaptain: match.awayCaptainSignature }))
        }

        // For test matches, pre-fill placeholder signatures so buttons show ✓;
        // not on the walkthrough's own test match, whose step "Captain and
        // coach sign here" shows the buttons unsigned (a test match still
        // gets the placeholders when its toss is confirmed, see below)
        if (match.test && !match.homeCoachSignature && !isWalkthroughMatch(match.id)) {
          const placeholder = generatePlaceholderSignature()
          setHomeCoachSignature(placeholder)
          setHomeCaptainSignature(placeholder)
          setAwayCoachSignature(placeholder)
          setAwayCaptainSignature(placeholder)
        }
      } catch (error) {
        console.error('Error loading coin toss data:', error)
      }
    }

    loadData()
  }, [matchId, match?.id])

  // A confirmed toss changes only through Corrections (planCoinToss updates
  // the row, the coin_toss event and the cloud together): changed here it
  // stayed on this device, and a restored match served the other way round
  // A choice not yet confirmed is kept on the match at once, as a draft: Back
  // to Match setup and returning shows it again (domain/coinTossDraft)
  function saveCoinTossDraft(nextTeamA, nextServeA) {
    if (!matchId) return
    db.matches.update(matchId, { coinTossDraft: coinTossDraftOf(nextTeamA, nextServeA) })
      .catch(err => console.warn('[CoinToss] Saving the coin toss draft failed:', err?.message))
  }

  function switchTeams() {
    if (isCoinTossConfirmed) return
    const temp = teamA
    setTeamA(teamB)
    setTeamB(temp)
    saveCoinTossDraft(teamB, serveA)
  }

  function switchServe() {
    if (isCoinTossConfirmed) return
    setServeA(!serveA)
    setServeB(!serveB)
    saveCoinTossDraft(teamA, !serveA)
  }

  // Sign on phone for a pre-match signature (SignaturePad `phone`)
  function phoneSigning(role) {
    if (!role || !match) return null
    const slot = SLOT_OF_ROLE[role]
    const coachOf = (bench) => (bench || []).find(b => /coach/i.test(b?.role || '') && !/assistant/i.test(b?.role || '')) || null
    return {
      slot,
      matchKey: match.seed_key || match.seedKey || null,
      gamePin: match.gamePin || null,
      context: phoneSignContext({
        // The letters as chosen on this screen, before the toss is confirmed
        match: { ...match, coinTossTeamA: teamA },
        slot,
        homeTeam: home,
        awayTeam: away,
        homeCaptain: homeRoster.find(p => p.isCaptain || p.captain) || null,
        awayCaptain: awayRoster.find(p => p.isCaptain || p.captain) || null,
        homeCoach: coachOf(benchHome),
        awayCoach: coachOf(benchAway),
        lang: i18n.language,
        fallbackHome: t('common.homeTeam'),
        fallbackAway: t('common.awayTeam')
      })
    }
  }

  // Saved to the match at once, not on "Confirm coin toss result" (owner
  // 2026-10-07), with its phone-signing record in the same update. A Re-sign
  // of a collected signature (SignaturePad allowResign) is written to the remarks.
  function saveSignatureNow(role, image, meta) {
    const field = SIGNATURE_FIELD_OF_ROLE[role]
    if (!field) return
    const [side, who] = role.split('-')
    const remark = meta?.resigned ? signatureReplacedRemark({ team: side === 'home' ? home : away, role: who }) : ''
    saveMatchSignature(db, matchId, field, image, signatureUpdate(field, image, meta), { remark })
  }

  // Modify in the roster dialog changed a team's players or bench: a coach /
  // captain signature that no longer fits the roster goes, with a remark, so
  // the Start set gate asks for it again (domain/rosterSignatures)
  async function clearStaleRosterSignatures(teamType, roster, bench, original) {
    if (!matchId) return
    const fields = ['coach', 'captain'].map(r => SIGNATURE_FIELD_OF_ROLE[`${teamType}-${r}`])
    const stored = await db.matches.get(matchId)
    if (!stored || stored.test) return
    const stale = staleSignatureFields(stored, fields, rosterSignedForRef.current,
      rosterSignatureKey(original?.roster, original?.bench), rosterSignatureKey(roster, bench))
    if (!stale.length) return
    const roles = ['captain', 'coach'].filter(r => stale.includes(SIGNATURE_FIELD_OF_ROLE[`${teamType}-${r}`]))
    await clearMatchSignatures(db, matchId, stale, signaturesClearedRemark({ team: teamType === 'home' ? home : away, roles }))
    const setters = {
      'home-coach': setHomeCoachSignature, 'home-captain': setHomeCaptainSignature,
      'away-coach': setAwayCoachSignature, 'away-captain': setAwayCaptainSignature
    }
    for (const r of roles) setters[`${teamType}-${r}`](null)
    setSignatureSources(prev => {
      const next = { ...prev }
      for (const f of stale) delete next[f]
      return next
    })
    showAlert(t('roster.signaturesCleared'), 'info')
  }

  function handleSignatureSave(signatureImage, meta) {
    noteSignatureSource(openSignature, signatureImage, meta)
    saveSignatureNow(openSignature, signatureImage, meta)
    if (openSignature === 'home-coach') {
      setHomeCoachSignature(signatureImage)
    } else if (openSignature === 'home-captain') {
      setHomeCaptainSignature(signatureImage)
    } else if (openSignature === 'away-coach') {
      setAwayCoachSignature(signatureImage)
    } else if (openSignature === 'away-captain') {
      setAwayCaptainSignature(signatureImage)
    }
    setOpenSignature(null)
  }

  // Execute coin toss after all validations pass
  async function proceedWithCoinToss() {
    console.log('[CoinToss] proceedWithCoinToss called')

    if (!matchId) {
      console.error('[CoinToss] No match ID available')
      setNoticeModal({ message: t('validation.noMatchId') })
      return
    }

    const matchData = await db.matches.get(matchId)
    if (!matchData) return

    const firstServeTeam = serveA ? teamA : teamB

    await db.transaction('rw', db.matches, db.players, db.sync_queue, db.events, db.teams, async () => {
      // Build update object
      const updateData = {
        firstServe: firstServeTeam,
        coinTossTeamA: teamA,
        coinTossTeamB: teamB,
        coinTossServeA: serveA,
        coinTossServeB: serveB,
        coinTossConfirmed: true,  // Mark coin toss as confirmed
        coinTossDraft: null, // confirmed: the draft has served (domain/coinTossDraft)
        // The scorer's LFP setting now, kept with the match: every device draws
        // its sheet (and tracks LFP) by it (domain/sheetInputs, owner 2026-11-16).
        // Never in a Global match (a Swiss league rule).
        lfpTracking: lfpTrackingEnabled === true && getToolMode() !== 'global' && matchData.global !== true
      }

      // Save signatures - use actual signatures for official matches, placeholder for test
      if (!match?.test) {
        updateData.homeCoachSignature = homeCoachSignature
        updateData.homeCaptainSignature = homeCaptainSignature
        updateData.awayCoachSignature = awayCoachSignature
        updateData.awayCaptainSignature = awayCaptainSignature
      } else {
        // Use placeholder signatures for test matches
        updateData.homeCoachSignature = homeCoachSignature || generatePlaceholderSignature()
        updateData.homeCaptainSignature = homeCaptainSignature || generatePlaceholderSignature()
        updateData.awayCoachSignature = awayCoachSignature || generatePlaceholderSignature()
        updateData.awayCaptainSignature = awayCaptainSignature || generatePlaceholderSignature()
      }
      // Where the images given on this screen were made, beside them
      for (const [field, source] of Object.entries(signatureSources)) {
        updateData[`signatureSources.${field}`] = updateData[field] ? source : null
      }

      await db.matches.update(matchId, updateData)

      // Check if coin toss event already exists
      const existingCoinTossEvent = await db.events
        .where('matchId').equals(matchId)
        .and(e => e.type === 'coin_toss')
        .first()

      // Create coin_toss event if it doesn't exist. Its local id names the
      // cloud row (`${seed}:e:${id}`, like every other event).
      let coinTossEventId = existingCoinTossEvent?.id ?? null
      if (!existingCoinTossEvent) {
        coinTossEventId = await db.events.add({
          matchId: matchId,
          setIndex: 1,
          type: 'coin_toss',
          payload: {
            teamA: teamA,
            teamB: teamB,
            serveA: serveA,
            serveB: serveB,
            firstServe: firstServeTeam
          },
          ts: new Date().toISOString(),
          seq: 1
        })
      }

      // Add coin_toss event to sync queue (only if match has seed_key)
      if (match?.seed_key) {
        // We need to re-fetch the event to get the exact TS and payload if needed, 
        // but since we just constructed it or verified it exists, we can reconstruct the payload for sync.
        // Sync payload structure must match what Scoreboard.jsx uses (snake_case generally for properties if needed, 
        // essentially satisfying the 'events' table schema).
        // The events table takes a JSONB payload.

        await db.sync_queue.add({
          resource: 'event',
          action: 'insert',
          payload: {
            // Scoped to the match: the backend refuses ids that do not start
            // with the match key (a 'coin_toss_<seed>' id failed forever)
            external_id: eventExtId(match.seed_key, coinTossEventId),
            match_id: match.seed_key,
            set_index: 1,
            type: 'coin_toss',
            payload: {
              teamA: teamA,
              teamB: teamB,
              serveA: serveA,
              serveB: serveB,
              firstServe: firstServeTeam
            },
            seq: 1,
            test: isLocalOnly(match),
            created_at: new Date().toISOString()
          },
          ts: Date.now(),
          status: 'queued'
        })
      }

      // Add match update to sync queue (only if match has seed_key)
      const updatedMatch = await db.matches.get(matchId)
      if (updatedMatch?.seed_key) {
        await db.sync_queue.add({
          resource: 'match',
          action: 'update',
          payload: {
            id: updatedMatch.seed_key, // Use seed_key (external_id) for Supabase lookup
            status: 'live', // Set status to live after coin toss is confirmed
            current_set: 1, // Match starts at set 1
            // JSONB columns only
            // every match_info key (the server replaces it whole), with the LFP
            // tracking just kept (domain/sheetInputs)
            match_info: matchInfoFromLocal(updatedMatch),
            coin_toss: {
              team_a: teamA,
              team_b: teamB,
              serve_a: serveA,
              confirmed: true,
              first_serve: firstServeTeam
            },
            home_team: { name: home, color: homeColor },
            away_team: { name: away, color: awayColor },
            players_home: homeRoster.map(p => ({
              number: p.number,
              first_name: p.firstName,
              last_name: p.lastName,
              dob: p.dob || null,
              libero: p.libero || '',
              is_captain: !!p.isCaptain,
              is_lfp: !!p.isLfp
            })),
            players_away: awayRoster.map(p => ({
              number: p.number,
              first_name: p.firstName,
              last_name: p.lastName,
              dob: p.dob || null,
              libero: p.libero || '',
              is_captain: !!p.isCaptain,
              is_lfp: !!p.isLfp
            })),
            bench_home: benchHome.map(b => ({
              role: b.role,
              first_name: b.firstName || '',
              last_name: b.lastName || '',
              dob: b.dob || null,
              ...benchPlays(b)
            })),
            bench_away: benchAway.map(b => ({
              role: b.role,
              first_name: b.firstName || '',
              last_name: b.lastName || '',
              dob: b.dob || null,
              ...benchPlays(b)
            })),
            officials: updatedMatch.officials || []
          },
          ts: new Date().toISOString(),
          status: 'queued'
        })
      }

      // Update players for home team
      if (matchData.homeTeamId && homeRoster.length) {
        const existingPlayers = await db.players.where('teamId').equals(matchData.homeTeamId).toArray()

        for (const p of homeRoster) {
          const existingPlayer = existingPlayers.find(ep => ep.number === p.number)
          if (existingPlayer) {
            await db.players.update(existingPlayer.id, {
              name: `${p.lastName} ${p.firstName}`,
              lastName: p.lastName,
              firstName: p.firstName,
              dob: p.dob || null,
              libero: p.libero || '',
              isCaptain: !!p.isCaptain,
              isLfp: !!p.isLfp
            })
          } else {
            await db.players.add({
              teamId: matchData.homeTeamId,
              number: p.number,
              name: `${p.lastName} ${p.firstName}`,
              lastName: p.lastName,
              firstName: p.firstName,
              dob: p.dob || null,
              libero: p.libero || '',
              isCaptain: !!p.isCaptain,
              isLfp: !!p.isLfp,
              role: null,
              createdAt: new Date().toISOString()
            })
          }
        }

        // Delete removed players
        const rosterNumbers = new Set(homeRoster.map(p => p.number))
        for (const ep of existingPlayers) {
          if (!rosterNumbers.has(ep.number)) {
            await db.players.delete(ep.id)
          }
        }

        // Save bench officials
        await db.teams.update(matchData.homeTeamId, { benchOfficials: benchHome })
      }

      // Update players for away team
      if (matchData.awayTeamId && awayRoster.length) {
        const existingPlayers = await db.players.where('teamId').equals(matchData.awayTeamId).toArray()

        for (const p of awayRoster) {
          const existingPlayer = existingPlayers.find(ep => ep.number === p.number)
          if (existingPlayer) {
            await db.players.update(existingPlayer.id, {
              name: `${p.lastName} ${p.firstName}`,
              lastName: p.lastName,
              firstName: p.firstName,
              dob: p.dob || null,
              libero: p.libero || '',
              isCaptain: !!p.isCaptain,
              isLfp: !!p.isLfp
            })
          } else {
            await db.players.add({
              teamId: matchData.awayTeamId,
              number: p.number,
              name: `${p.lastName} ${p.firstName}`,
              lastName: p.lastName,
              firstName: p.firstName,
              dob: p.dob || null,
              libero: p.libero || '',
              isCaptain: !!p.isCaptain,
              isLfp: !!p.isLfp,
              role: null,
              createdAt: new Date().toISOString()
            })
          }
        }

        // Delete removed players
        const rosterNumbers = new Set(awayRoster.map(p => p.number))
        for (const ep of existingPlayers) {
          if (!rosterNumbers.has(ep.number)) {
            await db.players.delete(ep.id)
          }
        }

        // Save bench officials
        await db.teams.update(matchData.awayTeamId, { benchOfficials: benchAway })
      }
    })

    // Create first set: once. The coin toss confirmed again (back from the
    // scoreboard, the guided tour's chapter jump) added a second set-1 row
    // (chaos monkey s102, 18.12.2026: "dup set rows 1,1")
    const existingFirstSet = await db.sets.where('matchId').equals(matchId).and(s => s.index === 1).first()
    const firstSetId = existingFirstSet ? existingFirstSet.id : await db.sets.add({ matchId, index: 1, homePoints: 0, awayPoints: 0, finished: false })

    const isTest = isLocalOnly(match)

    // Add first set to sync queue (only for official matches, only a new row)
    if (!existingFirstSet && !isTest && match?.seed_key) {
      await db.sync_queue.add({
        resource: 'set',
        action: 'insert',
        payload: {
          external_id: setExtId(match.seed_key, firstSetId),
          match_id: match.seed_key, // Use seed_key (external_id) for Supabase lookup
          index: 1,
          home_points: 0,
          away_points: 0,
          finished: false,
          test: isTest,
          start_time: new Date().toISOString()
        },
        ts: new Date().toISOString(),
        status: 'queued'
      })
    }

    // Update match status to 'live' and set current_set to 1
    await db.matches.update(matchId, { status: 'live', current_set: 1 })
    console.log('[CoinToss] Match status updated to live, current_set: 1')

    // Sync match status to Supabase (including officials, signatures, and referee connection info)
    // Only sync if match has seed_key (for Supabase lookup)
    if (match?.seed_key) {
      await db.sync_queue.add({
        resource: 'match',
        action: 'update',
        payload: {
          id: match.seed_key, // Use seed_key (external_id) for Supabase lookup
          status: 'live',
          current_set: 1, // Match starts at set 1
          // Officials as JSONB
          officials: match?.officials || [],
          // Connections JSONB - include both referee and bench settings
          connections: {
            referee_enabled: match?.refereeConnectionEnabled === true,
            home_bench_enabled: match?.homeTeamConnectionEnabled === true,
            away_bench_enabled: match?.awayTeamConnectionEnabled === true
          },
          // Connection PINs JSONB - include both referee and bench PINs
          connection_pins: {
            referee: match?.refereePin || '',
            bench_home: match?.homeTeamPin || '',
            bench_away: match?.awayTeamPin || ''
          },
          // Signatures JSONB
          signatures: !isLocalOnly(match) ? {
            home_coach: homeCoachSignature || '',
            home_captain: homeCaptainSignature || '',
            away_coach: awayCoachSignature || '',
            away_captain: awayCaptainSignature || ''
          } : {}
        },
        ts: new Date().toISOString(),
        status: 'queued'
      })
    }

    // Create initial match_live_state entry for Referee app (only for official matches with Supabase)
    // A/B Model: Team A = coin toss winner (constant), side_a = which side they're on
    if (!isTest && match?.seed_key) {
      try {
        // First get the Supabase match UUID from external_id
        const { data: supabaseMatch, error: lookupError } = await apiFrom('matches')
          .select('id')
          .eq('external_id', match.seed_key)
          .maybeSingle()

        if (!lookupError && supabaseMatch?.id) {
          // Team A = coin toss winner, Team B = other team
          const teamAName = teamA === 'home' ? home : away
          const teamBName = teamA === 'home' ? away : home
          const teamAColor = teamA === 'home' ? homeColor : awayColor
          const teamBColor = teamA === 'home' ? awayColor : homeColor

          const { error: insertError } = await apiFrom('match_live_state')
            .upsert({
              match_id: supabaseMatch.id,
              current_set: 1,
              // Team info (constant throughout match)
              team_a_name: teamAName,
              team_a_short: deriveTeamShortLabel(teamAName),
              team_a_color: teamAColor || '#ef4444',
              team_b_name: teamBName,
              team_b_short: deriveTeamShortLabel(teamBName),
              team_b_color: teamBColor || '#3b82f6',
              // Scores
              sets_won_a: 0,
              sets_won_b: 0,
              points_a: 0,
              points_b: 0,
              // Side (Team A always on left in Set 1)
              side_a: 'left',
              // Stats
              timeouts_a: 0,
              timeouts_b: 0,
              subs_a: 0,
              subs_b: 0,
              // public: no substitution and no finished set yet (domain/livePublicFields)
              subs_count_a: 0,
              subs_count_b: 0,
              set_results: [],
              match_status: 'starting',
              // Match metadata
              game_n: cloudGameN(match),
              league: match.league || null,
              gender: match.match_type_2 || null,
              updated_at: new Date().toISOString()
            }, { onConflict: 'match_id' })

          if (insertError) {
            console.warn('[CoinToss] Failed to create initial match_live_state:', insertError)
          } else {
            console.log('[CoinToss] Created initial match_live_state for Referee app')
          }
        }
      } catch (err) {
        console.warn('[CoinToss] Error creating match_live_state:', err)
      }
    }

    // Cloud backup at coin toss (non-blocking)
    if (sendsCloudBackup(match)) {
      const gameNum = match?.gameN || match?.game_n || null
      exportMatchData(matchId).then(backupData => {
        uploadBackupToCloud(matchId, backupData)
        uploadLogsToCloud(matchId, gameNum)
      }).catch(err => console.warn('[CoinToss] Cloud backup failed:', err))
    }

    // Update saved signatures
    setSavedSignatures({
      homeCoach: homeCoachSignature,
      homeCaptain: homeCaptainSignature,
      awayCoach: awayCoachSignature,
      awayCaptain: awayCaptainSignature
    })

    // The app's offline mode (App: localStorage offlineMode): no cloud
    const offlineMode = readOfflineMode()

    // Show initialization modal and wait for sync (only if Supabase is configured)
    let syncComplete = false
    setInitModal({ status: 'syncing', message: t('coinToss.syncingMatch', 'Syncing match data...') })

    // Wait for sync queue to process (poll for completion)
    const maxAttempts = 30 // 15 seconds max
    let attempts = 0

    // Offline-first: the match is already live locally, so don't block the scorer
    // behind a cloud sync that can't happen. When offline (or in explicit offline
    // mode) skip the wait entirely — the sync queue flushes automatically when
    // connectivity returns. Otherwise this loop burns the full 15s on every
    // offline match start because the queue never drains.
    if (!navigator.onLine || offlineMode) {
      syncComplete = true
    }

    while (attempts < maxAttempts && !syncComplete) {
      await new Promise(resolve => setTimeout(resolve, 500))
      const queuedCount = await db.sync_queue.where('status').equals('queued').count()
      if (queuedCount === 0) {
        syncComplete = true
      }
      attempts++
    }

    if (!syncComplete) {
      console.warn('[CoinToss] Sync queue still has items after timeout, proceeding anyway')
    }

    // Verify status is 'live' in Supabase (only for official matches with Supabase configured)
    // This is non-blocking - if offline or error, we still proceed (local status is already 'live')
    let verificationSkipped = false

    if (!isLocalOnly(match) && !offlineMode) {
      setInitModal({ status: 'verifying', message: t('coinToss.verifyingStatus', 'Verifying match status...') })

      try {
        // Get the match's external_id (seed_key) to look up in Supabase
        const localMatch = await db.matches.get(matchId)
        const seedKey = localMatch?.seed_key

        if (seedKey) {
          const { data: supabaseMatch, error } = await apiFrom('matches')
            .select('status')
            .eq('external_id', seedKey)
            .single()

          if (error) {
            // Network error or match not found - proceed anyway (offline mode)
            console.warn('[CoinToss] Could not verify match status in Supabase (offline?):', error.message)
            verificationSkipped = true
          } else if (supabaseMatch?.status !== 'live') {
            // Match exists but status is not 'live' - this is a real problem
            console.error('[CoinToss] Match status not live in Supabase:', supabaseMatch?.status)
            setInitModal({
              status: 'error',
              message: t('coinToss.statusNotLive', 'Match status is not "live" in database. Current status: {{status}}', { status: supabaseMatch?.status || 'unknown' })
            })
            return
          } else {
            console.log('[CoinToss] Match status verified as live in Supabase')
          }
        } else {
          // No seed key - skip verification
          verificationSkipped = true
        }
      } catch (err) {
        // Network error - proceed anyway (offline mode)
        console.warn('[CoinToss] Error verifying match status (offline?):', err.message)
        verificationSkipped = true
      }
    } else {
      verificationSkipped = true
    }

    if (verificationSkipped) {
      console.log('[CoinToss] Verification skipped (offline or no Supabase), proceeding with local status')
    }

    // --- Pre-game connection checks (non-blocking, informational only;
    // offline mode skips the cloud ones: utils/preMatchChecks) ---
    const localMatch = await db.matches.get(matchId)
    const checks = await runConnectionChecks({
      t,
      backendUrl: getBackendUrl(),
      offlineMode,
      isTest: isLocalOnly(match),
      seedKey: relayMatchKey(localMatch) ?? localMatch?.seed_key,
      localMatch,
      matchId,
      apiFrom,
      onUpdate: pendingChecks => setInitModal({ status: 'checking', message: t('coinToss.runningChecks', 'Running connection checks...'), checks: pendingChecks })
    })

    // Update UI with results
    const outcome = checksOutcome(checks)

    if (outcome === 'fail') {
      // Show results and wait for user to proceed
      setInitModal({
        status: 'check_results',
        message: t('coinToss.checksIssues', 'Some checks reported issues'),
        checks,
        canProceed: true
      })
      // Wait for user to click proceed (handled in modal rendering)
      await new Promise(resolve => {
        window.__coinTossCheckResolve = resolve
      })
      delete window.__coinTossCheckResolve
    } else if (outcome === 'warn') {
      // Warnings only - show briefly then auto-proceed
      setInitModal({ status: 'check_results', message: t('coinToss.checksWarnings', 'Checks completed with warnings'), checks })
      await new Promise(resolve => setTimeout(resolve, 2000))
    } else {
      // All passed (offline mode: those that ran) - show briefly
      const message = outcome === 'offline'
        ? t('coinToss.checksOffline', 'Offline mode: the cloud was not checked')
        : t('coinToss.checksOk', 'All checks passed')
      setInitModal({ status: 'check_results', message, checks })
      await new Promise(resolve => setTimeout(resolve, 1000))
    }

    // Upload scoresheet to cloud (async, non-blocking)
    const updatedMatchForScoresheet = await db.matches.get(matchId)
    const allSets = await db.sets.where('matchId').equals(matchId).sortBy('index')
    const allEvents = await db.events.where('matchId').equals(matchId).sortBy('seq')
    uploadScoresheetAsync({
      match: updatedMatchForScoresheet,
      homeTeam: { name: home },
      awayTeam: { name: away },
      homePlayers: homeRoster,
      awayPlayers: awayRoster,
      sets: allSets,
      events: allEvents
    })

    // Success!
    setInitModal({ status: 'success', message: t('coinToss.matchInitialized', 'Match initialized!') })

    // Short delay to show success message
    await new Promise(resolve => setTimeout(resolve, 1000))

    console.log('[CoinToss] Coin toss complete, navigating to scoreboard')
    // Navigate to scoreboard: the dialog closes with the page (App opens the
    // scoreboard once it has read the match), not before it
    await onConfirm(matchId)
    setInitModal(null)
    return true
  }

  // The reasons confirmCoinToss refuses, in the scorer's language (domain/coinTossChecks).
  // A team is named as on this screen now: "Team B (VC Beispielstadt)".
  const issueTeam = (side) => `${t(side === teamA ? 'coinToss.teamA' : 'coinToss.teamB')} (${side === 'home' ? home : away})`
  const issueText = ({ key, params }) => t(key, params?.team ? { ...params, team: issueTeam(params.team) } : params)
  // A test or easy match skips the checks but the shirt numbers: players are
  // saved without one, the line-up and the sheet go by numbers
  const coinTossIssues = () => match?.test
    ? rosterNumberIssues({ homeRoster, awayRoster })
    : coinTossConfirmIssues({ match, home, away, homeRoster, awayRoster, benchHome, benchAway })
  const openIssues = !match || isCoinTossConfirmed ? [] : coinTossIssues()
  const generalMissing = openIssues.filter(i => !i.params?.team).map(issueText)
  // a team's own, short, under its Roster button
  const teamMissing = (side) => openIssues.filter(i => i.params?.team === side).map(i => i.key === 'validation.playersWithoutNumbers'
    ? t('coinToss.playersWithoutNumber', { count: i.params.count })
    : issueText(i))
  const renderTeamMissing = (side) => {
    if (!teamMissing('home').length && !teamMissing('away').length) return null
    // drawn for both teams when one has something, so the two Sign buttons stay level
    const lines = teamMissing(side)
    return (
      <div className={lines.length ? 'coin-toss-team-missing' : undefined} data-testid={`coin-toss-missing-${side}`} role={lines.length ? 'status' : undefined} style={{ marginTop: 6, minHeight: '18px' }}>
        {lines.map(line => <div key={line}>{line}</div>)}
      </div>
    )
  }

  async function confirmCoinToss() {
    console.log('[CoinToss] confirmCoinToss called, match:', { id: matchId, test: match?.test })

    const errors = coinTossIssues().map(issueText)
    if (errors.length > 0) {
      setNoticeModal({ message: errors.join('\n') })
      return
    }


    // Dates of birth on 1 January (01.01.yyyy) no longer ask here: the
    // roster editor of Match setup notes them, where they are edited
    // (owner 2026-11-15: "in the roster only, not at coin toss";
    // domain/januaryFirstDob)

    // The coach and captain signatures no longer hold the coin toss (owner
    // 2026-10-31): the teams may sign during the warm-up, on the scoring
    // screen, whose first serve waits for them (domain/preMatchSignatures)

    // Teams, sides and first serve spelled out before the toss is stored: a
    // scorer put the teams on the wrong sides and saw it only at the first
    // serve (owner 08.12.2026). Cancel leaves the page as it was.
    if (!(await askConfirm({ title: t('coinToss.check.title'), message: tossCheck() }))) return

    // All validations passed, proceed
    await proceedWithStartButton()
  }

  // The page keeps its 'Confirm coin toss result' button while the match
  // starts: the match row says confirmed long before the page goes, and the
  // button swapped to 'Return to match' (another width: the layout moved;
  // laptop run 2026-10-08, OB-3)
  async function proceedWithStartButton() {
    setStarting(true)
    let started = false
    try {
      started = (await proceedWithCoinToss()) === true
    } finally {
      if (!started) setStarting(false)
    }
  }

  async function handleReturnToMatch() {
    // The toss stays as confirmed (Team A and the first serve change through
    // Corrections only); the teams' data is sent again
    if (matchId) {
      const matchData = await db.matches.get(matchId)
      if (matchData?.seed_key) {
        await db.sync_queue.add({
          resource: 'match',
          action: 'update',
          payload: {
            id: matchData.seed_key, // Use seed_key (external_id) for Supabase lookup
            status: matchData.status || null,
            // JSONB columns only
            home_team: { name: home, color: homeColor },
            away_team: { name: away, color: awayColor },
            players_home: homeRoster.map(p => ({
              number: p.number,
              first_name: p.firstName,
              last_name: p.lastName,
              dob: p.dob || null,
              libero: p.libero || '',
              is_captain: !!p.isCaptain,
              is_lfp: !!p.isLfp
            })),
            players_away: awayRoster.map(p => ({
              number: p.number,
              first_name: p.firstName,
              last_name: p.lastName,
              dob: p.dob || null,
              libero: p.libero || '',
              is_captain: !!p.isCaptain,
              is_lfp: !!p.isLfp
            })),
            bench_home: benchHome.map(b => ({
              role: b.role,
              first_name: b.firstName || '',
              last_name: b.lastName || '',
              dob: b.dob || null,
              ...benchPlays(b)
            })),
            bench_away: benchAway.map(b => ({
              role: b.role,
              first_name: b.firstName || '',
              last_name: b.lastName || '',
              dob: b.dob || null,
              ...benchPlays(b)
            })),
            officials: matchData.officials || []
          },
          ts: new Date().toISOString(),
          status: 'queued'
        })
      }
    }
    onConfirm(matchId)
  }

  // Computed values
  const teamAInfo = teamA === 'home'
    ? { name: home, color: homeColor, roster: homeRoster, bench: benchHome }
    : { name: away, color: awayColor, roster: awayRoster, bench: benchAway }
  const teamBInfo = teamB === 'home'
    ? { name: home, color: homeColor, roster: homeRoster, bench: benchHome }
    : { name: away, color: awayColor, roster: awayRoster, bench: benchAway }

  const teamACoachSig = teamA === 'home' ? homeCoachSignature : awayCoachSignature
  const teamACaptainSig = teamA === 'home' ? homeCaptainSignature : awayCaptainSignature
  const teamBCoachSig = teamB === 'home' ? homeCoachSignature : awayCoachSignature
  const teamBCaptainSig = teamB === 'home' ? homeCaptainSignature : awayCaptainSignature

  // The coin toss check (confirmCoinToss): each team on its side as this page
  // shows it (Team A left), and who serves first
  const tossCheck = () => (
    <div data-testid="coin-toss-check" className="flex flex-col gap-3">
      <p className="m-0">{t('coinToss.check.seenFrom')}</p>
      <div className="grid grid-cols-2 gap-2">
        {[['left', 'teamA', teamAInfo], ['right', 'teamB', teamBInfo]].map(([side, letter, info]) => (
          <div key={side} data-testid={`coin-toss-check-${side}`} className="min-w-0 rounded-xl border border-stone-200 p-2.5">
            <div className="text-xs text-stone-500">{t(`coinToss.check.${side}`)}</div>
            <div className="font-semibold text-stone-900">{t(`coinToss.${letter}`)}</div>
            <div className="mt-1.5 line-clamp-2 rounded-lg px-2 py-1.5 font-semibold break-words" title={info.name} style={teamBoxStyle(info.color)}>{info.name}</div>
          </div>
        ))}
      </div>
      <p data-testid="coin-toss-check-serve" className={`m-0 flex items-center gap-2 font-medium text-stone-900 ${serveA ? '' : 'justify-end text-right'}`}>
        {/* the arrow points to the serving team's side (owner 29.12.2026) */}
        {serveA && <ArrowLeft size={28} strokeWidth={2.5} className="shrink-0" role="img" aria-label={t('coinToss.check.left')} />}
        <img src={ballImage} alt="" className="h-5 w-5 shrink-0" />
        <span className="min-w-0">{t('coinToss.check.firstServe', { team: t(serveA ? 'coinToss.teamA' : 'coinToss.teamB'), name: (serveA ? teamAInfo : teamBInfo).name })}</span>
        {!serveA && <ArrowRight size={28} strokeWidth={2.5} className="shrink-0" role="img" aria-label={t('coinToss.check.right')} />}
      </p>
    </div>
  )

  // By number, in the order taken when focus entered the list while it is
  // in it (sorting on every digit moved the edited row away from the cursor)
  const sortRosterEntries = roster =>
    steadyOrder(roster, rosterEditOrder).map(index => ({ player: roster[index], index }))


  // Volleyball images - responsive size
  const volleyballImage = (
    <div style={{
      width: vmin(15), height: vmin(15), display: 'flex',
      alignItems: 'center', justifyContent: 'center', flexShrink: 0
    }}>
      <img
        src={ballImage} onError={(e) => e.target.src = ballFallback}
        alt="Volleyball"
        style={{ maxWidth: '100%', maxHeight: '100%' }}
      />
    </div>
  )
  const volleyballPlaceholder = (
    <div style={{
      width: vmin(15), height: vmin(15), display: 'flex',
      alignItems: 'center', justifyContent: 'center', background: 'transparent', flexShrink: 0
    }} />
  )

  if (!match) {
    return <div className="setup"><p>{t('common.loading')}</p></div>
  }

  // Top right in landscape, so the confirm button stands in the middle (owner
  // 29.12.2026); on a phone above that button
  const scoresheetMenu = (
    <MenuList
      buttonLabel={<span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}><FileTextIcon size={14} />{!isCompact && t('header.scoresheet')}</span>}
      buttonTitle={isCompact ? t('header.scoresheet') : ''}
      buttonClassName={TOOLBAR_TRIGGER}
      showArrow={true}
      // phone: above "Confirm the coin toss", so it opens upward
      position={phone ? 'center' : 'right'}
      vertical={phone ? 'top' : 'bottom'}
      items={[
        {
          key: 'scoresheet-preview',
          icon: <SearchIcon />,
          label: t('header.preview'),
          onClick: async () => {
            try {
              if (!match) {
                showAlert(t('coinToss.noMatchData'), 'error')
                return
              }

              // the page reads the match from this device's database (?matchId=)
              const opened = openAppWindow(`/scoresheet/?matchId=${matchId}`, { features: 'width=1200,height=900', title: t('header.scoresheet') })

              if (!opened.ok) {
                showAlert(t(openFailedMessageKey(opened, 'coinToss.allowPopups')), 'warning')
              }
            } catch (error) {
              console.error('Error opening scoresheet:', error)
              showAlert(t('coinToss.failedToOpenScoresheet', { error: error.message || 'Unknown error' }), 'error')
            }
          }
        }
      ]}
    />
  )

  return (
    <div className="setup" style={{
      // 95vw, but never past the padding of the panel and its container
      // (2 x 10px + 2 x 5px): on a phone 95vw was wider than the screen and
      // the page scrolled sideways (2026-10-13). No percentage: the container
      // takes its width from this screen, so `100%` fell back to the content's
      // width and a laptop got a 570 px column in the middle (2026-10-20).
      width: 'min(95vw, calc(100vw - 30px))',
      maxWidth: '100vw',
      // a phone: as tall as its content, which the page scrolls when a large
      // font makes it taller than the screen (the panel centres it otherwise)
      height: phone ? 'auto' : '100%',
      maxHeight: phone ? 'none' : '100%',
      padding: phone ? '12px' : (isCompact ? '0 12px' : '5px 24px'),
      boxSizing: 'border-box',
      display: 'flex',
      flexDirection: 'column',
      gap: phone ? 16 : undefined,
      // landscape: the screen's height; anything taller than a short screen
      // scrolls, rather than being cut off under the card's edge
      overflowX: phone ? 'visible' : 'hidden',
      overflowY: phone ? 'visible' : 'auto'
    }}>
      {/* Back, title. On a phone the title follows Back: centred, it ran
          under the button. */}
      <div className="ov-kit" style={phone
        ? { display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0 }
        : { display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center', gap: 12, marginBottom: Math.round(8 * vhScale), flexShrink: 0 }}>
        <Button variant="toolbar" size="xl" icon={ArrowLeft} className="shrink-0 justify-self-start font-medium" onClick={onBack}>{t('common.back')}</Button>
        <h1 className="min-w-0 text-2xl sm:text-3xl font-bold tracking-tight text-stone-900" style={{ margin: 0, textAlign: phone ? 'left' : 'center' }}>{t('coinToss.title')}</h1>
        {!phone && <div className="justify-self-end">{scoresheetMenu}</div>}
      </div>

      {/* Switch buttons row */}
      {/* The two coin-toss decisions: the kit's dark neutral key action
          (white on slate-900; was green on black), courtside-sized. */}
      {/* On a phone each button keeps its label on one line and takes half
          the row, or the whole row when two do not fit (a large font) */}
      <div className="ov-kit" style={{ display: 'flex', flexWrap: phone ? 'wrap' : undefined, justifyContent: 'center', gap: '12px', marginBottom: phone ? 0 : Math.round(12 * vhScale), flexShrink: 0 }}>
        <Button
          variant="dark"
          size="xl"
          data-help-id="cointoss-team-selector"
          onClick={switchTeams}
          disabled={isCoinTossConfirmed}
          icon={<ArrowLeftRight size={20} aria-hidden="true" />}
          style={{ minHeight: sizes.actionButtonMinHeight, padding: phone ? '0 10px' : '0 20px', fontSize: sizes.actionButtonFont, ...(phone ? { flex: '1 1 auto', whiteSpace: 'nowrap' } : null) }}
        >
          {t('coinToss.switchTeams')}
        </Button>
        <Button
          variant="dark"
          size="xl"
          data-help-id="cointoss-serve-selector"
          onClick={switchServe}
          disabled={isCoinTossConfirmed}
          style={{ minHeight: sizes.actionButtonMinHeight, padding: phone ? '0 10px' : '0 20px 0 12px', fontSize: sizes.actionButtonFont, ...(phone ? { flex: '1 1 auto', whiteSpace: 'nowrap' } : null) }}
        >
          <img src={ballImage} onError={(e) => { e.target.src = ballFallback }} alt="" style={{ width: phone ? '1.5em' : '1.75em', height: phone ? '1.5em' : '1.75em' }} /> {t('coinToss.switchServe')}
        </Button>
      </div>
      {isCoinTossConfirmed && (
        <p className="ov-kit text-center text-sm text-stone-600" data-testid="coin-toss-locked" style={{ margin: 0, marginBottom: Math.round(8 * vhScale), flexShrink: 0 }}>
          {t('coinToss.lockedAfterConfirm')}
        </p>
      )}

      <div data-help-id="cointoss-side-selector" style={{ display: 'grid', gridTemplateColumns: phone ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr) 16px minmax(0, 1fr)', gap: sizes.gap, flex: phone ? 'none' : 1, alignItems: 'stretch' }}>
        {/* Team A */}
        <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', justifyContent: phone ? 'flex-start' : 'space-evenly' }}>
          {/* Row 1: Team label + Team name bar */}
          <div style={{ width: '100%' }}>
            <h1 className="text-stone-900 tracking-tight" style={{ margin: 0, marginBottom: Math.round(6 * vhScale), fontSize: sizes.headerFont, fontWeight: 700, textAlign: 'center' }}>{t('coinToss.teamA')}</h1>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, width: '100%' }}>
              <div
                style={{
                  ...teamBoxStyle(teamAInfo.color),
                  flex: 1, padding: sizes.teamButtonPadding, fontSize: sizes.teamButtonFont, width: '100%',
                  fontWeight: 600, border: 'none', borderRadius: '8px',
                  // Upright (phone, tablet) the whole name, on as many lines as
                  // it needs: there is room above the ball. Landscape: two lines
                  // before the ellipsis (one showed "VBC Z…"), the clamp on an
                  // inner box without padding: on this padded box the third
                  // line peeked out below the second (an 820 px tablet).
                  ...(formStack ? { overflowWrap: 'break-word', hyphens: 'auto', lineHeight: 1.25 } : { overflow: 'hidden' }),
                  cursor: 'default'
                }}
                title={teamAInfo.name}
              >
                {formStack
                  ? teamAInfo.name
                  : <span style={TEAM_NAME_CLAMP}>{teamAInfo.name}</span>}
              </div>
            </div>
          </div>
          {/* Row 2: Volleyball (vertically centered between team label and roster button) */}
          {/* on a phone it takes up what a two-line name adds in the other
              column, so both roster and sign buttons stay level */}
          <div style={{ display: 'flex', flex: 1, alignItems: 'center', justifyContent: 'center', padding: phone ? '16px 0' : undefined }}>
            {serveA ? volleyballImage : volleyballPlaceholder}
          </div>
          {/* Row 3: Roster Button (an easy match has no roster) */}
          <div className="ov-kit" style={{ display: isEasyMatch ? 'none' : 'flex', justifyContent: 'center', width: '100%' }}>
            <Button
              variant="secondary"
              size="xl"
              // h-auto: a long label (a narrow tablet, a large font) takes two
              // lines, which ran out of the fixed h-11 box
              className="h-auto"
              onClick={() => setRosterModal('teamA')}
              data-testid="cointoss-roster-a"
              style={{ padding: sizes.actionButtonPadding, fontSize: sizes.actionButtonFont, minWidth: sizes.actionButtonMinWidth, minHeight: sizes.actionButtonMinHeight, whiteSpace: phone ? 'nowrap' : undefined }}
            >
              {phone ? t('roster.title', 'Roster') : t('coinToss.showRoster')} ({teamAInfo.roster.length})
            </Button>
          </div>
          {!isEasyMatch && renderTeamMissing(teamA)}
          {/* Row 4: Signatures */}
          <div className="ov-kit" style={{ display: isEasyMatch ? 'none' : 'flex', justifyContent: 'center', width: '100%', position: 'relative', marginTop: phone ? 8 : 12 }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '100%' }}>
              <Button
                variant="secondary"
                size="xl"
                ref={signAButtonRef}
                data-testid="cointoss-sign-a"
                onClick={() => { setSignatureMenuA(!signatureMenuA); setSignatureMenuB(false) }}
                aria-expanded={signatureMenuA}
                // h-auto on a phone: a long label (Signature équipe A) takes two lines
                className={[phone && 'h-auto', teamACoachSig && teamACaptainSig && SIGNED_CLASS].filter(Boolean).join(' ') || undefined}
                style={{ fontSize: sizes.actionButtonFont, padding: sizes.actionButtonPadding, minWidth: sizes.actionButtonMinWidth, minHeight: sizes.actionButtonMinHeight }}
              >
                {t('coinToss.signA')} {teamACoachSig && teamACaptainSig ? '✓' : `(${(teamACoachSig ? 1 : 0) + (teamACaptainSig ? 1 : 0)}/2)`}
              </Button>
              {signatureMenuA && (
                // The coach / captain menu: under (or, low on the screen, over)
                // the button, never off the screen; a centred modal on a phone
                // or a small tablet, where it ran off the bottom (17.11.2026)
                <MenuPopover
                  open
                  onClose={() => setSignatureMenuA(false)}
                  anchorRef={signAButtonRef}
                  label={t('coinToss.signA')}
                  role="group"
                  align="center"
                  closeLabel={t('common.close', 'Close')}
                  className={isCompact ? 'gap-1.5 p-1.5' : 'gap-2 p-2'}
                  bodyClassName="flex flex-col gap-2"
                >
                  <Button
                    variant="secondary"
                    size="xl"
                    onClick={() => { setOpenSignature(teamA === 'home' ? 'home-captain' : 'away-captain'); setSignatureMenuA(false) }}
                    className={teamACaptainSig ? SIGNED_CLASS : undefined}
                    style={{ fontSize: sizes.actionButtonFont, padding: sizes.actionButtonPadding, minWidth: sizes.actionButtonMinWidth, minHeight: sizes.actionButtonMinHeight }}
                  >
                    {t('coinToss.captain')} {teamACaptainSig ? '✓' : ''}
                  </Button>
                  <Button
                    variant="secondary"
                    size="xl"
                    onClick={() => { setOpenSignature(teamA === 'home' ? 'home-coach' : 'away-coach'); setSignatureMenuA(false) }}
                    className={teamACoachSig ? SIGNED_CLASS : undefined}
                    style={{ fontSize: sizes.actionButtonFont, padding: sizes.actionButtonPadding, minWidth: sizes.actionButtonMinWidth, minHeight: sizes.actionButtonMinHeight }}
                  >
                    {t('coinToss.coach')} {teamACoachSig ? '✓' : ''}
                  </Button>
                </MenuPopover>
              )}
            </div>
          </div>
        </div>

        {/* Middle spacer */}
        {!phone && <div style={{ width: '16px' }} />}

        {/* Team B */}
        <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', justifyContent: phone ? 'flex-start' : 'space-evenly' }}>
          {/* Row 1: Team label + Team name bar */}
          <div style={{ width: '100%' }}>
            <h1 className="text-stone-900 tracking-tight" style={{ margin: 0, marginBottom: Math.round(6 * vhScale), fontSize: sizes.headerFont, fontWeight: 700, textAlign: 'center' }}>{t('coinToss.teamB')}</h1>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, width: '100%' }}>
              <div
                style={{
                  ...teamBoxStyle(teamBInfo.color),
                  flex: 1, padding: sizes.teamButtonPadding, fontSize: sizes.teamButtonFont, width: '100%',
                  fontWeight: 600, border: 'none', borderRadius: '8px',
                  // Upright (phone, tablet) the whole name, on as many lines as
                  // it needs: there is room above the ball. Landscape: two lines
                  // before the ellipsis (one showed "VBC Z…"), the clamp on an
                  // inner box without padding: on this padded box the third
                  // line peeked out below the second (an 820 px tablet).
                  ...(formStack ? { overflowWrap: 'break-word', hyphens: 'auto', lineHeight: 1.25 } : { overflow: 'hidden' }),
                  cursor: 'default'
                }}
                title={teamBInfo.name}
              >
                {formStack
                  ? teamBInfo.name
                  : <span style={TEAM_NAME_CLAMP}>{teamBInfo.name}</span>}
              </div>
            </div>
          </div>
          {/* Row 2: Volleyball (vertically centered between team label and roster button) */}
          {/* on a phone it takes up what a two-line name adds in the other
              column, so both roster and sign buttons stay level */}
          <div style={{ display: 'flex', flex: 1, alignItems: 'center', justifyContent: 'center', padding: phone ? '16px 0' : undefined }}>
            {serveB ? volleyballImage : volleyballPlaceholder}
          </div>
          {/* Row 3: Roster Button (an easy match has no roster) */}
          <div className="ov-kit" style={{ display: isEasyMatch ? 'none' : 'flex', justifyContent: 'center', width: '100%' }}>
            <Button
              variant="secondary"
              size="xl"
              // h-auto: a long label (a narrow tablet, a large font) takes two
              // lines, which ran out of the fixed h-11 box
              className="h-auto"
              onClick={() => setRosterModal('teamB')}
              data-testid="cointoss-roster-b"
              style={{ padding: sizes.actionButtonPadding, fontSize: sizes.actionButtonFont, minWidth: sizes.actionButtonMinWidth, minHeight: sizes.actionButtonMinHeight, whiteSpace: phone ? 'nowrap' : undefined }}
            >
              {phone ? t('roster.title', 'Roster') : t('coinToss.showRoster')} ({teamBInfo.roster.length})
            </Button>
          </div>
          {!isEasyMatch && renderTeamMissing(teamB)}
          {/* Row 3: Signatures */}
          <div className="ov-kit" style={{ display: isEasyMatch ? 'none' : 'flex', justifyContent: 'center', width: '100%', position: 'relative', marginTop: phone ? 8 : 12 }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '100%' }}>
              <Button
                variant="secondary"
                size="xl"
                ref={signBButtonRef}
                data-testid="cointoss-sign-b"
                onClick={() => { setSignatureMenuB(!signatureMenuB); setSignatureMenuA(false) }}
                aria-expanded={signatureMenuB}
                // h-auto on a phone: a long label (Signature équipe B) takes two lines
                className={[phone && 'h-auto', teamBCoachSig && teamBCaptainSig && SIGNED_CLASS].filter(Boolean).join(' ') || undefined}
                style={{ fontSize: sizes.actionButtonFont, padding: sizes.actionButtonPadding, minWidth: sizes.actionButtonMinWidth, minHeight: sizes.actionButtonMinHeight }}
              >
                {t('coinToss.signB')} {teamBCoachSig && teamBCaptainSig ? '✓' : `(${(teamBCoachSig ? 1 : 0) + (teamBCaptainSig ? 1 : 0)}/2)`}
              </Button>
              {signatureMenuB && (
                // The coach / captain menu: under (or, low on the screen, over)
                // the button, never off the screen; a centred modal on a phone
                // or a small tablet, where it ran off the bottom (17.11.2026)
                <MenuPopover
                  open
                  onClose={() => setSignatureMenuB(false)}
                  anchorRef={signBButtonRef}
                  label={t('coinToss.signB')}
                  role="group"
                  align="center"
                  closeLabel={t('common.close', 'Close')}
                  className={isCompact ? 'gap-1.5 p-1.5' : 'gap-2 p-2'}
                  bodyClassName="flex flex-col gap-2"
                >
                  <Button
                    variant="secondary"
                    size="xl"
                    onClick={() => { setOpenSignature(teamB === 'home' ? 'home-captain' : 'away-captain'); setSignatureMenuB(false) }}
                    className={teamBCaptainSig ? SIGNED_CLASS : undefined}
                    style={{ fontSize: sizes.actionButtonFont, padding: sizes.actionButtonPadding, minWidth: sizes.actionButtonMinWidth, minHeight: sizes.actionButtonMinHeight }}
                  >
                    {t('coinToss.captain')} {teamBCaptainSig ? '✓' : ''}
                  </Button>
                  <Button
                    variant="secondary"
                    size="xl"
                    onClick={() => { setOpenSignature(teamB === 'home' ? 'home-coach' : 'away-coach'); setSignatureMenuB(false) }}
                    className={teamBCoachSig ? SIGNED_CLASS : undefined}
                    style={{ fontSize: sizes.actionButtonFont, padding: sizes.actionButtonPadding, minWidth: sizes.actionButtonMinWidth, minHeight: sizes.actionButtonMinHeight }}
                  >
                    {t('coinToss.coach')} {teamBCoachSig ? '✓' : ''}
                  </Button>
                </MenuPopover>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Bottom buttons */}

      <div style={phone
        ? { display: 'contents' }
        : { display: 'flex', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: '4px 12px', marginTop: isCompact ? 8 : Math.round(12 * vhScale), paddingBottom: isCompact ? 12 : Math.round(20 * vhScale), flexShrink: 0 }}>
      {phone && <div style={{ display: 'flex', justifyContent: 'center', flexShrink: 0 }}>{scoresheetMenu}</div>}
      {/* The page's commit: emerald confirm (saves the toss); once confirmed,
          going back to the match is the neutral dark action. */}
      <div className="ov-kit" data-help-id="cointoss-confirm-button" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, flexShrink: 0, position: 'relative' }}>
        {/* what the confirm still refuses, all at once, at its left */}
        <MissingInfo id="confirm-coin-toss-missing" floating={!phone} items={generalMissing} />
        {isCoinTossConfirmed && !starting ? (
          <Button variant="dark" size="xl" onClick={handleReturnToMatch} style={{ padding: sizes.confirmButtonPadding, fontSize: sizes.confirmButtonFont, height: 'auto', width: phone ? '100%' : undefined }}>
            {t('coinToss.returnToMatch')}
          </Button>
        ) : (
          <Button variant="positive" size="xl" onClick={confirmCoinToss} disabled={starting} style={{ padding: sizes.confirmButtonPadding, fontSize: sizes.confirmButtonFont, height: 'auto', width: phone ? '100%' : undefined }}>
            {t('coinToss.confirmResult')}
          </Button>
        )}
      </div>
      </div>

      {/* Roster Modal */}
      {rosterModal && (() => {
        const isTeamA = rosterModal === 'teamA'
        const currentTeam = isTeamA ? teamA : teamB
        const teamInfo = isTeamA ? teamAInfo : teamBInfo
        const roster = currentTeam === 'home' ? homeRoster : awayRoster
        const setRoster = currentTeam === 'home' ? setHomeRoster : setAwayRoster
        const bench = currentTeam === 'home' ? benchHome : benchAway
        const setBench = currentTeam === 'home' ? setBenchHome : setBenchAway
        const sortedBench = sortBenchByHierarchy(bench)
        const rosterEntries = sortRosterEntries(roster)

        // Store original data on first render of modal
        if (!originalRosterDataRef.current) {
          rosterSignedForRef.current = {}
          originalRosterDataRef.current = {
            roster: JSON.parse(JSON.stringify(roster)),
            bench: JSON.parse(JSON.stringify(bench))
          }
        }

        // Check if there are changes
        const hasChanges = hasRosterChanges(
          originalRosterDataRef.current?.roster,
          roster,
          originalRosterDataRef.current?.bench,
          bench
        )

        // Get signature state for this team
        const coachSig = currentTeam === 'home' ? homeCoachSignature : awayCoachSignature
        const captainSig = currentTeam === 'home' ? homeCaptainSignature : awayCaptainSignature
        const setCoachSig = currentTeam === 'home' ? setHomeCoachSignature : setAwayCoachSignature
        const setCaptainSig = currentTeam === 'home' ? setHomeCaptainSignature : setAwayCaptainSignature

        // Handle close/modify. A shirt number is a whole number 1-99, as the
        // match setup's roster Confirm checks (domain/roster isShirtNumber): a
        // decimal one reached the court and the sheet from here
        const handleCloseOrModify = async () => {
          if (hasChanges) {
            const invalid = roster.filter(p => p.number != null && p.number !== '' && !isShirtNumber(p.number))
            if (invalid.length > 0) {
              showAlert(t('matchSetup.validation.invalidNumbers', { numbers: invalid.map(p => p.number).join(', ') }), 'warning')
              return
            }
            await syncRosterToDatabase(currentTeam, roster, bench)
            await clearStaleRosterSignatures(currentTeam, roster, bench, originalRosterDataRef.current)
          } else if (originalRosterDataRef.current) {
            // edited back to the opening roster: a signature given in between
            // was for another roster
            const o = originalRosterDataRef.current
            await clearStaleRosterSignatures(currentTeam, o.roster, o.bench, o)
          }
          originalRosterDataRef.current = null
          rosterSignedForRef.current = {}
          setRosterModalSignature(null)
          setRosterModal(null)
        }

        return (
          <Modal
            title={t('roster.titleWithTeam', { team: teamInfo.name })}
            open={true}
            onClose={handleCloseOrModify}
            width={800}
            hideCloseButton={true}
            // a column: the lists scroll, Close / Modify stays in view (it
            // was under a 70vh body, below the dialog's edge on a phone)
            panelStyle={{ display: 'flex', flexDirection: 'column' }}
          >
            <div className="ct-roster-body" style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: '0 16px' }}>
              {/* Players Section */}
              <div style={{ marginBottom: 16 }}>
                <div className={`ov-kit ${SECTION_HEAD}`}>
                  <h4 className={SECTION_TITLE}>{t('roster.playersCount', { count: roster.length })}</h4>
                  <Button variant="ghost" size="sm" className="bg-white font-medium stack:h-11 stack:px-4" onClick={() => setAddPlayerModal(rosterModal)}>
                    {t('roster.addPlayer')}
                  </Button>
                </div>
                <table
                  className={`roster-table ct-cards${lfpTrackingEnabled ? ' has-lfp' : ''}`}
                  style={{ width: '100%' }}
                  onFocus={() => { if (!rosterEditOrder) setRosterEditOrder(steadyOrder(roster, null)) }}
                  onBlur={e => { if (focusLeaves(e)) setRosterEditOrder(null) }}
                >
                  <thead>
                    <tr>
                      <th>{t('roster.number')}</th>
                      <th>{t('roster.name')}</th>
                      <th className="ct-dob" style={{ width: '90px' }}>{idHeading}</th>
                      <th>{t('roster.role')}</th>
                      {lfpTrackingEnabled && <th style={{ textAlign: 'center' }}>LFP</th>}
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {rosterEntries.map(({ player: p, index: originalIdx }) => {
                      // Check for duplicate jersey number
                      const isDuplicate = p.number != null && p.number !== '' &&
                        roster.some((other, idx) => idx !== originalIdx && other.number === p.number)
                      const missingNumber = p.number == null || p.number === ''
                      const numberProblem = shirtNumberProblem(p.number)
                      const numberNote = numberProblem
                        ? t(numberProblem === 'notWhole' ? 'matchSetup.validation.numberNotWhole' : 'matchSetup.validation.numberRange', { value: String(p.number).trim() })
                        : isDuplicate ? t('matchSetup.validation.numberDuplicate') : null
                      const toggleCaptain = () => {
                        setRoster(roster.map((player, idx) => ({
                          ...player,
                          isCaptain: idx === originalIdx ? !player.isCaptain : false
                        })))
                      }
                      const toggleLfp = () => {
                        const updated = [...roster]
                        updated[originalIdx] = { ...updated[originalIdx], isLfp: !p.isLfp }
                        setRoster(updated)
                      }

                      return (
                        <tr key={`roster-${originalIdx}`}>
                          <td className="ct-head" style={{ verticalAlign: 'middle', padding: '6px' }}>
                            <StackLabel head>{t('roster.numberLabel')}</StackLabel>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                              <input
                                aria-label={t('roster.numberLabel')}
                                type="text"
                                inputMode="numeric"
                                value={p.number ?? ''}
                                onChange={e => {
                                  // kept as typed: a refused number is named under the field, never rewritten
                                  const val = typedShirtNumber(e.target.value)
                                  const updated = [...roster]
                                  updated[originalIdx] = { ...updated[originalIdx], number: val }
                                  setRoster(updated)
                                }}
                                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur() } }}
                                title={isDuplicate ? t('roster.duplicateNumber') : missingNumber ? t('matchSetup.numberNeeded') : ''}
                                aria-invalid={isDuplicate || !!numberProblem || undefined}
                                data-captain={p.isCaptain || undefined}
                                style={{
                                  width: p.isCaptain ? '28px' : '36px',
                                  height: '28px',
                                  padding: '0', margin: '0', flex: 'none',
                                  // no number yet: yellow, the coin toss waits for it
                                  background: isDuplicate ? 'rgba(239, 68, 68, 0.2)' : missingNumber ? '#fef3c7' : 'transparent',
                                  border: isDuplicate ? '2px solid #ef4444' : missingNumber ? '2px solid #f59e0b' : (p.isCaptain ? '2px solid var(--accent)' : 'none'),
                                  borderRadius: p.isCaptain ? '50%' : '6px',
                                  color: isDuplicate ? '#ef4444' : 'var(--text)',
                                  textAlign: 'center', fontSize: '12px'
                                }}
                              />
                              {p.libero && (
                                <span className="ct-libero" style={{ color: 'var(--accent)', fontSize: '10px', fontWeight: 700 }}>
                                  {p.libero === 'libero1' ? 'L1' : 'L2'}
                                </span>
                              )}
                              {numberNote && <div className="text-[11px] font-medium leading-tight text-red-700">{numberNote}</div>}
                            </div>
                          </td>
                          <td className="ct-name" style={{ verticalAlign: 'middle', padding: '6px' }}>
                            <StackLabel>{t('roster.name')}</StackLabel>
                            <input
                              aria-label={t('roster.name')}
                              type="text"
                              value={`${p.lastName || ''} ${p.firstName || ''}`.trim() || ''}
                              onChange={e => {
                                const parts = e.target.value.split(' ').filter(p => p)
                                const lastName = parts.length > 0 ? parts[0] : ''
                                const firstName = parts.length > 1 ? parts.slice(1).join(' ') : ''
                                const updated = [...roster]
                                updated[originalIdx] = { ...updated[originalIdx], lastName, firstName }
                                setRoster(updated)
                              }}
                              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur() } }}
                              style={ROSTER_CELL_FIELD}
                            />
                          </td>
                          <td className="ct-dob" style={{ verticalAlign: 'middle', padding: '6px', width: '90px' }}>
                            <StackLabel>{idLabel}</StackLabel>
                            <IdField
                              idMode={idMode}
                              rawValue={p.dob}
                              onRawChange={v => {
                                const updated = [...roster]
                                updated[originalIdx] = { ...updated[originalIdx], dob: v }
                                setRoster(updated)
                              }}
                              size="bare"
                              // 90px column: typed only (the native field's picker icon was hidden here too)
                              calendar={false}
                              aria-label={idLabel}
                              value={p.dob ? formatDateToISO(p.dob) : ''}
                              onChange={v => {
                                const value = v ? formatDateToDDMMYYYY(v) : ''
                                const updated = [...roster]
                                updated[originalIdx] = { ...updated[originalIdx], dob: value }
                                setRoster(updated)
                              }}
                              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur() } }}
                              style={ROSTER_CELL_FIELD}
                            />
                          </td>
                          <td className="ct-role" style={{ verticalAlign: 'middle', padding: '6px' }}>
                            <StackLabel>{t('roster.libero')} · {t('matchSetup.captain')}</StackLabel>
                            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flex: '1 1 0' }}>
                              <select
                                aria-label={t('roster.libero')}
                                value={liberoValueOf(p)}
                                onChange={e => {
                                  const updated = [...roster]
                                  updated[originalIdx] = { ...updated[originalIdx], libero: e.target.value }
                                  // the L1 set to none: the L2 left becomes L1
                                  // (a team's only libero is Libero 1)
                                  setRoster(withLoneLiberoAsL1(updated))
                                }}
                                style={{ ...ROSTER_CELL_FIELD, ...(p.libero ? null : { color: undefined, fontSize: undefined }) }}
                                className={`coin-toss-select${p.libero ? '' : ' libero-unset'}`}
                              >
                                {liberoChoices(roster, originalIdx).map(value => (
                                  value
                                    ? <option key={value} value={value} style={{ background: 'var(--bg)', color: 'var(--text)' }}>{LIBERO_SHORT[value] || value}</option>
                                    : <option key={liberoNone.key} value="" style={{ background: 'var(--bg)', color: 'var(--text)' }}>{liberoNone.text}</option>
                                ))}
                              </select>
                              <div
                                role="button"
                                tabIndex={0}
                                aria-pressed={!!p.isCaptain}
                                aria-label={t('matchSetup.captainToggle', { number: p.number ?? '', defaultValue: 'Team captain #{{number}}' })}
                                title={t('matchSetup.captain')}
                                className="ct-toggle"
                                onClick={toggleCaptain}
                                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleCaptain() } }}
                                style={{
                                  width: '20px',
                                  height: '20px',
                                  borderRadius: '4px',
                                  border: p.isCaptain ? '2px solid #22c55e' : '2px solid var(--border)',
                                  background: p.isCaptain ? 'rgba(34, 197, 94, 0.15)' : 'transparent',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  cursor: 'pointer',
                                  fontSize: '10px',
                                  fontWeight: 700,
                                  color: p.isCaptain ? '#22c55e' : 'var(--muted)',
                                  userSelect: 'none'
                                }}
                              >
                                C
                              </div>
                            </div>
                          </td>
                          {lfpTrackingEnabled && (
                            <td className="ct-lfp" style={{ verticalAlign: 'middle', padding: '4px', textAlign: 'center' }}>
                              <StackLabel>LFP</StackLabel>
                              <div
                                role="button"
                                tabIndex={0}
                                aria-pressed={!!p.isLfp}
                                aria-label="LFP"
                                className="ct-toggle"
                                onClick={toggleLfp}
                                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleLfp() } }}
                                style={{
                                  width: '20px',
                                  height: '20px',
                                  borderRadius: '4px',
                                  border: p.isLfp ? '2px solid #f97316' : '2px solid var(--border)',
                                  background: p.isLfp ? 'rgba(249, 115, 22, 0.15)' : 'transparent',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  cursor: 'pointer',
                                  fontSize: '8px',
                                  fontWeight: 700,
                                  color: p.isLfp ? '#f97316' : 'var(--muted)',
                                  userSelect: 'none'
                                }}
                              >
                                {p.isLfp ? 'LFP' : '\u2014'}
                              </div>
                            </td>
                          )}
                          <td className="ct-action" style={{ verticalAlign: 'middle', padding: '4px' }}>
                            <button
                              type="button"
                              aria-label={t('roster.deletePlayer', 'Delete player')}
                              title={t('roster.deletePlayer', 'Delete player')}
                              className={ROW_ICON_BTN}
                              onClick={() => setDeletePlayerModal({ team: rosterModal, index: originalIdx })}
                              style={{ padding: 0 }}
                            >
                              <TrashIcon size={14} />
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              {/* Bench Officials Section */}
              <div style={{ paddingTop: 8 }}>
                <div className={`ov-kit ${SECTION_HEAD}`}>
                  <h4 className={SECTION_TITLE}>{t('roster.benchOfficialsCount', { count: bench.length })}</h4>
                  <Button variant="ghost" size="sm" className="bg-white font-medium stack:h-11 stack:px-4" onClick={() => setBench([...bench, initBench('Coach')])}>
                    {t('roster.addBench')}
                  </Button>
                </div>
                <table className="roster-table ct-cards ct-bench" style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      <th>{t('roster.role')}</th>
                      <th>{t('roster.name')}</th>
                      <th className="ct-dob" style={{ width: '90px' }}>{idHeading}</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedBench.map((official) => {
                      const originalIdx = bench.findIndex(b => b === official)
                      return (
                        <tr key={`bench-${originalIdx}`}>
                          <td className="ct-head" style={{ verticalAlign: 'middle', padding: '6px' }}>
                            <StackLabel head>{t('roster.role')}</StackLabel>
                            <select
                              aria-label={t('roster.role')}
                              value={official.role || ''}
                              onChange={e => {
                                const updated = [...bench]
                                updated[originalIdx] = { ...updated[originalIdx], role: e.target.value }
                                setBench(updated)
                              }}
                              className="coin-toss-select"
                              style={ROSTER_CELL_FIELD}
                            >
                              {BENCH_ROLES.map(role => (
                                <option key={role.value} value={role.value} style={{ background: 'var(--bg)', color: 'var(--text)' }}>
                                  {role.label} - {role.fullLabel}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="ct-name" style={{ verticalAlign: 'middle', padding: '6px' }}>
                            <StackLabel>{t('roster.name')}</StackLabel>
                            <input
                              aria-label={t('roster.name')}
                              type="text"
                              value={`${official.lastName || ''} ${official.firstName || ''}`.trim() || ''}
                              onChange={e => {
                                const parts = e.target.value.split(' ').filter(p => p)
                                const lastName = parts.length > 0 ? parts[0] : ''
                                const firstName = parts.length > 1 ? parts.slice(1).join(' ') : ''
                                const updated = [...bench]
                                updated[originalIdx] = { ...updated[originalIdx], lastName, firstName }
                                setBench(updated)
                              }}
                              style={ROSTER_CELL_FIELD}
                            />
                          </td>
                          <td className="ct-dob" style={{ verticalAlign: 'middle', padding: '6px', width: '90px' }}>
                            <StackLabel>{idLabel}</StackLabel>
                            <IdField
                              idMode={idMode}
                              rawValue={official.dob}
                              onRawChange={v => {
                                const updated = [...bench]
                                updated[originalIdx] = { ...updated[originalIdx], dob: v }
                                setBench(updated)
                              }}
                              size="bare"
                              // 90px column: typed only (the native field's picker icon was hidden here too)
                              calendar={false}
                              aria-label={idLabel}
                              value={official.dob ? formatDateToISO(official.dob) : ''}
                              onChange={v => {
                                const value = v ? formatDateToDDMMYYYY(v) : ''
                                const updated = [...bench]
                                updated[originalIdx] = { ...updated[originalIdx], dob: value }
                                setBench(updated)
                              }}
                              style={ROSTER_CELL_FIELD}
                            />
                          </td>
                          <td className="ct-action" style={{ verticalAlign: 'middle', padding: '4px' }}>
                            <button
                              type="button"
                              aria-label={t('roster.deleteOfficial', 'Delete official')}
                              title={t('roster.deleteOfficial', 'Delete official')}
                              className={ROW_ICON_BTN}
                              onClick={() => setBench(bench.filter((_, i) => i !== originalIdx))}
                              style={{ padding: 0 }}
                            >
                              <TrashIcon size={14} />
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              {/* Signatures Section */}
              <div className="ov-kit" style={{ paddingTop: 8, marginTop: 16 }}>
                <div className={SECTION_HEAD}>
                  <h4 className={SECTION_TITLE}>{t('roster.signatures')}</h4>
                </div>
                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 12 }}>
                  <Button
                    variant="secondary"
                    size="xl"
                    className={captainSig ? SIGNED_CLASS : undefined}
                    onClick={() => setRosterModalSignature('captain')}
                    style={{ flex: 1, minWidth: '120px' }}
                  >
                    {t('coinToss.captain')} {captainSig ? '✓' : ''}
                  </Button>
                  <Button
                    variant="secondary"
                    size="xl"
                    className={coachSig ? SIGNED_CLASS : undefined}
                    onClick={() => setRosterModalSignature('coach')}
                    style={{ flex: 1, minWidth: '120px' }}
                  >
                    {t('coinToss.coach')} {coachSig ? '✓' : ''}
                  </Button>
                </div>
              </div>

              {/* Signature pad over the roster dialog. SignaturePad is the modal
                  itself: inside a hand-made overlay without `open` it rendered
                  nothing (B2). */}
              <SignaturePad
                open={!!rosterModalSignature}
                zIndex={1100}
                onClose={() => setRosterModalSignature(null)}
                onSave={(sig, meta) => {
                  noteSignatureSource(`${currentTeam}-${rosterModalSignature}`, sig, meta)
                  saveSignatureNow(`${currentTeam}-${rosterModalSignature}`, sig, meta)
                  // given for the roster as it is in the dialog now
                  rosterSignedForRef.current[SIGNATURE_FIELD_OF_ROLE[`${currentTeam}-${rosterModalSignature}`]] = rosterSignatureKey(roster, bench)
                  if (rosterModalSignature === 'coach') {
                    setCoachSig(sig)
                  } else {
                    setCaptainSig(sig)
                  }
                  setRosterModalSignature(null)
                }}
                title={rosterModalSignature
                  ? t('roster.signatureTitle', { role: t(rosterModalSignature === 'coach' ? 'coinToss.coach' : 'coinToss.captain'), team: teamInfo.name })
                  : ''}
                phone={rosterModalSignature ? phoneSigning(`${currentTeam}-${rosterModalSignature}`) : null}
                // a signed slot opens read-only, as the page's pad does;
                // replacing it is an explicit Re-sign
                existingSignature={rosterModalSignature === 'coach' ? coachSig : rosterModalSignature === 'captain' ? captainSig : null}
                readOnly={!!(rosterModalSignature === 'coach' ? coachSig : rosterModalSignature === 'captain' ? captainSig : null)}
                allowResign
              />
            </div>

            {/* Custom Close/Modify Button */}
            <div className="ov-kit border-t border-stone-200" style={{ display: 'flex', flexShrink: 0, justifyContent: 'flex-end', gap: 8, marginTop: 16, paddingTop: 12 }}>
              {hasChanges && (
                <Button
                  variant="secondary"
                  size="xl"
                  className="font-medium"
                  onClick={async () => {
                    // Revert to original data. A signature given in the dialog
                    // for the edited roster does not fit the restored one: it
                    // goes, with a remark (domain/rosterSignatures)
                    const o = originalRosterDataRef.current
                    if (o) {
                      setRoster(JSON.parse(JSON.stringify(o.roster)))
                      setBench(JSON.parse(JSON.stringify(o.bench)))
                      await clearStaleRosterSignatures(currentTeam, o.roster, o.bench, o)
                    }
                    originalRosterDataRef.current = null
                    rosterSignedForRef.current = {}
                    setRosterModalSignature(null)
                    setRosterModal(null)
                  }}
                >
                  {t('common.cancel')}
                </Button>
              )}
              {/* Saving the roster edits is emerald; with nothing changed the
                  button just closes, the neutral dark "Done". */}
              <Button
                variant={hasChanges ? 'positive' : 'dark'}
                size="xl"
                onClick={handleCloseOrModify}
              >
                {hasChanges ? t('roster.modify') : t('common.close')}
              </Button>
            </div>
          </Modal>
        )
      })()}

      {/* Add Player Modal */}
      {addPlayerModal && (() => {
        const isTeamA = addPlayerModal === 'teamA'
        const currentTeam = isTeamA ? teamA : teamB
        const roster = currentTeam === 'home' ? homeRoster : awayRoster
        const num = currentTeam === 'home' ? homeNum : awayNum
        const first = currentTeam === 'home' ? homeFirst : awayFirst
        const last = currentTeam === 'home' ? homeLast : awayLast
        const dob = currentTeam === 'home' ? homeDob : awayDob
        const libero = currentTeam === 'home' ? homeLibero : awayLibero
        const captain = currentTeam === 'home' ? homeCaptain : awayCaptain

        return (
          <Modal
            title={t('roster.addPlayerTitle', { team: t(isTeamA ? 'coinToss.teamA' : 'coinToss.teamB') })}
            open={true}
            onClose={() => setAddPlayerModal(null)}
            width={500}
          >
            <div className="ct-add-player" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label className={FIELD_LABEL} style={{ margin: '0 0 4px' }}>{t('roster.numberLabel')}</label>
                <input
                  aria-label={t('roster.numberLabel')}
                  type="text"
                  inputMode="numeric"
                  value={num}
                  aria-invalid={!!shirtNumberProblem(num) || undefined}
                  onChange={e => currentTeam === 'home' ? setHomeNum(e.target.value) : setAwayNum(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur() } }}
                  style={{ width: '100%', minHeight: 44, padding: '8px 12px', fontSize: '14px' }}
                />
              </div>
              <div>
                <label className={FIELD_LABEL} style={{ margin: '0 0 4px' }}>{t('roster.lastName')}</label>
                <input
                  aria-label={t('roster.lastName')}
                  type="text"
                  value={last}
                  onChange={e => currentTeam === 'home' ? setHomeLast(e.target.value) : setAwayLast(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur() } }}
                  style={{ width: '100%', minHeight: 44, padding: '8px 12px', fontSize: '14px' }}
                />
              </div>
              <div>
                <label className={FIELD_LABEL} style={{ margin: '0 0 4px' }}>{t('roster.firstName')}</label>
                <input
                  aria-label={t('roster.firstName')}
                  type="text"
                  value={first}
                  onChange={e => currentTeam === 'home' ? setHomeFirst(e.target.value) : setAwayFirst(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur() } }}
                  style={{ width: '100%', minHeight: 44, padding: '8px 12px', fontSize: '14px' }}
                />
              </div>
              <div>
                <label className={FIELD_LABEL} style={{ margin: '0 0 4px' }}>{idLabel}</label>
                <IdField
                  idMode={idMode}
                  rawValue={dob}
                  onRawChange={v => (currentTeam === 'home' ? setHomeDob(v) : setAwayDob(v))}
                  size="bare"
                  aria-label={idLabel}
                  value={dob ? formatDateToISO(dob) : ''}
                  onChange={v => {
                    const value = v ? formatDateToDDMMYYYY(v) : ''
                    currentTeam === 'home' ? setHomeDob(value) : setAwayDob(value)
                  }}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur() } }}
                  style={{ width: '100%', minHeight: 44, padding: '8px 12px', fontSize: '14px' }}
                />
              </div>
              <div>
                <label className={FIELD_LABEL} style={{ margin: '0 0 4px' }}>{t('roster.libero')}</label>
                <select
                  aria-label={t('roster.libero')}
                  value={libero}
                  onChange={e => currentTeam === 'home' ? setHomeLibero(e.target.value) : setAwayLibero(e.target.value)}
                  style={{ width: '100%', minHeight: 44, padding: '8px 12px', fontSize: '14px' }}
                >
                  {/* none, Libero 1 first, Libero 2 once the team has its L1 (domain/liberoChoices) */}
                  {liberoChoices(roster, null, libero).map(value => (value
                    ? <option key={value} value={value}>{value === 'libero1' ? t('roster.liberoFull1') : value === 'libero2' ? t('roster.liberoFull2') : value}</option>
                    : <option key="none" value="">{t('matchSetup.noLibero', 'No libero')}</option>
                  ))}
                </select>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div
                  role="button"
                  tabIndex={0}
                  aria-pressed={!!captain}
                  aria-label={t('coinToss.captain')}
                  className="ct-toggle"
                  onClick={() => currentTeam === 'home' ? setHomeCaptain(!captain) : setAwayCaptain(!captain)}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); currentTeam === 'home' ? setHomeCaptain(!captain) : setAwayCaptain(!captain) } }}
                  style={{
                    width: '28px',
                    height: '28px',
                    borderRadius: '4px',
                    border: captain ? '2px solid #22c55e' : '2px solid var(--border)',
                    background: captain ? 'rgba(34, 197, 94, 0.15)' : 'transparent',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    fontSize: '14px',
                    fontWeight: 700,
                    color: captain ? '#22c55e' : 'var(--muted)',
                    userSelect: 'none'
                  }}
                >
                  C
                </div>
                <span style={{ cursor: 'pointer' }} onClick={() => currentTeam === 'home' ? setHomeCaptain(!captain) : setAwayCaptain(!captain)}>
                  {t('coinToss.captain')}
                </span>
              </div>
              <div className="ov-kit" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8 }}>
                <Button variant="secondary" size="xl" className="font-medium" onClick={() => setAddPlayerModal(null)}>{t('common.cancel')}</Button>
                <Button variant="positive" size="xl" onClick={() => {
                  if (!last || !first) {
                    showAlert(t('roster.enterNames'), 'warning')
                    return
                  }
                  if (num && shirtNumberProblem(num)) {
                    showAlert(t(shirtNumberProblem(num) === 'notWhole' ? 'matchSetup.validation.numberNotWhole' : 'matchSetup.validation.numberRange', { value: String(num).trim() }), 'warning')
                    return
                  }
                  // the new player joins the roster; a team's only libero is Libero 1
                  const withNewPlayer = (list) => {
                    const cleared = captain ? list.map(p => ({ ...p, isCaptain: false })) : [...list]
                    const newPlayer = { number: typedShirtNumber(num), lastName: last, firstName: first, dob, libero: newPlayerLibero(cleared, libero), isCaptain: captain }
                    return withLoneLiberoAsL1([...cleared, newPlayer].sort((a, b) => (a.number ?? 999) - (b.number ?? 999)))
                  }

                  if (currentTeam === 'home') {
                    setHomeRoster(withNewPlayer)
                    setHomeNum(''); setHomeFirst(''); setHomeLast(''); setHomeDob(''); setHomeLibero(''); setHomeCaptain(false)
                  } else {
                    setAwayRoster(withNewPlayer)
                    setAwayNum(''); setAwayFirst(''); setAwayLast(''); setAwayDob(''); setAwayLibero(''); setAwayCaptain(false)
                  }
                  setAddPlayerModal(null)
                }}>{t('roster.addPlayerButton')}</Button>
              </div>
            </div>
          </Modal>
        )
      })()}

      {/* Delete Player Modal */}
      {deletePlayerModal && (() => {
        const isTeamA = deletePlayerModal.team === 'teamA'
        const currentTeam = isTeamA ? teamA : teamB
        const roster = currentTeam === 'home' ? homeRoster : awayRoster
        const player = roster[deletePlayerModal.index]
        const playerName = player ? `${player.lastName || ''} ${player.firstName || ''}`.trim() || `Player #${player.number || '?'}` : 'Player'

        return (
          <Modal
            title={t('modal.deletePlayer')}
            open={true}
            onClose={() => setDeletePlayerModal(null)}
            width={400}
          >
            <div style={{ padding: '16px 0' }}>
              <p className="text-sm text-stone-600" style={{ margin: '0 0 16px' }}>
                {t('modal.deletePlayerQuestion', { name: playerName, team: isTeamA ? 'A' : 'B' })}
              </p>
              <div className="ov-kit" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <Button variant="secondary" size="xl" className="font-medium" onClick={() => setDeletePlayerModal(null)}>{t('common.cancel')}</Button>
                <Button variant="danger" size="xl" onClick={() => {
                  // the L1 deleted: the L2 left becomes L1 (a team's only libero is Libero 1)
                  const without = (list) => withLoneLiberoAsL1(list.filter((_, idx) => idx !== deletePlayerModal.index))
                  if (currentTeam === 'home') {
                    setHomeRoster(without)
                  } else {
                    setAwayRoster(without)
                  }
                  setDeletePlayerModal(null)
                }}>{t('common.delete')}</Button>
              </div>
            </div>
          </Modal>
        )
      })()}

      {/* Notice Modal */}
      {noticeModal && (
        <Modal
          title={t('matchSetup.modals.notice')}
          open={true}
          onClose={() => setNoticeModal(null)}
          width={400}
          hideCloseButton={true}
        >
          <div style={{ padding: '24px', textAlign: 'center' }}>
            <p className="text-base text-stone-700" style={{ margin: '0 0 24px', whiteSpace: 'pre-line' }}>
              {noticeModal.message}
            </p>
            <div className="ov-kit" style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
              <Button variant="dark" size="xl" className="min-w-24" onClick={() => setNoticeModal(null)}>
                OK
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Initialization Modal */}
      {initModal && (
        <Modal
          title={initModal.status === 'success' ? t('coinToss.initialized', 'Match initialized') :
            initModal.status === 'error' ? t('coinToss.initError', 'Initialization error') :
            initModal.status === 'checking' || initModal.status === 'check_results' ? t('coinToss.connectionChecks', 'Connection checks') :
              t('coinToss.initializing', 'Initializing match')}
          open={true}
          onClose={initModal.status === 'error' ? () => setInitModal(null) : undefined}
          width={450}
          hideCloseButton={initModal.status !== 'error'}
        >
          <div style={{ padding: '24px', textAlign: 'center' }}>
            {/* Status Icon */}
            <div style={{ marginBottom: '20px' }}>
              {(initModal.status === 'syncing' || initModal.status === 'checking') && (
                <div style={{
                  width: '56px', height: '56px', margin: '0 auto',
                  ...SPINNER_RING,
                  borderRadius: '50%',
                  animation: 'spin 1s linear infinite'
                }} />
              )}
              {initModal.status === 'verifying' && (
                <div style={{
                  width: '56px', height: '56px', margin: '0 auto',
                  border: '4px solid #fef3c7',
                  borderTop: '4px solid #d97706',
                  borderRadius: '50%',
                  animation: 'spin 1s linear infinite'
                }} />
              )}
              {initModal.status === 'success' && (
                <div className="bg-emerald-50 text-emerald-600" style={{
                  width: '56px', height: '56px', margin: '0 auto',
                  borderRadius: '50%',
                  display: 'flex', alignItems: 'center', justifyContent: 'center'
                }}>
                  <span style={{ fontSize: '28px' }}>✓</span>
                </div>
              )}
              {initModal.status === 'error' && (
                <div className="bg-red-50 text-red-600" style={{
                  width: '56px', height: '56px', margin: '0 auto',
                  borderRadius: '50%',
                  display: 'flex', alignItems: 'center', justifyContent: 'center'
                }}>
                  <span style={{ fontSize: '28px' }}>✕</span>
                </div>
              )}
              {initModal.status === 'check_results' && (() => {
                // Offline mode with nothing checked: neutral, not a pass
                const outcome = checksOutcome(initModal.checks)
                const noneRan = Object.values(initModal.checks || {}).every(c => c.status === 'skip')
                const tone = outcome === 'fail' ? 'bg-amber-50 text-amber-600' : noneRan ? 'bg-stone-100 text-stone-500' : 'bg-emerald-50 text-emerald-600'
                return (
                  <div className={tone} data-outcome={outcome} style={{
                    width: '56px', height: '56px', margin: '0 auto',
                    borderRadius: '50%',
                    display: 'flex', alignItems: 'center', justifyContent: 'center'
                  }}>
                    <span style={{ fontSize: '28px' }}>
                      {outcome === 'fail' ? '!' : noneRan ? '—' : '✓'}
                    </span>
                  </div>
                )
              })()}
            </div>

            {/* Message */}
            <p className={initModal.status === 'error' ? 'text-red-700' : initModal.status === 'success' ? 'text-emerald-700' : 'text-stone-800'} style={{
              margin: 0,
              marginBottom: initModal.checks ? '16px' : '24px',
              fontSize: '15px',
              fontWeight: 500
            }}>
              {initModal.message}
            </p>

            {/* Connection checks checklist */}
            {initModal.checks && (
              <div className="rounded-xl border border-stone-200 divide-y divide-stone-100" style={{ textAlign: 'left', marginBottom: '20px' }}>
                {Object.entries(initModal.checks).map(([key, check]) => (
                  <div key={key} data-check={key} data-status={check.status} style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '10px 12px'
                  }}>
                    <span style={{ width: 20, textAlign: 'center', fontSize: 14, flexShrink: 0 }}>
                      {check.status === 'pending' && (
                        <span style={{
                          display: 'inline-block', width: 14, height: 14,
                          border: '2px solid #e7e5e4',
                          borderTop: '2px solid #57534e',
                          borderRadius: '50%',
                          animation: 'spin 1s linear infinite'
                        }} />
                      )}
                      {check.status === 'pass' && <span className="text-emerald-600">✓</span>}
                      {check.status === 'warn' && <span className="text-amber-600">!</span>}
                      {check.status === 'fail' && <span className="text-red-600">✕</span>}
                      {check.status === 'skip' && <span className="text-stone-500">—</span>}
                    </span>
                    <span className={check.status === 'skip' ? 'text-stone-500' : 'text-stone-800'} style={{
                      fontSize: 13,
                      flex: 1
                    }}>
                      {check.label}
                    </span>
                    {check.detail && (
                      <span className="text-stone-500 tabular-nums" style={{ fontSize: 11, fontFamily: 'monospace' }}>
                        {check.detail}
                      </span>
                    )}
                    {check.note && (
                      <span className="text-stone-500" style={{ fontSize: 12, textAlign: 'right' }}>
                        {check.note}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Error button */}
            {initModal.status === 'error' && (
              <div className="ov-kit" style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
                <Button variant="secondary" size="xl" icon={ArrowLeft} className="font-medium" onClick={() => setInitModal(null)}>
                  {t('common.back', 'Back')}
                </Button>
              </div>
            )}

            {/* Proceed anyway button (for check failures) */}
            {initModal.status === 'check_results' && initModal.canProceed && (
              <div className="ov-kit" style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
                <Button
                  variant="dark"
                  size="xl"
                  onClick={() => {
                    if (window.__coinTossCheckResolve) window.__coinTossCheckResolve()
                  }}
                >
                  {t('coinToss.proceedAnyway', 'Proceed anyway')}
                </Button>
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* CSS for spinner animation */}
      <style>{`
        @keyframes spin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
      `}</style>

      {/* Signature Pad */}
      <SignaturePad
        open={openSignature !== null}
        onClose={() => setOpenSignature(null)}
        onSave={handleSignatureSave}
        phone={phoneSigning(openSignature)}
        title={signaturePadTitle(openSignature, t)}
        existingSignature={
          openSignature === 'home-coach' ? homeCoachSignature :
            openSignature === 'home-captain' ? homeCaptainSignature :
              openSignature === 'away-coach' ? awayCoachSignature :
                openSignature === 'away-captain' ? awayCaptainSignature : null
        }
        readOnly={
          (openSignature === 'home-coach' && !!homeCoachSignature) ||
          (openSignature === 'home-captain' && !!homeCaptainSignature) ||
          (openSignature === 'away-coach' && !!awayCoachSignature) ||
          (openSignature === 'away-captain' && !!awayCaptainSignature)
        }
        allowResign
      />
    </div>
  )
}
