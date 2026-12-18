import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import en from '../../i18n/locales/en.json'

// The English strings, with {{x}} filled in
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, params = {}) => {
      const at = (k) => k.split('.').reduce((o, x) => (o == null ? undefined : o[x]), en)
      // plural keys (i18next: _one / _other)
      const v = at(key) ?? (params.count != null ? at(`${key}_${params.count === 1 ? 'one' : 'other'}`) : undefined)
      return typeof v === 'string' ? v.replace(/\{\{(\w+)\}\}/g, (_, p) => String(params[p] ?? '')) : key
    },
    i18n: { language: 'en-GB' }
  })
}))

import ScorerMovedModal, { formatTakeOver } from '../ScorerMovedModal'
import { cloudBlockMessage } from '../CloudBlockNotice'

// The dialog's own buttons (the title row's help button aside: components/help)
const actionButtons = () => screen.getAllByRole('button').filter(b => b.dataset.testid !== 'dialog-help')

describe('ScorerMovedModal', () => {
  const now = new Date()
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 19, 54).toISOString()

  it('says where the match is scored now, and offers Take back and Close only', async () => {
    const onTakeBack = vi.fn(async () => {})
    const onClose = vi.fn()
    render(<ScorerMovedModal scorer={{ platform: 'android', at }} onTakeBack={onTakeBack} onClose={onClose} />)
    expect(screen.getByRole('alert').textContent).toBe('This match is now scored on another device (Android phone or tablet, 19:54). This device no longer scores it.')
    expect(screen.queryByRole('button', { name: /close/i })).not.toBeNull()
    expect(actionButtons().map(b => b.textContent)).toEqual(['Close', 'Take back scoring here'])
    fireEvent.click(screen.getByRole('button', { name: 'Take back scoring here' }))
    await waitFor(() => expect(onTakeBack).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a take-back that cannot load the cloud copy says why and stays', async () => {
    const onTakeBack = vi.fn(async () => ({ error: 'offline' }))
    render(<ScorerMovedModal scorer={null} onTakeBack={onTakeBack} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Take back scoring here' }))
    expect((await screen.findByTestId('scorer-moved-error')).textContent).toBe(en.scorerMoved.errors.offline)
    // an unknown reason, or a throw, is the generic one
    onTakeBack.mockImplementationOnce(async () => { throw new Error('x') })
    fireEvent.click(screen.getByRole('button', { name: 'Take back scoring here' }))
    await waitFor(() => expect(screen.getByTestId('scorer-moved-error').textContent).toBe(en.scorerMoved.errors.failed))
  })

  // The owner, 2026-10-27: Take back shows the server's score first, so the
  // scorer compares it with the scoreboard; only the second tap takes back
  // audit fe-connect-devices-3: this device's unsent points could only be dropped
  it('with points not sent from here: the confirmation offers to keep this device\'s score', async () => {
    const onPreview = vi.fn(async () => ({ score: { set: 1, home: 12, away: 15, setsHome: 0, setsAway: 0 }, unsent: { count: 3, last: [] } }))
    const onTakeBack = vi.fn(async () => {})
    const onKeepLocal = vi.fn(async () => {})
    render(<ScorerMovedModal scorer={{ platform: 'android', at }} onPreview={onPreview} onTakeBack={onTakeBack} onKeepLocal={onKeepLocal} onClose={() => {}} />)
    expect(screen.queryByRole('button', { name: "Keep this device's score" })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Take back scoring here' }))
    await waitFor(() => expect(screen.getByTestId('scorer-moved-unsent').textContent).toMatch(/3 actions/))
    fireEvent.click(screen.getByRole('button', { name: "Keep this device's score" }))
    await waitFor(() => expect(onKeepLocal).toHaveBeenCalledTimes(1))
    expect(onTakeBack).not.toHaveBeenCalled()
  })

  it('with onPreview: Take back shows the server\'s score and asks again; Cancel leaves it', async () => {
    const onPreview = vi.fn(async () => ({ score: { set: 3, home: 14, away: 12, setsHome: 1, setsAway: 1 } }))
    const onTakeBack = vi.fn(async () => ({ ok: true }))
    const onScoresheet = vi.fn()
    render(<ScorerMovedModal scorer={{ platform: 'android', at }} onPreview={onPreview} onTakeBack={onTakeBack} onScoresheet={onScoresheet} onClose={() => {}} />)
    expect(actionButtons().map(b => b.textContent)).toEqual(['Close', en.header.scoresheet, 'Take back scoring here'])
    fireEvent.click(screen.getByRole('button', { name: en.header.scoresheet }))
    expect(onScoresheet).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Take back scoring here' }))
    const preview = await screen.findByTestId('scorer-moved-preview')
    expect(preview.textContent).toContain('Set 3 · 14:12 · sets 1:1')
    expect(preview.textContent).toContain(en.scorerMoved.compareHint)
    expect(onTakeBack).not.toHaveBeenCalled()
    expect(actionButtons().map(b => b.textContent)).toEqual([en.common.cancel, en.scorerMoved.confirmTakeBack])

    fireEvent.click(screen.getByRole('button', { name: en.common.cancel }))
    expect(screen.queryByTestId('scorer-moved-preview')).toBeNull()
    expect(onTakeBack).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Take back scoring here' }))
    await screen.findByTestId('scorer-moved-preview')
    fireEvent.click(screen.getByRole('button', { name: en.scorerMoved.confirmTakeBack }))
    await waitFor(() => expect(onTakeBack).toHaveBeenCalledTimes(1))
    // once at open (what the server lost, R1 18.12), then once per Take back
    expect(onPreview).toHaveBeenCalledTimes(3)
  })

  it('another device restored an older copy: said at once, with the actions the server lost (R1 18.12)', async () => {
    const lost = { count: 4, olderCopy: true, last: [{ type: 'point', set: 1, scoreA: 3, scoreB: 2 }] }
    render(<ScorerMovedModal scorer={{ platform: 'web', at }} onPreview={vi.fn(async () => ({ score: { set: 1, home: 1, away: 0, setsHome: 0, setsAway: 0 }, unsent: lost }))} onTakeBack={vi.fn()} onKeepLocal={vi.fn()} onClose={() => {}} />)
    const box = await screen.findByTestId('scorer-moved-unsent')
    expect(box.textContent).toContain(en.scorerMoved.olderCopyTitle_other.replace('{{count}}', '4'))
    expect(box.textContent).toContain('Point in set 1, score 3:2')
    expect(box.textContent).toContain(en.scorerMoved.olderCopyTell)
    fireEvent.click(screen.getByRole('button', { name: 'Take back scoring here' }))
    expect(await screen.findByRole('button', { name: en.scorerMoved.keepLocal })).toBeTruthy()
  })

  it('a guest copy blocked with a bare count of unsent actions still says it', () => {
    render(<ScorerMovedModal scorer={null} guest unsent={2} onTakeBack={vi.fn()} onClose={() => {}} />)
    expect(screen.getByTestId('scorer-moved-unsent').textContent).toContain(en.scorerMoved.unsentTitle_other.replace('{{count}}', '2'))
  })

  it('with onPreview offline: the take-back\'s own message, no score, nothing taken back', async () => {
    const onTakeBack = vi.fn()
    render(<ScorerMovedModal scorer={null} onPreview={vi.fn(async () => ({ error: 'offline' }))} onTakeBack={onTakeBack} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Take back scoring here' }))
    expect((await screen.findByTestId('scorer-moved-error')).textContent).toBe(en.scorerMoved.errors.offline)
    expect(screen.queryByTestId('scorer-moved-preview')).toBeNull()
    expect(onTakeBack).not.toHaveBeenCalled()
  })

  it('closed on the other device: the final result loads at once, no comparison', async () => {
    const onPreview = vi.fn()
    const onTakeBack = vi.fn(async () => ({ ok: true }))
    render(<ScorerMovedModal scorer={null} closed onPreview={onPreview} onTakeBack={onTakeBack} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: en.scorerMoved.showResult }))
    await waitFor(() => expect(onTakeBack).toHaveBeenCalledTimes(1))
    expect(onPreview).not.toHaveBeenCalled()
  })

  it('closed on the other device: says so and only loads the final result', () => {
    render(<ScorerMovedModal scorer={{ platform: 'android', at }} closed onTakeBack={() => {}} onClose={() => {}} />)
    expect(screen.getByRole('alert').textContent).toBe(en.scorerMoved.bodyClosed)
    expect(actionButtons().map(b => b.textContent)).toEqual(['Close', en.scorerMoved.showResult])
  })

  it('without a known platform or time: the plain sentence', () => {
    render(<ScorerMovedModal scorer={null} onTakeBack={() => {}} onClose={() => {}} />)
    expect(screen.getByRole('alert').textContent).toBe('This match is now scored on another device. This device no longer scores it.')
  })

  it('another day shows the date too; a bad time none', () => {
    const d = new Date(2026, 9, 20, 19, 54)
    expect(formatTakeOver(d.toISOString(), 'en-GB', new Date(2026, 9, 21, 9, 0))).toBe('20/10 19:54')
    expect(formatTakeOver('nope', 'en-GB')).toBeNull()
  })

  it('the home screen notice of such a match offers no PIN join', () => {
    const t = (k) => k
    expect(cloudBlockMessage({ code: 'OV_SCORER_MOVED' }, {}, t)).toEqual({ key: 'cloudBlock.scorerMoved', params: {}, join: false })
  })
})

// review 2026-10-21: only App's 30 s backup sync was guarded; the Scoreboard
// pushed the stale copy into the relay room on every (re)connect
describe('a device that lost the match publishes nothing of it to the relay room', () => {
  const src = readFileSync(resolve(__dirname, '../Scoreboard.jsx'), 'utf8')
  const body = (from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)))

  it('not the full sync on (re)connect, nor a tablet\'s data request', () => {
    expect(body('const syncMatchData = async', 'currentWs.send(JSON.stringify(syncPayload))')).toContain('if (isScorerMoved(freshMatch)) return')
    expect(body('const handleMatchDataRequest = async', "type: 'match-data-response',\n          requestId,\n          matchId: requestedMatchId,\n          success: true")).toContain('isScorerMoved(freshMatch)')
  })

  it('not its actions or live state (sendRelayMessage)', () => {
    expect(src).toMatch(/scorerMovedRef\.current = isScorerMoved\(data\?\.match\)/)
    expect(body('const sendRelayMessage = useCallback', 'ws.send(JSON.stringify(payload))')).toContain('if (scorerMovedRef.current) return')
  })
})

