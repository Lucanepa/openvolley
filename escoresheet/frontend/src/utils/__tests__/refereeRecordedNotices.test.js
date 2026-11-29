import { describe, it, expect } from 'vitest'
import { createRecordedNoticeTracker, describeNotice, noticeKeys, pauseKey } from '../refereeRecordedNotices.js'

const T0 = Date.parse('2026-11-09T18:00:00Z')
const ev = (seq, type, payload = {}, setIndex = 1) => ({ seq, type, setIndex, ts: new Date(T0 + seq * 1000).toISOString(), payload })
const point = (seq, team) => ev(seq, 'point', { team })
const base = [ev(1, 'lineup', { team: 'home' }), point(2, 'home'), point(3, 'away')]
const ctx = {
  match: { coinTossTeamA: 'home', bestOf: 5 },
  homeTeam: { name: 'VC Seehafen', color: '#ef4444' },
  awayTeam: { name: 'Volley Talberg', color: '#3b82f6' }
}

describe('noticeKeys', () => {
  it('keeps time-outs, substitutions and sanctions only', () => {
    const keys = noticeKeys([...base, ev(4, 'timeout', { team: 'home' }), ev(5, 'libero_entry', { team: 'home' }),
      ev(6, 'substitution', { team: 'away', playerIn: 12, playerOut: 7 }), ev(7, 'sanction', { team: 'home', type: 'warning', playerNumber: 8 })])
    expect([...keys.values()].map(e => e.type)).toEqual(['timeout', 'substitution', 'sanction'])
  })

  it('numbers equal events (legacy time-out counts carry no time)', () => {
    const keys = noticeKeys([{ type: 'timeout', payload: { team: 'home' } }, { type: 'timeout', payload: { team: 'home' } }])
    expect(keys.size).toBe(2)
  })
})

describe('createRecordedNoticeTracker', () => {
  it('announces nothing on the first list (opening or reloading the match)', () => {
    const tr = createRecordedNoticeTracker()
    expect(tr.update([...base, ev(4, 'timeout', { team: 'home' })], { scope: 'm|relay', setIndex: 1 }).added).toEqual([])
  })

  it('announces what is new, in recording order, all of it in one update', () => {
    const tr = createRecordedNoticeTracker()
    tr.update(base, { scope: 'm|relay', setIndex: 1 })
    const { added } = tr.update([...base,
      ev(5, 'sanction', { team: 'away', type: 'delay_warning' }),
      ev(4, 'timeout', { team: 'home' }),
      ev(6, 'substitution', { team: 'home', playerIn: 9, playerOut: 3, isExceptional: true })
    ], { scope: 'm|relay', setIndex: 1 })
    expect(added.map(a => a.event.type)).toEqual(['timeout', 'sanction', 'substitution'])
  })

  it('announces an event once, however often the list is loaded again', () => {
    const tr = createRecordedNoticeTracker()
    tr.update(base, { scope: 'm|relay', setIndex: 1 })
    const list = [...base, ev(4, 'timeout', { team: 'home' })]
    expect(tr.update(list, { scope: 'm|relay', setIndex: 1 }).added).toHaveLength(1)
    // the same list again, its times now epoch ms (another copy of the bundle)
    const again = list.map(e => ({ ...e, ts: Date.parse(e.ts) }))
    expect(tr.update(again, { scope: 'm|relay', setIndex: 1 }).added).toEqual([])
  })

  it('reports an undone event as removed', () => {
    const tr = createRecordedNoticeTracker()
    tr.update(base, { scope: 'm|relay', setIndex: 1 })
    const { added } = tr.update([...base, ev(4, 'timeout', { team: 'home' })], { scope: 'm|relay', setIndex: 1 })
    expect(tr.update(base, { scope: 'm|relay', setIndex: 1 }).removed).toEqual([added[0].key])
  })

  it('removes nothing when the set changed (a live-state row empties its time-outs)', () => {
    const tr = createRecordedNoticeTracker()
    tr.update([...base, ev(4, 'timeout', { team: 'home' })], { scope: 'm|live_state', setIndex: 1 })
    expect(tr.update(base, { scope: 'm|live_state', setIndex: 2 }).removed).toEqual([])
  })

  it('does not re-announce the match sanctions of a live-state row at a new set', () => {
    const tr = createRecordedNoticeTracker()
    const sanction = (set) => ({ type: 'sanction', setIndex: set, ts: T0, payload: { team: 'home', type: 'warning', playerNumber: 8 } })
    tr.update([...base, sanction(1)], { scope: 'm|live_state', setIndex: 1 })
    expect(tr.update([...base, sanction(2)], { scope: 'm|live_state', setIndex: 2 }).added).toEqual([])
  })

  it('starts a new baseline when the source changes, and skips an empty list', () => {
    const tr = createRecordedNoticeTracker()
    tr.update(base, { scope: 'm|relay', setIndex: 1 })
    expect(tr.update([], { scope: 'm|relay', setIndex: 1 }).added).toEqual([])
    expect(tr.update([...base, ev(4, 'timeout', { team: 'home' })], { scope: 'm|live_state', setIndex: 1 }).added).toEqual([])
  })
})

