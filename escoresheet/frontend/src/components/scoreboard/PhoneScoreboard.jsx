import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import ballImage from '../../ball_fallback.png'
import { Undo2, Maximize, Menu, Pencil, Pin, WifiOff } from 'lucide-react'
import { ActionSheet } from '../../ui/Modal.jsx'
import { COURT_SURFACE, HEADER_SURFACE, normaliseColour, teamBoxStyle, teamTextPaint } from '../../utils/teamColours'
import { COURT_CELLS, PHONE_COUNTER_HEIGHT_PX, PHONE_COURT_MIN_PX, PHONE_COURT_SIDEWAYS_MIN_PX, PHONE_RECENT_MIN_PX, PHONE_SQUARE_MIN_PX, PHONE_SQUARE_RESERVE_PX, officialRoleShort, recentLinesFor, tintOf } from './phoneLayout'
import { captainRingStyle } from './captainRing'
import { FitText } from '../../../scoresheet_pdf/components/FitText'
import RallyTapNotice from './RallyTapNotice'
import HoldToConfirmButton from './HoldToConfirmButton.jsx'
import { MissingSignatureButton } from '../signature/PreMatchSignDialog.jsx'
import LineupSetOverlay from './LineupSetOverlay.jsx'
import { lineupHiddenUntilBoth } from '../../domain/lineupPrivacy'
import CountdownSeconds from './CountdownSeconds.jsx'
import PhonePairDock from '../phonePair/PhonePairDock.jsx'
import { SubstitutionPicker } from './SubstitutionPicker.jsx'
import ScorePoints from './ScorePoints.jsx'
import { ConnectionLostContext } from '../OfflineNotice.jsx'
import { usePhoneFullscreen } from '../../hooks/usePhoneFullscreen'

/**
 * The scoring screen on a phone held upright (owner-approved mockup, 390x844).
 * A VIEW only: the Scoreboard feeds it the match state it already computes and
 * its own handlers, so every button opens the same dialog / runs the same
 * action as the desktop layout (point, start rally, undo, time-out,
 * substitution, libero, sanctions, replay, decision change, rosters,
 * scoresheet, remarks, the match menu). No scoring rule is decided here.
 *
 * Top to bottom: header (set, teams, undo, menu), the two score cards, a
 * stylised 2:1 court with the shirt numbers in their rotation positions and
 * the ball next to the server, the last three actions, the team actions
 * (time-outs and substitutions, each above its team's point button), the two
 * square point buttons (or Start rally / the time-out and interval countdowns
 * / the deciding-set setup, as the desktop centre column shows them), and a
 * grid of the other actions.
 *
 * Held sideways (`sideways`) the same parts are laid out wide: the last
 * action in the header, the court in the middle with each team's card and
 * counters on its own side, the scores left and right of Start rally (on the
 * point buttons in a rally) and the other actions in one row. Turning the phone only moves them: nothing remounts but
 * the last actions, so a countdown or an open picker stays.
 *
 * Teams come as `left` / `right`: their court sides, so the cards, the court,
 * the team actions and the point buttons all line up with the court.
 *
 * @param {object} props
 * @param {number|string} props.setNumber the set as shown (bo3 decider "3")
 * @param {{ left: object, right: object }} props.teams see TeamVM below
 * @param {'left'|'right'|null} props.serving
 * @param {{ status: 'idle'|'in_play', isFirstRally: boolean, startDisabled: boolean, canReplayRally: boolean, canChangeDecision?: boolean, isRallyReplayed: boolean, requestBlockText?: string|null, continuous?: boolean, holdSeconds?: number, tapNotice?: number, tapNoticeText?: string|null }} props.rally
 *   (canChangeDecision: the decision change is offered, also after time-outs /
 *   substitutions that followed the last point; canReplayRally when absent.
 *   continuous: continuous play (utils/rallyMode): no Start rally, the point
 *   squares from the set's start, each held holdSeconds (actions.holdPoint,
 *   actions.pointHeldTooShort, actions.pointHoldRef for the keys), and one
 *   "Decision change / Replay" cell)
 * @param {null|{ kind: 'timeout', teamKey: string, teamName: string, countdown: number, total: number }
 *   |{ kind: 'interval', countdown: number, total: number }
 *   |{ kind: 'set5', countdown?: number, total?: number, confirmLabel: string }} props.centre
 *   (each countdown also comes as `countdownText`, formatted as the desktop shows it;
 *   with its `clock` ({ anchor, duration }, utils/countdownClock) it ticks by
 *   itself, CountdownSeconds, its text from `textOf(seconds)` when given)
 * @param {Array<{ id: any, text: string, time?: string|null }>} props.recent newest first
 * @param {boolean} props.canUndo
 * @param {string} [props.scoreFont] CSS font family of scores and countdowns
 * @param {{ timeouts: number, subs: number }} [props.limits] time-outs and substitutions per set
 * @param {object} props.actions the Scoreboard's handlers (see Scoreboard.jsx)
 * @param {boolean} [props.sideways] the phone is held sideways
 *
 * TeamVM: { side, teamKey, label ('A'|'B'), name (the full name), color, setsWon,
 *   points, timeouts, subs (every substitution of the set, exceptional
 *   ones included), subsRegular (the regular ones: the SUB tile's colour,
 *   the limit), lineupSet, lineupChangeable (until the set starts), lineupOptional (easy match),
 *   liberoPaint ({ background, color, textShadow?, ring } | null),
 *   court: [{ position, number, isLibero, isCaptain, replaced }] (isCaptain:
 *   the team captain or the acting game captain; replaced: the player a
 *   substitute or the libero came in for),
 *   liberos: [{ number, libero, unable, canReturn, onCourt, position, asOfficial }]
 *   (canReturn: injured, no re-designation in his place: his menu brings
 *   him back), benchPlayers:
 *   [{ number, asOfficial }], officials: [{ role, playsAs, onCourtAs }]
 *   (a player who is also a team official, a playing coach,
 *   domain/playerOfficials: asOfficial, his role while he is on the bench,
 *   greys his number in the sanction picker; onCourtAs, his number while he
 *   is on court, greys the official), improperRequestDone, delayWarned,
 *   blocked ({ timeout, substitution }: closed by a replay pending or the
 *   set interval, domain/interruptionRequests.js),
 *   easy, formalWarned, needsRedesignation, signaturesMissing (the coach /
 *   captain still to sign before the first serve: a flashing button that
 *   opens the team's roster, actions.openSignatures), gameCaptain (null, or
 *   { state: 'needed' }: no game captain while the team captain is off court,
 *   or { state: 'kept', number }: "Keep as game captain" is on; a button
 *   under the court opens the Game captain dialog, actions.gameCaptain) }
 */
