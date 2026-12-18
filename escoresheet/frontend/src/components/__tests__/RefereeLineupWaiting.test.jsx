import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, act, waitFor, cleanup } from '@testing-library/react'

// T-2: the referee's court says what it waits for when a half has no line-up
// (after the coin toss, and in the set interval): one text across the court
// when neither team has one, else on the half without one.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key), i18n: { language: 'en', changeLanguage: () => {} } })
}))
vi.mock('../../i18n', () => ({ default: { language: 'en', changeLanguage: () => {} } }))
vi.mock('../../contexts/AlertContext', () => ({ useAlert: () => ({ showAlert: vi.fn() }) }))
vi.mock('../../hooks/useSyncQueue', async (importOriginal) => ({
  ...(await importOriginal()),
  useSyncQueue: () => ({ syncStatus: 'idle', retryErrors: vi.fn() }),
  useSyncQueueStats: () => ({})
}))
vi.mock('../../lib/supabaseClient', () => ({ supabase: null }))
vi.mock('../../lib/apiClient', async (importOriginal) => ({
  ...(await importOriginal()),
  apiFrom: () => { throw new Error('no cloud') }
}))
vi.mock('../../hooks/useScaledLayout', () => ({ useScaledLayout: () => ({ vmin: (v) => v * 10, scaleFactor: 1 }) }))
vi.mock('../WsDebugOverlay', () => ({ default: () => null }))

const relay = vi.hoisted(() => ({ subscriber: null }))
vi.mock('../../utils/serverDataSync', async (importOriginal) => ({
  ...(await importOriginal()),
  getMatchData: () => new Promise(() => {}),
  subscribeToMatchData: (_id, cb) => { relay.subscriber = cb; return () => { relay.subscriber = null } },
  listAvailableMatches: async () => ({ success: true, matches: [] }),
  getWebSocketStatus: () => 'connected',
  forceReconnect: vi.fn()
}))
vi.mock('../../hooks/useRealtimeConnection', async (importOriginal) => {
  const real = await importOriginal()
  return {
    ...real,
    useRealtimeConnection: ({ onData }) => {
      relay.onData = onData
      return { status: real.CONNECTION_STATUS.CONNECTED, activeConnection: 'websocket', error: null, lastUpdate: null, forceReconnect: vi.fn() }
    }
  }
})

globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }

const { default: Referee } = await import('../Referee')

function bundle(match, set, events = []) {
  return {
    success: true,
    match: { id: 'match_seed', status: 'live', bestOf: 5, coinTossTeamA: 'home', coinTossTeamB: 'away', firstServe: 'home', ...match },
    homeTeam: { name: 'Home VC', color: '#2563eb' },
    awayTeam: { name: 'Away VC', color: '#dc2626' },
    homePlayers: [1, 2, 3, 4, 5, 6].map(number => ({ number, firstName: 'H', lastName: `P${number}` })),
    awayPlayers: [11, 12, 13, 14, 15, 16].map(number => ({ number, firstName: 'A', lastName: `Q${number}` })),
    sets: [set],
    events,
    liveState: null
  }
}

const lineupEvent = (team, setIndex) => ({
  type: 'lineup', setIndex, ts: 1, seq: 1,
  payload: { team, lineup: { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 } }
})

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 200)) })
const set = (index, extra = {}) => ({ index, homePoints: 0, awayPoints: 0, finished: false, ...extra })

async function mount(data) {
  render(<Referee matchId="match_seed" onExit={() => {}} isMasterMode={false} />)
  await waitFor(() => expect(relay.onData || relay.subscriber).toBeTypeOf('function'))
  const push = relay.onData || relay.subscriber
  await act(async () => { push(data) })
  await settle()
  await waitFor(() => expect(document.body.textContent).toContain('Home VC'))
}

const count = (text) => document.body.textContent.split(text).length - 1

describe('Referee: the court says what it waits for', () => {
  beforeEach(() => { cleanup(); relay.subscriber = null; relay.onData = null })

  it('after the coin toss with no line-up: one text across the court', async () => {
    await mount(bundle({}, set(1)))
    expect(count('Waiting for the line-ups')).toBe(1)
    expect(count('Waiting for the line-up')).toBe(1)
  })

  it('in the set interval with no line-up: the same text', async () => {
    await mount(bundle({}, set(2, { finished: true, homePoints: 25, awayPoints: 20 })))
    expect(count('Waiting for the line-ups')).toBe(1)
  })

  it('one team\'s line-up in: the other half says it waits for its line-up', async () => {
    await mount(bundle({}, set(1), [lineupEvent('home', 1)]))
    expect(count('Waiting for the line-ups')).toBe(0)
    expect(count('Waiting for the line-up')).toBe(1)
  })

  it('both line-ups in: no waiting text', async () => {
    await mount(bundle({}, set(1), [lineupEvent('home', 1), lineupEvent('away', 1)]))
    expect(count('Waiting for the line-up')).toBe(0)
  })
})