describe('a device that found itself moved while it holds actions the server does not have', () => {
  const at = '2026-12-18T14:09:00Z'
  const unsent = {
    count: 2,
    last: [
      { type: 'point', set: 1, scoreA: 11, scoreB: 7 },
      { type: 'point', set: 1, scoreA: 10, scoreB: 7 }
    ]
  }

  it('says so at once, with the last actions, before any take-back', () => {
    render(<ScorerMovedModal scorer={{ platform: 'android', at }} unsent={unsent} onTakeBack={() => {}} onClose={() => {}} />)
    const notice = screen.getByTestId('scorer-moved-unsent')
    expect(notice.textContent).toMatch(/recorded 2 actions that the other device does not have/)
    expect(notice.textContent).toMatch(/Point in set 1, score 11:7/)
    expect(notice.textContent).toMatch(/Tell the scorer/)
  })

  it('no notice when this device holds nothing the server does not have', () => {
    render(<ScorerMovedModal scorer={{ platform: 'android', at }} unsent={{ count: 0, last: [] }} onTakeBack={() => {}} onClose={() => {}} />)
    expect(screen.queryByTestId('scorer-moved-unsent')).toBeNull()
  })

  it('a closed match gets no notice (its result only loads)', () => {
    render(<ScorerMovedModal closed scorer={{ platform: 'android', at }} unsent={unsent} onTakeBack={() => {}} onClose={() => {}} />)
    expect(screen.queryByTestId('scorer-moved-unsent')).toBeNull()
  })
})