describe('describeNotice', () => {
  it('a time-out: the team, its set and the score with that team first', () => {
    const e = ev(4, 'timeout', { team: 'away' })
    const n = describeNotice('k', e, [...base, e], ctx)
    expect(n).toMatchObject({ kind: 'timeout', title: 'Time-out', detail: '', setLabel: 'Set 1', score: 'B 1:1 A', tone: 'timeout' })
    expect(n.team).toMatchObject({ name: 'Volley Talberg', letter: 'B' })
  })

  it('an exceptional substitution, from a relay event or a live-state one', () => {
    const relay = describeNotice('k', ev(4, 'substitution', { team: 'home', playerIn: 9, playerOut: 3, isExceptional: true }), base, ctx)
    expect(relay).toMatchObject({ title: 'Exceptional substitution', detail: '9\u00a0IN – 3\u00a0OUT', exceptional: true, tone: 'exceptional' })
    const row = describeNotice('k', { type: 'substitution', setIndex: 2, payload: { team: 'home', playerIn: 9, playerOut: 3, exceptional: true } }, [], { ...ctx, score: { home: 4, away: 2 } })
    expect(row).toMatchObject({ title: 'Exceptional substitution', setLabel: 'Set 2', score: 'A 4:2 B' })
  })

  it('a penalty: the card and who got it', () => {
    const n = describeNotice('k', ev(4, 'sanction', { team: 'home', type: 'penalty', playerType: 'player', playerNumber: 8 }), base, ctx)
    expect(n).toMatchObject({ title: 'Penalty', detail: 'Player #8', tone: 'red' })
  })

  it('team sanctions name no person', () => {
    expect(describeNotice('k', ev(4, 'sanction', { team: 'away', type: 'delay_warning' }), base, ctx)).toMatchObject({ title: 'Delay warning', detail: '', tone: 'delayWarning' })
    expect(describeNotice('k', ev(4, 'sanction', { team: 'away', type: 'improper_request' }), base, ctx)).toMatchObject({ title: 'Improper request', detail: '' })
  })

  it('an official, an expulsion and a disqualification', () => {
    expect(describeNotice('k', ev(4, 'sanction', { team: 'home', type: 'warning', playerType: 'official', role: 'Coach' }), base, ctx)).toMatchObject({ detail: 'Coach', tone: 'yellow' })
    expect(describeNotice('k', ev(4, 'sanction', { team: 'home', type: 'expulsion', playerNumber: 5 }), base, ctx).tone).toBe('redYellow')
    expect(describeNotice('k', ev(4, 'sanction', { team: 'home', type: 'disqualification', playerNumber: 5 }), base, ctx).tone).toBe('redYellowApart')
  })
})

describe('pauseKey', () => {
  it('moves with rally points only, not with a penalty\'s point', () => {
    const k = pauseKey(base)
    expect(pauseKey([...base, ev(4, 'timeout', { team: 'home' }), ev(5, 'point', { team: 'away', penaltySeq: 4 })])).toBe(k)
    expect(pauseKey([...base, point(4, 'home')])).not.toBe(k)
  })
  it('falls back to the score when the list holds no points (a live-state row)', () => {
    const set = { index: 2, homePoints: 3, awayPoints: 4 }
    expect(pauseKey([ev(1, 'timeout', { team: 'home' })], set)).toBe(pauseKey([], set))
    expect(pauseKey([], { ...set, homePoints: 4 })).not.toBe(pauseKey([], set))
  })
})

describe('substitution wording', () => {
  it('reads IN / OUT in English whatever the language', () => {
    const t = (key, opts) => (key.includes('liberoMove') ? 'REIN' : (opts?.defaultValue ?? key))
    const n = describeNotice('k', ev(9, 'substitution', { team: 'home', playerIn: 7, playerOut: 1 }), base, { ...ctx, t })
    expect(n.sub).toEqual({ in: 7, out: 1 })
    expect(n.detail).toBe('7\u00a0IN – 1\u00a0OUT')
  })
})

describe('badges and score after a penalty', () => {
  it('delay sanctions and improper requests get their letter badges', () => {
    expect(describeNotice('k', ev(4, 'sanction', { team: 'away', type: 'delay_penalty' }), base, ctx).tone).toBe('delayPenalty')
    expect(describeNotice('k', ev(4, 'sanction', { team: 'away', type: 'improper_request', playerType: 'team' }), base, ctx).tone).toBe('improper')
  })
  it('an entry after a penalty shows the score with the penalty point', () => {
    const card = ev(4, 'sanction', { team: 'home', type: 'penalty', playerType: 'player', playerNumber: 8 })
    const given = ev(5, 'point', { team: 'away', penaltySeq: 4 })
    const to = ev(6, 'timeout', { team: 'home' })
    const events = [...base, card, given, to]
    expect(describeNotice('k1', card, events, ctx).score).toBe('A 1:1 B')
    expect(describeNotice('k2', to, events, ctx).score).toBe('A 1:2 B')
  })
})