export default function PhoneScoreboard({ setNumber, teams, serving, rally, centre, recent, canUndo, scoreFont = 'inherit', limits = DEFAULT_LIMITS, actions, sideways = false }) {
  const { t } = useTranslation()
  // The phone's own pickers: { kind: 'sub', side } | { kind: 'sanction' } | { kind: 'libero' }
  const [sheet, setSheet] = useState(null)
  const fullscreen = usePhoneFullscreen()
  const { left, right } = teams
  // The first line-up of a set stays hidden until the other is in (as on the tablet court)
  const [peekLineup, setPeekLineup] = useState(null) // 'left' | 'right' | null
  const lineupHidden = (team) => peekLineup !== team.side && lineupHiddenUntilBoth({
    setStarted: !rally.isFirstRally,
    ownEntered: !!team.lineupSet,
    otherEntered: !!(team.side === 'left' ? right : left)?.lineupSet
  })
  // Between rallies. A replayed rally that is not completed yet closes the
  // regular time-outs and substitutions (team.blocked; no reason line, owner
  // 23.11.2026: rally.requestBlockText is the set interval's only) and, as
  // before, the libero: a forced
  // substitution (injury, through the court player) stays open
  const idle = rally.status === 'idle'
  // The last actions fill the height left over: as many whole lines as fit
  // (three at the lowest), never a line cut in half
  const recentRef = useRef(null)
  const [recentLines, setRecentLines] = useState(3)
  useLayoutEffect(() => {
    const box = recentRef.current
    if (!box || typeof ResizeObserver === 'undefined') return
    const measure = () => setRecentLines(recentLinesFor(box.getBoundingClientRect().height))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    return () => observer.disconnect()
  }, [sideways])
  const inPlay = rally.status === 'in_play'
  // Continuous play: the point squares from the set's start (Start set
  // before), no Start rally between the rallies
  const continuous = !!rally.continuous
  const pointsOnScreen = continuous ? !rally.isFirstRally : inPlay

  const paintOf = (team) => {
    const colour = normaliseColour(team.color)
    const ink = teamTextPaint(colour, HEADER_SURFACE)?.color || 'var(--ov-text)'
    const courtInk = teamTextPaint(colour, COURT_SURFACE)?.color || ink
    return {
      ink,
      courtInk,
      tint: tintOf(colour, 0.1) || 'var(--ov-card)',
      soft: tintOf(colour, 0.06) || 'var(--ov-sunken)',
      fill: teamBoxStyle(colour, { fallback: team.side === 'left' ? '#ef4444' : '#3b82f6' })
    }
  }
  const paint = { left: paintOf(left), right: paintOf(right) }
  const teamTitle = (team) => `${team.label} · ${team.name}`
  // Sideways the root is a grid and each part names its place in it; a section
  // of both teams steps aside (display: contents) for its two halves
  const area = (gridArea) => (sideways ? { gridArea } : null)
  // The names are fitted again when the room changes (FitText only fits when
  // its props change): measured halfway through a turn they stayed tiny or empty
  const [room, setRoom] = useState('')
  const fitKey = `${sideways} ${room}`
  const perTeam = (style) => (sideways ? { display: 'contents' } : style)
  // The header names the match as it is listed, home – away, and counts the
  // sets in that order: it does not swap with the court sides (the cards do)
  const [home, away] = right.teamKey === 'home' ? [right, left] : [left, right]

  // ---- last actions -------------------------------------------------------
  const recentBox = sideways ? <LastAction action={recent[0]} /> : (
    // Grows into the height left over (from nothing: what it shows never
    // sizes it): the screen is filled, no gap
    <section ref={recentRef} aria-label={t('scoreboard.phone.recentActions')} data-testid="phone-recent" style={{ flex: '1 1 0px', margin: '4px 14px 8px', padding: '6px 10px', minHeight: PHONE_RECENT_MIN_PX, boxSizing: 'border-box', overflow: 'hidden', borderRadius: 10, background: 'var(--ov-sunken-strong)', display: 'flex', flexDirection: 'column', gap: 3 }}>
      {recent.length === 0 ? <NoActions /> : recent.slice(0, recentLines).map((r, i) => <ActionLine key={r.id} action={r} first={i === 0} />)}
    </section>
  )

  // ---- header -------------------------------------------------------------
  const header = (
    <header style={{ ...area('header'), ...(sideways ? { margin: '0 -10px' } : null), flex: 'none', height: sideways ? 48 : 52, display: 'flex', alignItems: 'center', gap: 8, padding: '0 10px 0 14px', borderBottom: '1px solid var(--ov-hairline)', background: 'var(--ov-card)' }}>
      {/* "Phone keyboard" while a phone is paired or awaited (PhonePairHost):
          in the header, not over the actions at the bottom; at its left, as
          the middle takes the folded app header's taps (MainHeader
          header-expand-target) and the right has Undo and Menu */}
      <PhonePairDock variant="phone" />
      {/* at the left for the same reason */}
      {fullscreen.offer && (
        <IconSquare label={t('scoreboard.enterFullscreen')} onClick={fullscreen.enter} flash testId="phone-fullscreen">
          <Maximize size={20} aria-hidden="true" />
        </IconSquare>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
        <span data-testid="phone-header-sets" style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--ov-text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {t('scoreboard.phone.setInfo', { set: setNumber, home: home.setsWon, away: away.setsWon })}
        </span>
        <FitText key={fitKey} max={14} min={5} data-testid="phone-header-teams" style={{ fontWeight: 700 }}>
          {home.name} – {away.name}
        </FitText>
      </div>
      {sideways && recentBox}
      <IconSquare label={t('scoreboard.buttons.undo')} onClick={() => actions.undo()} disabled={!canUndo}>
        <Undo2 size={20} aria-hidden="true" />
      </IconSquare>
      <IconSquare label={t('scoreboard.menu.menu')} onClick={() => actions.menu()}>
        <Menu size={20} aria-hidden="true" />
      </IconSquare>
    </header>
  )

  // ---- score cards --------------------------------------------------------
  const scoreOf = (team, fontSize) => (
    <span data-testid={`phone-score-${team.side}`} style={{ flex: 'none', fontSize, lineHeight: 1, letterSpacing: '-0.02em', fontWeight: 800, fontVariantNumeric: 'tabular-nums', fontFamily: scoreFont }}>
      <ScorePoints team={team.teamKey} points={team.points} />
    </span>
  )
  // Game captain needed, or kept: under the court; sideways in the team's card
  const captainButton = (team) => (
    <button
      key={team.side}
      type="button"
      data-testid={`phone-game-captain-${team.side}`}
      data-game-captain-chip={team.gameCaptain.state}
      onClick={() => actions.gameCaptain?.(team.side)}
      aria-label={team.gameCaptain.state === 'kept' ? `${teamTitle(team)}: ${t('scoreboard.captainOnCourt.keep', 'Keep as game captain')}: #${team.gameCaptain.number}` : `${teamTitle(team)}: ${t('scoreboard.captainOnCourt.designate', 'Game captain')}`}
      style={{
        justifySelf: team.side === 'left' ? 'start' : 'end', maxWidth: '100%', minWidth: 0, height: 36, padding: '0 10px',
        display: 'inline-flex', alignItems: 'center', gap: 5, borderRadius: 8, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden',
        ...(team.gameCaptain.state === 'kept'
          ? { background: '#ffffff', color: '#92400e', border: '1px solid #fcd34d' }
          : { background: '#fef3c7', color: '#92400e', border: '1px solid #f59e0b' })
      }}
    >
      {team.gameCaptain.state === 'kept' && <Pin size={13} aria-hidden="true" style={{ flex: 'none' }} />}
      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {team.gameCaptain.state === 'kept'
          ? t('scoreboard.captainOnCourt.keptChip', { n: team.gameCaptain.number, defaultValue: 'Game captain #{{n}}' })
          : t('scoreboard.captainOnCourt.designate', 'Game captain')}
      </span>
    </button>
  )
  const scoreCard = (team) => {
    const isServing = serving === team.side
    const p = paint[team.side]
    const captain = sideways && !!team.gameCaptain
    // Beside a two-digit score a 360px card leaves about 79px: the score is a
    // touch smaller on a narrow phone, the serve tight, and what still does not
    // fit is clipped rather than running into the score
    const line = { maxWidth: '100%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }
    // The server's number beside the word: the player in position I of the
    // serving team, as the court shows it (a libero never serves there: the
    // screen keeps it out of I while its team serves). The word may be cut
    // short on a narrow card, the number never is.
    const serverNumber = isServing && !lineupHidden(team) ? (team.court || []).find(pl => pl.position === 'I')?.number : null
    const server = serverNumber !== null && serverNumber !== undefined && serverNumber !== '' ? String(serverNumber) : null
    const info = (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0, flex: sideways ? 1 : undefined, overflow: 'hidden', alignItems: team.side === 'left' ? 'flex-start' : 'flex-end' }}>
        {/* the full name on up to two lines, smaller until it fits the card
            (the short name is retired, 26.11.2026) */}
        <FitText key={fitKey + !!captain} max={sideways ? 16 : 12} min={5} multiline title={team.name} style={{ width: '100%', height: captain ? 20 : sideways ? 40 : 29, lineHeight: 1.2, display: 'flex', alignItems: 'center', justifyContent: team.side === 'left' ? 'flex-start' : 'flex-end', textAlign: team.side === 'left' ? 'left' : 'right', fontWeight: 700, color: p.ink }}>{teamTitle(team)}</FitText>
        {/* as on the tablet: the word outside, the number in its box, green */}
        {(isServing || !captain) && <span
          aria-hidden={!isServing}
          data-testid={isServing ? 'phone-serve-pill' : undefined}
          aria-label={isServing && server ? t('scoreboard.phone.serveNumber', { number: server, defaultValue: 'Serve #{{number}}' }) : undefined}
          style={{ display: 'inline-flex', flexDirection: team.side === 'left' ? 'row' : 'row-reverse', alignItems: 'center', gap: 5, minHeight: sideways ? 26 : 18, maxWidth: '100%', minWidth: 0, visibility: isServing ? 'visible' : 'hidden', color: 'var(--ov-success)', fontWeight: 800, lineHeight: 1 }}
        >
          <span style={{ minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontSize: sideways ? 11 : 10, letterSpacing: '0.03em' }}>{t('scoreboard.labels.serveLabel')}</span>
          {/* two digits wide whatever the number: the box keeps its width from 1 to 12 */}
          {server && <span data-testid="phone-server-number" style={{ flex: 'none', boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', height: sideways ? 26 : 18, minWidth: 'calc(2ch + 10px)', border: '2px solid var(--ov-success)', borderRadius: sideways ? 7 : 5, background: 'rgb(34 197 94 / 0.12)', fontSize: sideways ? 18 : 12, fontVariantNumeric: 'tabular-nums' }}>{server}</span>}
        </span>}
        {/* sideways the header's sets do: the height is the court's */}
        {!sideways && <span style={{ ...line, fontSize: 11, fontWeight: 600, color: 'var(--ov-text-muted)' }}>
          {t('scoreboard.phone.setsWon', { count: team.setsWon })}
        </span>}
        {captain && captainButton(team)}
      </div>
    )
    // sideways the score is beside the centre (scoreTile)
    const score = sideways ? null : scoreOf(team, 'clamp(40px, calc(12cqw * var(--cqf, 1)), 52px)')
    return (
      <div key={team.side} style={{ ...area(`score-${team.side}`), display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, padding: '6px 10px', minWidth: 0, borderRadius: 14, background: isServing ? p.tint : 'var(--ov-card)', border: '1px solid var(--ov-hairline)' }}>
        {team.side === 'left' ? <>{info}{score}</> : <>{score}{info}</>}
      </div>
    )
  }

  // ---- court --------------------------------------------------------------
  const courtHalf = (team) => {
    const bySide = Object.fromEntries((team.court || []).map(pl => [pl.position, pl]))
    const servesHere = serving === team.side
    const p = paint[team.side]
    const needsLineup = rally.status === 'idle' && rally.isFirstRally && !team.lineupSet
    // The libero's number in its own shirt colour, shaded where that colour
    // does not read on the court floor (a white or yellow libero shirt)
    const liberoInk = team.liberoPaint ? (teamTextPaint(team.liberoPaint.background, COURT_SURFACE)?.color || p.courtInk) : p.courtInk
    return (
      <div
        key={team.side}
        data-testid={`phone-court-${team.side}`}
        style={{
          position: 'relative',
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          gridTemplateRows: 'repeat(3, minmax(0, 1fr))',
          gap: 2,
          // (sideways more on the outside: the ball beside a ringed server)
          padding: sideways
            ? (team.side === 'left' ? '2px 4px 2px 14px' : '2px 14px 2px 4px')
            : (team.side === 'left' ? '6px 12px 6px 8px' : '6px 8px 6px 12px'),
          borderRight: team.side === 'left' ? '4px solid var(--ov-text)' : undefined
        }}
      >
        {COURT_CELLS[team.side].map(position => {
          const pl = bySide[position]
          const number = pl && pl.number !== '' && pl.number !== undefined && pl.number !== null ? pl.number : null
          const hasBall = servesHere && position === 'I'
          // Marks as on the paper sheet: the captain's number circled (team
          // captain, or the acting game captain: a thin ring in the number's
          // colour, sized to it); small beside the number, the libero's L at
          // its top left and, at its foot bottom right, the number of the
          // player a substitute or the libero came in for. The ball hangs
          // halfway up on the outer side, level with the top of the number
          // when a mark sits under it there; the marks and the ball stand off
          // further round a ring.
          const isLibero = number !== null && !!pl?.isLibero
          const captain = number !== null && !!pl?.isCaptain
          const replaced = number !== null && hasValue(pl?.replaced) ? String(pl.replaced) : null
          const marks = [
            captain && t('scoreboard.phone.markCaptain', 'captain'),
            isLibero && t('scoreboard.phone.markLibero', 'libero'),
            replaced && t('scoreboard.phone.markReplaced', { number: replaced, defaultValue: 'in for {{number}}' })
          ].filter(Boolean)
          const markUnderBall = team.side === 'right' && !!replaced
          // room for the ring between the number and what hangs beside it:
          // CAPTAIN_RING_PAD round two digits, more round one (the ring stays
          // a circle, wider than the digit; a digit is about 0.6em)
          const beside = captain ? Math.max(CAPTAIN_RING_PAD, Math.ceil((CAPTAIN_RING_SIZE - 0.6 * 28 * String(number).length) / 2)) + 1 : 1
          const label = number !== null ? [t('scoreboard.phone.courtPlayer', { number, team: team.label }), ...marks].join(', ') : undefined
          return (
            <button
              key={position}
              type="button"
              data-court-cell={position}
              aria-label={label}
              disabled={number === null}
              onClick={(e) => number !== null && actions.playerClick(team.teamKey, position, number, e)}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: 0, minHeight: 0, background: 'transparent', borderRadius: 8, cursor: number !== null ? 'pointer' : 'default' }}
            >
              {/* The ball and the marks hang outside the number, so every number keeps its place */}
              <span data-testid={isLibero ? `phone-libero-${team.side}` : undefined} style={{ position: 'relative', fontSize: 28, lineHeight: 1, fontWeight: 800, color: isLibero ? liberoInk : p.courtInk, fontVariantNumeric: 'tabular-nums' }}>
                {number ?? '–'}
                {captain && <span aria-hidden="true" data-testid="phone-mark-captain" style={{ ...captainRing, borderColor: isLibero ? liberoInk : p.courtInk }} />}
                {isLibero && <span aria-hidden="true" data-testid="phone-mark-libero" style={{ ...courtMark, bottom: undefined, top: -3, right: '100%', marginRight: beside, color: liberoInk }}>L</span>}
                {replaced && <span aria-hidden="true" data-testid="phone-mark-replaced" style={{ ...courtMark, left: '100%', marginLeft: beside, color: 'var(--ov-text-secondary)' }}>{replaced}</span>}
                {hasBall && (
                  <img src={ballImage} data-testid="phone-serve-ball" alt={t('scoreboard.labels.serveLabel')} style={{ position: 'absolute', ...(markUnderBall ? { top: 0 } : { top: '50%', transform: 'translateY(-50%)' }), ...(team.side === 'left' ? { right: '100%', marginRight: beside + 4 } : { left: '100%', marginLeft: beside + 4 }), width: 16, height: 16, maxWidth: 'none' }} />
                )}
              </span>
            </button>
          )
        })}
        {needsLineup && (
          <button
            type="button"
            onClick={() => actions.openLineup(team.side)}
            style={{ position: 'absolute', inset: 6, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 2, borderRadius: 12, background: 'var(--ov-success)', color: '#ffffff', fontSize: 18, fontWeight: 800 }}
          >
            <span>{t('scoreboard.lineup', 'Line-up')}</span>
            <span style={{ fontSize: 12, fontWeight: 600 }}>{team.lineupOptional ? t('scoreboard.phone.lineupOptional', { team: teamTitle(team) }) : teamTitle(team)}</span>
          </button>
        )}
        {team.lineupChangeable && (
          <button type="button" onClick={() => actions.openLineup(team.side)} data-testid={`change-lineup-${team.side}`}
            aria-label={`${t('scoreboard.changeLineup', 'Change line-up')}: ${teamTitle(team)}`}
            style={{ position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%, -50%)', width: 32, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, borderRadius: 10, background: '#ffffff', border: '1px solid var(--ov-hairline-strong)', color: '#292524' }}>
            <Pencil size={16} aria-hidden="true" />
          </button>
        )}
        {lineupHidden(team) && (
          <LineupSetOverlay
            side={team.side}
            onPeek={(on) => setPeekLineup(on ? team.side : null)}
            onChange={idle ? () => actions.openLineup(team.side) : null}
          />
        )}
      </div>
    )
  }

  // ---- team actions -------------------------------------------------------
  // As the desktop counters: open between rallies, also while a time-out or
  // the interval runs (a consecutive time-out, a substitution right after a
  // time-out), and also with all used (the count reads red): a further
  // request only shows that both are used (FIVB 15.11.1.4): the scoreboard's
  // handler records nothing (an improper request only when the referee says so)
  const toDisabled = (team) => !idle || !!team.blocked?.timeout
  // closed while the team's line-up is still hidden (the picker shows its court)
  const subDisabled = (team) => !idle || !team.lineupSet || !!team.blocked?.substitution || lineupHiddenUntilBoth({
    setStarted: !rally.isFirstRally,
    ownEntered: !!team.lineupSet,
    otherEntered: !!(team.side === 'left' ? right : left)?.lineupSet
  })
  // Only the count taken, as the desktop counters: red once the last one is
  // taken, amber at the substitution before the last (the 5th of 6)
  const countState = (taken, max, { warnBefore = false } = {}) => {
    if (taken >= max) return 'max'
    if (warnBefore && max > 1 && taken === max - 1) return 'warn'
    return null
  }
  const COUNT_INK = { max: 'var(--ov-danger-text)', warn: 'var(--ov-warning-ink)' }
  const counter = (team, { label, value, state = null, disabled, onClick, testId }) => {
    const p = paint[team.side]
    return (
      <button
        type="button"
        data-testid={testId}
        onClick={onClick}
        disabled={disabled}
        style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 2, minHeight: sideways ? 44 : PHONE_COUNTER_HEIGHT_PX, minWidth: 0,
          // 6px above and below: at Android's larger text (1.3) the label
          // touched the top border with none; at 1.0 the content (37px)
          // still fits the 56px, so the tiles only grow at large text
          padding: sideways ? '2px 4px' : '6px 4px',
          borderRadius: 14,
          border: `2px solid ${disabled ? 'var(--ov-hairline-strong)' : p.ink}`,
          background: disabled ? 'var(--ov-sunken-strong)' : p.soft,
          color: disabled ? 'var(--ov-text-faint)' : 'var(--ov-text)',
          cursor: disabled ? 'default' : 'pointer'
        }}
      >
        {/* One line, small beside the count (it was 11px: the owner,
            2026-10-21); a label longer than the button ("TEMPS MORT") goes
            on two lines rather than out of it */}
        <span style={{ maxWidth: '100%', fontSize: 9, lineHeight: 1.15, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', textAlign: 'center', textWrap: 'balance', overflowWrap: 'anywhere', color: disabled ? 'var(--ov-text-faint)' : p.ink }}>{label}</span>
        <span data-count-state={state || undefined} style={{ fontSize: 22, lineHeight: 1, fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: state ? COUNT_INK[state] : undefined }}>{value}</span>
      </button>
    )
  }
  const teamActions = (team) => (
    <div key={team.side} style={{ ...area(`counters-${team.side}`), display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
      {counter(team, { label: t('scoreboard.phone.timeOut'), value: team.timeouts, state: countState(team.timeouts, limits.timeouts), disabled: toDisabled(team), onClick: () => actions.timeout(team.side), testId: `phone-timeout-${team.side}` })}
      {/* SUB: the substitution picker (the tablet's dialog, owner 23.11.2026);
          at 6 of 6 it says so and keeps "Injury / exceptional" */}
      {counter(team, { label: t('scoreboard.labels.sub'), value: team.subs, state: countState(team.subsRegular ?? team.subs, limits.subs, { warnBefore: true }), disabled: subDisabled(team), onClick: () => setSheet({ kind: 'sub', side: team.side }), testId: `phone-sub-${team.side}` })}
    </div>
  )

  // ---- centre: point buttons, start rally, countdowns, set-5 setup ---------
  const bigButton = { width: '100%', minHeight: 52, borderRadius: 14, fontSize: 16, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }
  const darkButton = { ...bigButton, background: 'var(--ov-selected)', color: 'var(--ov-on-dark)' }
  const outlineButton = { ...bigButton, background: 'var(--ov-card)', color: 'var(--ov-text)', border: '1px solid var(--ov-hairline-strong)' }
  const countdown = ({ countdown: value, countdownText, total }, warnAt, size = 48) => (
    <>
      <div data-testid="phone-countdown" style={{ flex: 'none', fontSize: size, lineHeight: 1, fontWeight: 800, fontFamily: scoreFont, fontVariantNumeric: 'tabular-nums', color: value <= warnAt ? 'var(--danger)' : 'var(--ov-text)' }}>{countdownText ?? value}</div>
      <div style={{ ...(sideways ? { flex: '1 1 0px' } : { flex: 'none', width: '70%' }), height: 6, borderRadius: 3, overflow: 'hidden', background: 'var(--ov-hairline)' }}>
        <div style={{ width: `${total > 0 ? Math.max(0, Math.min(1, value / total)) * 100 : 0}%`, height: '100%', marginLeft: 'auto', borderRadius: 3, background: value <= warnAt ? 'var(--danger)' : 'var(--accent)', transition: 'width 1s linear' }} />
      </div>
    </>
  )
  // The interval's countdown (and the deciding set's): with its clock it
  // ticks by itself (CountdownSeconds), as the time-out's below; the
  // Scoreboard no longer renders each second of it
  const breakCountdown = (c, warnAt, size) => (c.clock
    ? <CountdownSeconds clock={c.clock} fallback={c.countdown}>{(seconds) => countdown({ ...c, countdown: seconds, countdownText: c.textOf ? c.textOf(seconds) : String(seconds) }, warnAt, size)}</CountdownSeconds>
    : countdown(c, warnAt, size))
  let overlay = null
  // The time-out, the interval and the deciding set's setup are each about
  // 131px high, under the point buttons of a 375x740 view (158px), so they
  // never make the view scroll where the point buttons are square; on a
  // shorter screen their row grows to them (the view scrolls) rather than
  // them running over the rest. At 154px, and 172px when "Time-out: <long
  // team name>" took two lines, they scrolled on a 375x740 phone (2026-10-20).
  // Sideways there is width and no height: title, countdown and button in one line.
  const countdownCard = { display: 'flex', flexDirection: sideways ? 'row' : 'column', alignItems: 'center', justifyContent: 'center', gap: sideways ? 12 : 4, flex: 1, minWidth: 0, padding: sideways ? '4px 12px' : 8, boxSizing: 'border-box', borderRadius: 16, background: 'var(--ov-card)', border: '1px solid var(--ov-hairline)' }
  const cardButton = { ...outlineButton, minHeight: 40, width: 'auto', ...(sideways ? { flex: 'none', padding: '0 14px', fontSize: 15 } : { padding: '0 24px' }) }
  // One line, cut short: a second line pushed the card past the point buttons
  const cardTitle = { ...(sideways ? { flex: '0 1 auto', minWidth: 0 } : null), maxWidth: sideways ? '35%' : '100%', fontSize: 14, lineHeight: 1.2, fontWeight: 700, color: 'var(--ov-text-secondary)', textAlign: 'center', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }
  if (centre?.kind === 'timeout') {
    overlay = (
      <div style={countdownCard}>
        {/* "TO A": the full name is in the team's card */}
        <div style={cardTitle} title={t('scoreboard.phone.timeoutRunning', { team: centre.teamName })}>{t('scoreboard.phone.timeOut')} {[left, right].find(team => team.teamKey === centre.teamKey)?.label}</div>
        {centre.clock
          ? <CountdownSeconds clock={centre.clock} fallback={centre.countdown}>{(seconds) => countdown({ ...centre, countdown: seconds, countdownText: String(seconds) }, 10, 38)}</CountdownSeconds>
          : countdown(centre, 10, 38)}
        <button type="button" style={cardButton} onClick={() => actions.stopTimeout()}>{t('scoreboard.buttons.stopTimeout')}</button>
      </div>
    )
  } else if (centre?.kind === 'set5') {
    // The two switches side by side, as the two point buttons they stand for
    const switchButton = { ...darkButton, minHeight: 44, padding: '2px 6px', fontSize: 14, lineHeight: 1.15, textAlign: 'center', gap: 6 }
    overlay = (
      <div style={{ display: 'flex', flexDirection: sideways ? 'row' : 'column', alignItems: sideways ? 'center' : undefined, justifyContent: 'center', gap: 8, flex: 1 }}>
        <div style={{ ...(sideways ? { flex: '2 1 0px' } : null), display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
          <button type="button" style={switchButton} onClick={() => actions.set5SwitchSides()}>{!sideways && <span aria-hidden="true">⇄</span>}{t('scoreboard.buttons.switchSides')}</button>
          <button type="button" style={switchButton} onClick={() => actions.set5SwitchServe()}>{t('scoreboard.buttons.switchServe')}</button>
        </div>
        <button type="button" style={{ ...bigButton, ...(sideways ? { flex: '1.5 1 0px', width: 'auto', padding: '0 8px', lineHeight: 1.15, textAlign: 'center' } : null), background: 'var(--ov-success)', color: '#ffffff' }} onClick={() => actions.set5Confirm()}>{centre.confirmLabel}</button>
        {typeof centre.countdown === 'number' && (
          <div style={{ ...(sideways ? { flex: '1 1 0px' } : null), display: 'flex', flexDirection: sideways ? 'row' : 'column', alignItems: 'center', gap: sideways ? 8 : 4 }}>{breakCountdown(centre, 30, 32)}</div>
        )}
      </div>
    )
  } else if (centre?.kind === 'interval') {
    overlay = (
      <div role="group" aria-label={t('scoreboard.phone.interval')} style={countdownCard}>
        {breakCountdown(centre, 30, 38)}
        <button type="button" style={cardButton} onClick={() => actions.endInterval()}>{t('scoreboard.buttons.endSetInterval')}</button>
      </div>
    )
  } else if (!pointsOnScreen) {
    overlay = (
      <button
        type="button"
        data-help-id="scoreboard-start-rally"
        disabled={rally.startDisabled}
        // The click event in for the double-tap guard (useRallyTapGuard); the
        // screen's handler still asks first when a point was just awarded
        // (accidental rally start check), as the desktop does
        onClick={(e) => actions.startRally(e)}
        style={{ ...bigButton, flex: 1, fontSize: 24, fontWeight: 800, borderRadius: 16, background: rally.startDisabled ? 'var(--ov-sunken-strong)' : 'var(--ov-selected)', color: rally.startDisabled ? 'var(--ov-text-faint)' : 'var(--ov-on-dark)' }}
      >
        {rally.isFirstRally ? t('scoreboard.buttons.startSet') : t('scoreboard.buttons.startRally')}
      </button>
    )
  }
  // The point buttons: squares as wide as their column (.phone-square in
  // styles.css). On a screen too short for the whole layout (a browser's
  // address and tool bars, the Android app's system bars) they get lower,
  // not narrower, then the court gets lower, so they and the action grid stay
  // on screen without scrolling; the root is the size container that
  // measures what is left (phoneLayout.js has the heights).
  // Sideways they are wide, as high as their row.
  const squareClass = sideways ? undefined : 'phone-square'
  const squareSize = (side) => (sideways ? { minHeight: PHONE_SQUARE_MIN_PX, gridRow: 1, gridColumn: side === 'left' ? '1 / 3' : '3 / 5' } : null)
  // Sideways the score stands left and right of Start rally (and of a
  // countdown); in a rally at the same place on the point buttons, which reach
  // the screen's edges under it (no pointer events)
  const pointsShown = pointsOnScreen && !centre
  const scoreTile = (team) => (
    <div
      key={`score-${team.side}`}
      style={{
        gridRow: 1, gridColumn: team.side === 'left' ? 1 : 4, zIndex: 1, pointerEvents: 'none', boxSizing: 'border-box', minHeight: PHONE_SQUARE_MIN_PX,
        display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 16, border: '1px solid',
        ...(pointsShown
          ? { borderColor: 'transparent', color: paint[team.side].fill.color }
          : { borderColor: 'var(--ov-hairline)', background: serving === team.side ? paint[team.side].tint : 'var(--ov-card)' })
      }}
    >
      {scoreOf(team, 'clamp(44px, 16cqh, 60px)')}
    </div>
  )
  const pointLabel = (team) => t('scoreboard.buttons.pointTeam', { team: team.label })
  // Continuous play: held about 2 s, its fill and "Hold" in the square
  const holdPointButton = (team) => (
    <HoldToConfirmButton
      key={team.side}
      data-help-id={`scoreboard-point-${team.side}`}
      className={sideways ? 'hold-hint' : `${squareClass} hold-hint`}
      label={pointLabel(team)}
      caption={t('scoreboard.holdCaption')}
      ariaLabel={t('scoreboard.holdPointLabel', { point: pointLabel(team), seconds: rally.holdSeconds ?? 2 })}
      onConfirm={() => actions.holdPoint?.(team.side)}
      onShortPress={() => actions.pointHeldTooShort?.()}
      apiRef={actions.pointHoldRef?.(team.side) ?? null}
      style={{ minWidth: 0, ...squareSize(team.side), borderRadius: 16, display: 'flex', alignItems: 'center', justifyContent: 'center', ...paint[team.side].fill }}
      contentStyle={{ fontSize: 24, fontWeight: 800, lineHeight: 1.1 }}
    />
  )
  const pointButton = (team) => continuous ? holdPointButton(team) : (
    <button
      key={team.side}
      type="button"
      data-help-id={`scoreboard-point-${team.side}`}
      aria-label={t('scoreboard.buttons.pointTeam', { team: team.label })}
      onClick={(e) => actions.point(team.side, e)}
      className={squareClass}
      style={{ minWidth: 0, ...squareSize(team.side), borderRadius: 16, display: 'flex', alignItems: 'center', justifyContent: 'center', ...paint[team.side].fill }}
    >
      {/* "Point A", no "+1": a point is always one */}
      <span aria-hidden="true" style={{ fontSize: 24, fontWeight: 800, lineHeight: 1.1 }}>{t('scoreboard.buttons.pointTeam', { team: team.label })}</span>
    </button>
  )

  // ---- the other actions --------------------------------------------------
  const gridButton = (key, label, onClick, { disabled = false, span = 1, muted = false, small = false } = {}) => (
    <button
      key={key}
      type="button"
      data-testid={`phone-action-${key}`}
      onClick={onClick}
      disabled={disabled}
      style={{
        height: 44, minWidth: 0, padding: sideways ? '0 1px' : '0 4px', gridColumn: span > 1 ? `span ${span}` : undefined,
        borderRadius: 12, border: '1px solid var(--ov-hairline-strong)',
        background: disabled ? 'var(--ov-sunken-strong)' : muted ? 'var(--ov-sunken)' : 'var(--ov-card)',
        color: disabled ? 'var(--ov-text-faint)' : 'var(--ov-text)',
        // Long words break only at their soft hyphens (Score-sheet, Wieder-holen),
        // not anywhere mid-word; overflowWrap is the last resort
        fontSize: small ? 10.5 : 12, lineHeight: 1.15, fontWeight: 600, overflow: 'hidden', overflowWrap: 'anywhere', hyphens: 'manual'
      }}
    >
      {label}
    </button>
  )

  const signaturesMissing = left.signaturesMissing?.length > 0 || right.signaturesMissing?.length > 0
  const gameCaptains = !!(left.gameCaptain || right.gameCaptain)
  const captainRow = gameCaptains && !sideways
  const requestBlock = idle && rally.requestBlockText
  // Sideways: the rows that are not always there, between the court and the point buttons
  const extraRows = [signaturesMissing && 'signatures', requestBlock && 'block'].filter(Boolean)
  // Never a scroll (owner 02.01.2027): what is taller than the screen (a
  // browser's bars, one more row) is drawn smaller, all of it, just enough to
  // fit: the root gets that much more room in its frame and is scaled back
  // into it (not CSS zoom: the browsers disagree on container units in it).
  // Measured when a row comes or goes and when the room changes, not on every
  // render.
  const rootRef = useRef(null)
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    const draw = (scale) => {
      root.style.width = root.style.height = `${100 / scale}%`
      root.style.transform = scale < 1 ? `scale(${scale})` : ''
    }
    const fit = () => {
      let scale = 1
      draw(scale)
      for (let i = 0; i < 8 && scale > PHONE_MIN_SCALE && root.scrollHeight > root.clientHeight; i++) {
        scale = Math.max(PHONE_MIN_SCALE, Math.floor(scale * root.clientHeight / root.scrollHeight * 1000) / 1000)
        draw(scale)
      }
      setRoom(`${root.clientWidth}x${root.clientHeight}`)
    }
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(fit)
    observer.observe(root.parentElement)
    return () => observer.disconnect()
  }, [sideways, extraRows.length, gameCaptains, centre?.kind, pointsShown])
  // Upright, the same rows' heights: the point buttons and the court give way to them
  const extraPx = (signaturesMissing ? 50 : 0) + (captainRow ? 40 : 0) + (requestBlock ? 24 : 0)
  const rootLayout = sideways
    ? {
        display: 'grid', columnGap: 8, rowGap: 6, padding: '0 10px 8px', boxSizing: 'border-box',
        gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 2fr) minmax(0, 1fr)',
        gridTemplateAreas: ['header header header', 'score-left court score-right', 'counters-left court counters-right', ...extraRows.map(r => `${r} ${r} ${r}`), 'points points points', 'more more more'].map(r => `"${r}"`).join(' '),
        gridTemplateRows: ['auto', 'minmax(min-content, 2fr)', 'minmax(min-content, 1fr)', ...extraRows.map(() => 'auto'), 'minmax(min-content, 2fr)', 'auto'].join(' ')
      }
    : { display: 'flex', flexDirection: 'column' }

  return (
    <>
    <div style={{ position: 'relative', flex: '1 1 auto', minHeight: 0, height: '100%', width: '100%', maxWidth: sideways ? 1000 : 600, margin: '0 auto', overflow: 'hidden' }}>
    <div
      ref={rootRef}
      className="ov-kit phone-scoreboard"
      data-sideways={sideways || undefined}
      data-testid="phone-scoreboard"
      style={{ ...rootLayout, position: 'absolute', top: 0, left: 0, height: '100%', width: '100%', transformOrigin: '0 0', containerType: 'size', '--phone-square-reserve': `${PHONE_SQUARE_RESERVE_PX + extraPx}px`, '--phone-square-min': `${PHONE_SQUARE_MIN_PX}px`, '--phone-court-min': `${PHONE_COURT_MIN_PX}px`, overflowY: 'auto', overflowX: 'hidden', background: 'var(--ov-page-top)', color: 'var(--ov-text)', fontFamily: 'var(--font-sans)' }}
    >
      {header}

      <section aria-label={t('scoreboard.phone.score')} style={perTeam({ flex: 'none', display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, padding: '10px 12px 6px' })}>
        {scoreCard(left)}
        {scoreCard(right)}
      </section>

      <section aria-label={t('scoreboard.phone.court')} style={sideways ? { gridArea: 'court', display: 'grid', minHeight: PHONE_COURT_SIDEWAYS_MIN_PX } : { flex: 'none', padding: '6px 12px 4px' }}>
        {/* 2:1, lower on a short screen (.phone-court in styles.css) */}
        <div className={sideways ? undefined : 'phone-court'} style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', borderRadius: 16, background: COURT_SURFACE, border: '2px solid var(--ov-hairline-strong)', overflow: 'hidden' }}>
          {courtHalf(left)}
          {courtHalf(right)}
        </div>
      </section>

      {/* A coach or captain has not signed yet: under its team's court half,
          until the match starts */}
      {signaturesMissing && (
        <section aria-label={t('roster.signatures')} style={{ ...area('signatures'), flex: 'none', display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10, padding: '4px 12px 0' }}>
          {[left, right].map(team => team.signaturesMissing?.length > 0 ? (
            <MissingSignatureButton
              key={team.side}
              testId={`phone-missing-signature-${team.side}`}
              roles={team.signaturesMissing}
              detail={teamTitle(team)}
              onClick={() => actions.openSignatures(team.side)}
              style={{ fontSize: 13 }}
            />
          ) : <div key={team.side} aria-hidden="true" />)}
        </section>
      )}

      {/* The Game captain button, as on the tablet: while a game captain is
          needed, or quiet with the kept player's number while "Keep as game
          captain" is on (where the scorer turns it off) */}
      {captainRow && (
        <section aria-label={t('scoreboard.captainOnCourt.selectTitle', 'Game captain')} style={{ flex: 'none', display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10, padding: '4px 12px 0' }}>
          {[left, right].map(team => team.gameCaptain ? (
            captainButton(team)
          ) : <div key={team.side} aria-hidden="true" />)}
        </section>
      )}

      {!sideways && recentBox}

      <section aria-label={t('scoreboard.phone.teamActions')} style={perTeam({ flex: 'none', display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10, padding: '0 12px 8px' })}>
        {teamActions(left)}
        {teamActions(right)}
        {/* Why the time-outs / substitutions are closed: the set interval (a replay pending has no line) */}
        {requestBlock && (
          <p data-testid="phone-request-block" style={{ ...(sideways ? { gridArea: 'block', margin: 0 } : { gridColumn: '1 / -1', margin: '-2px 0 0' }), fontSize: 12, lineHeight: '15px', color: 'var(--ov-text-secondary)', textAlign: 'center' }}>
            {rally.requestBlockText}
          </p>
        )}
      </section>

      <section aria-label={t('scoreboard.phone.pointButtons')} style={{ ...area('points'), flex: 'none', position: 'relative', display: 'grid', gridTemplateColumns: sideways ? `${SCORE_TILE_PX}px minmax(0, 1fr) minmax(0, 1fr) ${SCORE_TILE_PX}px` : 'repeat(2, minmax(0, 1fr))', gap: 10, padding: sideways ? 0 : '0 12px 8px' }}>
        <RallyTapNotice id={rally.tapNotice} message={rally.tapNoticeText} />
        {sideways && <>{scoreTile(left)}{scoreTile(right)}</>}
        {pointsShown ? (
          <>{pointButton(left)}{pointButton(right)}</>
        ) : (
          <>
            {/* Two square slots keep the height of the point buttons; the
                centre shares their row, in the flow: on a short screen, where
                the point buttons are low, the row grows to the centre's
                height (the view scrolls) rather than a countdown or the
                deciding set's setup running over the actions */}
            {!sideways && <>
              <div aria-hidden="true" className={squareClass} style={{ gridRow: 1, gridColumn: 1 }} />
              <div aria-hidden="true" className={squareClass} style={{ gridRow: 1, gridColumn: 2 }} />
            </>}
            <div data-testid="phone-centre" style={{ gridRow: 1, gridColumn: sideways ? '2 / 4' : '1 / -1', minWidth: 0, display: 'flex', flexDirection: 'column' }}>{overlay}</div>
          </>
        )}
      </section>

      <section aria-label={t('scoreboard.phone.moreActions')} style={{ ...area('more'), flex: 'none', display: 'grid', gridTemplateColumns: `repeat(${sideways ? 7 : 4}, minmax(0, 1fr))`, gap: 6, padding: sideways ? 0 : '0 12px 14px' }}>
        {gridButton('libero', t('scoreboard.phone.libero'), () => setSheet({ kind: 'libero' }), { disabled: !idle || rally.isRallyReplayed })}
        {gridButton('sanction', t('scoreboard.sanction'), () => setSheet({ kind: 'sanction' }), { disabled: rally.status !== 'idle' })}
        {/* Continuous play: one cell for the two, from the set's start (the
            Scoreboard's handleReplay picks the dialog); not during a time-out */}
        {continuous
          ? gridButton('decision-replay', t('scoreboard.phone.decisionReplay'), () => actions.replay(), { disabled: rally.isFirstRally || centre?.kind === 'timeout', span: 2, small: true })
          : <>
            {gridButton('replay', t('scoreboard.phone.replay'), () => actions.replay(), { disabled: !inPlay })}
            {/* the last point, also when time-outs / substitutions followed it
                (the Scoreboard takes them back with the decision change, row 19);
                not while a time-out runs, as the tablet hides it then */}
            {gridButton('decision', t('scoreboard.phone.decision'), () => actions.replay(), { disabled: !(rally.status === 'idle' && (rally.canChangeDecision ?? rally.canReplayRally)) || centre?.kind === 'timeout', small: true })}
          </>}
        {gridButton('rosters', t('scoreboard.rosters'), () => actions.rosters(), { muted: true })}
        {gridButton('scoresheet', t('scoreboard.phone.scoresheet'), () => actions.scoresheet(), { muted: true })}
        {gridButton('remarks', t('scoreboard.phone.remarks'), () => actions.remarks(), { muted: true, span: sideways ? 1 : 2 })}
      </section>
    </div>
    </div>
    {/* outside the scaled root: they cover the whole screen */}
    <div className="ov-kit" style={{ display: 'contents', color: 'var(--ov-text)', fontFamily: 'var(--font-sans)' }}>
      {sheet?.kind === 'sub' && (
        <ActionSheet open onClose={() => setSheet(null)} title={t('scoreboard.phone.subTitle', { team: teamTitle(teams[sheet.side]) })} closeLabel={t('common.close')} railOffset={false}>
          <div data-testid="phone-sub-sheet" style={{ padding: '4px 8px 8px' }}>
            <SubstitutionPicker {...actions.substitutionPicker(sheet.side, () => setSheet(null))} />
          </div>
        </ActionSheet>
      )}
      {sheet?.kind === 'sanction' && (
        <ActionSheet open onClose={() => setSheet(null)} title={t('scoreboard.sanction')} closeLabel={t('common.close')} railOffset={false}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10, padding: '4px 8px 8px' }}>
            {[left, right].map(team => (
              <SanctionColumn key={team.side} team={team} ink={paint[team.side].ink} title={teamTitle(team)} actions={actions} onDone={() => setSheet(null)} />
            ))}
          </div>
        </ActionSheet>
      )}
      {sheet?.kind === 'libero' && (
        <ActionSheet open onClose={() => setSheet(null)} title={t('scoreboard.phone.libero')} closeLabel={t('common.close')} railOffset={false}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10, padding: '4px 8px 8px' }}>
            {[left, right].map(team => (
              <LiberoColumn key={team.side} team={team} ink={paint[team.side].ink} title={teamTitle(team)} actions={actions} onDone={() => setSheet(null)} />
            ))}
          </div>
        </ActionSheet>
      )}
    </div>
    </>
  )
}

