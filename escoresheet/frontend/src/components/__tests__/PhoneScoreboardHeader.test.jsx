// The phone layout's header (PhoneScoreboard): it names the match home – away
// and counts the sets in that order, whichever side each team plays on. With
// the home team on the right it read "VBC Klosterau – VBC Rebberg" for a Rebberg
// home match (owner, 23.10.2026); the score cards below still follow the court.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import '../../i18n'
import PhoneScoreboard from '../scoreboard/PhoneScoreboard.jsx'
import { ConnectionLostContext } from '../OfflineNotice.jsx'

afterEach(() => cleanup())

const team = (side, teamKey, name, setsWon) => ({
  side, teamKey, label: side === 'left' ? 'A' : 'B', name, shortName: name, color: side === 'left' ? '#dc2626' : '#2563eb',
  setsWon, points: 5, timeouts: 0, subs: 0, lineupSet: true, court: [], liberos: [], benchPlayers: [], officials: [],
  improperRequestDone: false, delayWarned: false, needsRedesignation: false
})
const base = {
  setNumber: 3, serving: 'left',
  rally: { status: 'idle', isFirstRally: false, startDisabled: false, canReplayRally: false, isRallyReplayed: false },
  centre: null, recent: [], canUndo: false, actions: new Proxy({}, { get: () => () => {} })
}

describe('PhoneScoreboard held sideways: the last action and the connection', () => {
  const teams = { left: team('left', 'home', 'VBC Rebberg', 2), right: team('right', 'away', 'VBC Klosterau', 0) }
  const recent = [{ id: 2, text: 'Point A', time: '20:05' }, { id: 1, text: 'Set start', time: '20:00' }]

  it('shows the last action only, upright all that fit', () => {
    const { rerender } = render(<PhoneScoreboard {...base} teams={teams} recent={recent} sideways />)
    expect(screen.getByTestId('phone-recent').textContent).toBe('20:05Point A')
    rerender(<PhoneScoreboard {...base} teams={teams} recent={recent} />)
    expect(screen.getByTestId('phone-recent').textContent).toBe('20:05Point A20:00Set start')
  })

  it('the scores stand beside Start rally and, in a rally, over the point buttons, one each', () => {
    const { rerender } = render(<PhoneScoreboard {...base} teams={teams} sideways />)
    for (const side of ['left', 'right']) {
      const tile = screen.getByTestId(`phone-score-${side}`).parentElement
      expect(tile.parentElement).toBe(screen.getByTestId('phone-centre').parentElement)
      expect(tile.style.pointerEvents).toBe('none')
    }
    rerender(<PhoneScoreboard {...base} teams={teams} sideways rally={{ ...base.rally, status: 'in_play' }} />)
    expect(screen.getByTestId('phone-score-left').parentElement.parentElement).toBe(screen.getByText('Point A').closest('section'))
  })

  it('says under it that the connection is lost', () => {
    const view = (lost) => <ConnectionLostContext.Provider value={lost}><PhoneScoreboard {...base} teams={teams} recent={recent} sideways /></ConnectionLostContext.Provider>
    const { rerender } = render(view(false))
    expect(screen.queryByTestId('phone-connection-lost')).toBeNull()
    rerender(view(true))
    expect(screen.getByRole('status').textContent).toBe('No connection, match saved')
  })
})

describe('PhoneScoreboard: never a scroll', () => {
  const teams = { left: team('left', 'home', 'VBC Rebberg', 2), right: team('right', 'away', 'VBC Klosterau', 0) }
  const sizes = (room, content) => {
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function () { return Math.floor(room * (parseFloat(this.style?.height) || 100) / 100) })
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(content)
  }
  afterEach(() => vi.restoreAllMocks())

  it.each([[264, 305, 'scale(0.865)'], [356, 356, ''], [100, 305, 'scale(0.6)']])('%i px of room for %i px: scale "%s"', (room, content, scale) => {
    sizes(room, content)
    render(<PhoneScoreboard {...base} teams={teams} sideways />)
    expect(screen.getByTestId('phone-scoreboard').style.transform).toBe(scale)
  })
})

describe('PhoneScoreboard: the full screen button of a phone browser', () => {
  // (the middle of the header opens the folded app header: MainHeader header-expand-target)
  it('is at the left, clear of the tap area in the middle', () => {
    const define = (object, key, value) => Object.defineProperty(object, key, { value, configurable: true })
    define(window.screen, 'width', 411); define(window.screen, 'height', 914); define(document, 'fullscreenEnabled', true)
    document.documentElement.requestFullscreen = () => Promise.reject(new TypeError('no tap'))
    try {
      render(<PhoneScoreboard {...base} teams={{ left: team('left', 'home', 'VBC Rebberg', 2), right: team('right', 'away', 'VBC Klosterau', 0) }} />)
      const button = screen.getByTestId('phone-fullscreen')
      expect(button.compareDocumentPosition(screen.getByTestId('phone-header-teams')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    } finally {
      delete window.screen.width; delete window.screen.height; delete document.fullscreenEnabled; delete document.documentElement.requestFullscreen
    }
  })
})

describe('PhoneScoreboard: the header keeps home – away', () => {
  it('home on the left: home – away', () => {
    render(<PhoneScoreboard {...base} teams={{ left: team('left', 'home', 'VBC Rebberg', 2), right: team('right', 'away', 'VBC Klosterau', 0) }} />)
    expect(screen.getByTestId('phone-header-teams').textContent).toBe('VBC Rebberg – VBC Klosterau')
    expect(screen.getByTestId('phone-header-sets').textContent).toBe('Set 3 · sets 2 : 0')
  })

  it('home on the right: still home – away, the sets too', () => {
    render(<PhoneScoreboard {...base} teams={{ left: team('left', 'away', 'VBC Klosterau', 0), right: team('right', 'home', 'VBC Rebberg', 2) }} />)
    expect(screen.getByTestId('phone-header-teams').textContent).toBe('VBC Rebberg – VBC Klosterau')
    expect(screen.getByTestId('phone-header-sets').textContent).toBe('Set 3 · sets 2 : 0')
    // the score cards stay on their court sides
    expect(screen.getByTestId('phone-score-left').parentElement.textContent).toContain('A · VBC Klosterau')
    expect(screen.getByTestId('phone-score-right').parentElement.textContent).toContain('B · VBC Rebberg')
  })
})