function NoActions() {
  const { t } = useTranslation()
  return <span style={{ fontSize: 12, color: 'var(--ov-text-muted)' }}>{t('scoreboard.phone.noActions')}</span>
}

// The time first, small and muted, so the action's text keeps the line
function ActionLine({ action, first, size = 12 }) {
  return (
    <span title={action.time ? `${action.time} ${action.text}` : action.text} style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0, fontSize: size, lineHeight: `${size + 3}px`, color: first ? 'var(--ov-text)' : 'var(--ov-text-muted)', fontWeight: first ? 700 : 500 }}>
      {action.time && <span data-testid="phone-recent-time" style={{ flex: 'none', fontSize: 10, fontWeight: 600, color: 'var(--ov-text-muted)', fontVariantNumeric: 'tabular-nums' }}>{action.time}</span>}
      <span style={{ minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{action.text}</span>
    </span>
  )
}

/**
 * The sideways header's middle: the last action only, and under it the
 * connection when it is lost (App shows no notice above the scoreboard then:
 * the height is the court's). From the context, so that a lost connection
 * does not render the Scoreboard again.
 */
function LastAction({ action }) {
  const { t } = useTranslation()
  const connectionLost = useContext(ConnectionLostContext)
  return (
    <section aria-label={t('scoreboard.phone.recentActions')} data-testid="phone-recent" style={{ flex: '1 1 0px', minWidth: 0, height: 42, padding: '0 10px', boxSizing: 'border-box', overflow: 'hidden', borderRadius: 10, border: `1px solid ${connectionLost ? '#fcd34d' : 'transparent'}`, background: connectionLost ? '#fffbeb' : 'var(--ov-sunken-strong)', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 2 }}>
      {action ? <ActionLine action={action} first size={14} /> : <NoActions />}
      {connectionLost && (
        <span role="status" data-testid="phone-connection-lost" style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, fontSize: 12, lineHeight: '15px', fontWeight: 600, color: '#92400e' }}>
          <WifiOff size={13} aria-hidden="true" style={{ flex: 'none' }} />
          <span style={{ minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t('scoreboard.phone.connectionLost')}</span>
        </span>
      )}
    </section>
  )
}

function IconSquare({ label, onClick, disabled = false, flash = false, testId, children }) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      style={{ flex: 'none', width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 12, border: '1px solid var(--ov-hairline-strong)', background: 'var(--ov-card)', color: disabled ? 'var(--ov-text-faint)' : 'var(--ov-text)', cursor: disabled ? 'default' : 'pointer', ...(flash ? { background: 'var(--ov-success)', borderColor: 'transparent', color: '#ffffff', animation: 'lineupFlash 1.6s ease-in-out infinite' } : null) }}
    >
      {children}
    </button>
  )
}

// A 44px number chip of the pickers
function Chip({ children, onClick, disabled = false, tone = 'plain', label, testId }) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      style={{
        minHeight: 44, minWidth: 0, padding: '0 6px', borderRadius: 10,
        border: '1px solid var(--ov-hairline-strong)',
        background: disabled ? 'var(--ov-sunken-strong)' : tone === 'soft' ? 'var(--ov-sunken)' : 'var(--ov-card)',
        color: disabled ? 'var(--ov-text-faint)' : 'var(--ov-text)',
        fontSize: 15, fontWeight: 700, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
      }}
    >
      {children}
    </button>
  )
}

const chipGrid = { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }

/** Not smaller than this (a keyboard over half the screen): then it scrolls. */
const PHONE_MIN_SCALE = 0.6

/** The sideways scores' width: two digits. */
const SCORE_TILE_PX = 92

/** Time-outs and substitutions per set (FIVB 15.1, 15.6) unless the Scoreboard says otherwise. */
const DEFAULT_LIMITS = { timeouts: 2, subs: 6 }

const hasValue = (v) => v !== undefined && v !== null && v !== ''

// The captain's ring round the number on the court: a thin circle in the
// number's colour (borderColor, set where it is drawn), as wide as the number plus CAPTAIN_RING_PAD
// each side and never narrower than it is high, so a 1-digit number gets a
// circle and a 2-digit one a short oval
const CAPTAIN_RING_PAD = 9
const CAPTAIN_RING_SIZE = 44
const captainRing = captainRingStyle({ size: CAPTAIN_RING_SIZE, pad: CAPTAIN_RING_PAD })

// A court mark (the replaced player's number at the number's foot, the
// libero's L at its top, set where it is drawn): small
const courtMark = { position: 'absolute', bottom: -3, fontSize: 10, lineHeight: 1, fontWeight: 800, letterSpacing: 0, whiteSpace: 'nowrap', pointerEvents: 'none' }

const sheetNote = { margin: 0, fontSize: 13, color: 'var(--ov-text-secondary)' }
const sheetHead = (ink) => ({ margin: 0, fontSize: 13, fontWeight: 800, color: ink, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' })
const wideButton = { minHeight: 44, width: '100%', padding: '0 8px', borderRadius: 10, border: '1px solid var(--ov-hairline-strong)', background: 'var(--ov-card)', color: 'var(--ov-text)', fontSize: 13, fontWeight: 600, textAlign: 'center' }

/**
 * One team's sanctions: the team ones of the side column (improper request,
 * delay warning, then delay penalty), and every player and official, each
 * opening the Scoreboard's own sanction menu.
 */
function SanctionColumn({ team, ink, title, actions, onDone }) {
  const { t } = useTranslation()
  const person = (spec) => (e) => { onDone(); actions.sanctionPerson({ team: team.teamKey, side: team.side, ...spec }, e) }
  const court = (team.court || []).filter(pl => pl.number !== '' && pl.number !== null && pl.number !== undefined && !pl.isLibero)
  const liberos = team.liberos || []
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
      <p style={sheetHead(ink)}>{title}</p>
      {!team.improperRequestDone && (
        <button type="button" style={wideButton} onClick={() => { onDone(); actions.improperRequest(team.side) }}>{t('scoreboard.sanctions.improperRequest')}</button>
      )}
      {!team.delayWarned ? (
        <button type="button" style={{ ...wideButton, background: '#fef9c3' }} onClick={() => { onDone(); actions.delayWarning(team.side) }}>{t('scoreboard.sanctions.delayWarning')}</button>
      ) : (
        <button type="button" style={{ ...wideButton, background: '#fee2e2' }} onClick={() => { onDone(); actions.delayPenalty(team.side) }}>{t('scoreboard.sanctions.delayPenalty')}</button>
      )}
      {team.easy && (
        <>
          {/* Easy match: no bench or officials, the sanction goes to the team */}
          {/* a team warned once gets no warning button at all */}
          {!team.formalWarned && (
            <button type="button" data-testid={`phone-team-warning-${team.side}`} style={{ ...wideButton, background: '#fef9c3' }} onClick={() => { onDone(); actions.sanctionTeam(team.teamKey, 'warning') }}>{t('scoreboard.sanctions.warning')}</button>
          )}
          <button type="button" data-testid={`phone-team-penalty-${team.side}`} style={{ ...wideButton, background: '#fee2e2' }} onClick={() => { onDone(); actions.sanctionTeam(team.teamKey, 'penalty') }}>{t('scoreboard.sanctions.penalty')}</button>
        </>
      )}
      <p style={{ ...sheetNote, fontSize: 12, marginTop: 4 }}>{team.easy ? t('scoreboard.phone.sanctionOnePlayer') : t('scoreboard.phone.sanctionPeople')}</p>
      <div style={chipGrid}>
        {court.map(pl => (
          <Chip key={`c-${pl.number}`} onClick={person({ type: 'player', playerNumber: pl.number, position: pl.position })}>{pl.number}</Chip>
        ))}
        {liberos.map(l => (
          <Chip key={`l-${l.number}`} tone="soft" disabled={!!l.asOfficial} testId={`phone-sanction-libero-${team.side}-${l.number}`} onClick={person(l.onCourt ? { type: 'player', playerNumber: l.number, position: l.position } : { type: 'libero', playerNumber: l.number })}>{l.number}</Chip>
        ))}
        {/* a player on the bench as a team official (a playing coach): his
            sanction goes to the official */}
        {(team.benchPlayers || []).map(pl => (
          <Chip key={`b-${pl.number}`} tone="soft" disabled={!!pl.asOfficial} testId={`phone-sanction-bench-${team.side}-${pl.number}`} onClick={person({ type: 'bench', playerNumber: pl.number })}>{pl.number}</Chip>
        ))}
        {/* an official on court as a player (a playing coach): to his number */}
        {(team.officials || []).map(o => (
          <Chip key={`o-${o.role}`} tone="soft" label={o.role} disabled={hasValue(o.onCourtAs)} testId={`phone-sanction-official-${team.side}-${officialRoleShort(o.role)}`} onClick={person({ type: 'official', role: o.role })}>
            {/* the number he plays with under the role (beside it, "AC2 #1" was cut in a third of a phone) */}
            {hasValue(o.playsAs) ? (
              <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', lineHeight: 1.05 }}>
                <span>{officialRoleShort(o.role)}</span>
                <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--ov-text-muted)' }}>#{o.playsAs}</span>
              </span>
            ) : officialRoleShort(o.role)}
          </Chip>
        ))}
      </div>
      <PersonRoleNotes team={team} />
    </div>
  )
}

/**
 * Under the sanction picker: where each player who is also a team official
 * (a playing coach) is, so the greyed chip says why ("C · On court as #7",
 * "#7 · On the bench as C").
 */
function PersonRoleNotes({ team }) {
  const { t } = useTranslation()
  const lines = []
  for (const o of team.officials || []) {
    if (hasValue(o.onCourtAs)) lines.push({ key: `o-${o.role}`, text: `${officialRoleShort(o.role)} · ${t('scoreboard.playerOfficials.onCourtAs', { number: o.onCourtAs, defaultValue: 'On court as #{{number}}' })}` })
  }
  for (const p of [...(team.benchPlayers || []), ...(team.liberos || [])]) {
    if (p.asOfficial) lines.push({ key: `b-${p.number}`, text: `#${p.number} · ${t('scoreboard.playerOfficials.onBenchAs', { role: officialRoleShort(p.asOfficial), defaultValue: 'On the bench as {{role}}' })}` })
  }
  if (!lines.length) return null
  return (
    <div data-testid={`phone-person-roles-${team.side}`} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      {lines.map(l => <p key={l.key} style={{ ...sheetNote, fontSize: 12, margin: 0 }}>{l.text}</p>)}
    </div>
  )
}

/**
 * One team's liberos: one on court opens the court action menu (libero out,
 * exchange, unable to play), one on the bench the bench libero menu (libero
 * in), as tapping them on the desktop court and bench does.
 */
function LiberoColumn({ team, ink, title, actions, onDone }) {
  const { t } = useTranslation()
  const liberos = team.liberos || []
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
      <p style={sheetHead(ink)}>{title}</p>
      {liberos.length === 0 && <p style={sheetNote}>{t('scoreboard.phone.noLibero')}</p>}
      {liberos.map(l => (
        <button
          key={l.number}
          type="button"
          data-testid={`phone-libero-${team.side}-${l.number}`}
          data-libero-state={l.canReturn ? 'injured' : l.unable ? 'unable' : undefined}
          disabled={l.unable && !l.canReturn}
          style={{ ...wideButton, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, ...(l.unable && !l.canReturn ? { background: 'var(--ov-sunken-strong)', color: 'var(--ov-text-faint)' } : null) }}
          onClick={(e) => { onDone(); actions.liberoClick(team.teamKey, l, e) }}
        >
          <span style={{ fontSize: 15, fontWeight: 800 }}>{l.number}</span>
          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ov-text-muted)' }}>
            {/* a libero declared unable keeps libero 'unable' (re-designation) */}
            {l.libero === 'libero1' ? 'L1' : l.libero === 'libero2' ? 'L2' : l.libero === 'redesignated' ? 'LR' : l.libero === 'unable' ? t('scoreboard.reopenRoster.liberoUnable') : 'L'}
            {l.onCourt ? ` · ${t('scoreboard.phone.onCourt')}` : ''}
            {/* injured: a tap opens his menu, "Able to play again" */}
            {l.canReturn ? ` · ${t('scoreboard.phone.injured', 'injured')}` : ''}
          </span>
          {l.canReturn && <span aria-hidden="true" style={{ color: '#dc2626', fontWeight: 800 }}>✚</span>}
        </button>
      ))}
      {team.needsRedesignation && (
        <button type="button" style={{ ...wideButton, background: '#fee2e2', color: '#991b1b' }} onClick={() => { onDone(); actions.redesignateLibero(team.teamKey) }}>
          {t('scoreboard.phone.redesignate')}
        </button>
      )}
    </div>
  )
}
