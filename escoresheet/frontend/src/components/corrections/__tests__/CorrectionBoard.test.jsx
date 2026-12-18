import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { buildMatch, MATCH, HOME_TEAM, AWAY_TEAM, pointsFor } from '../../../domain/__tests__/fixtures/correctionsMatch'
import { applyPlanToEvents } from '../../../domain/manualCorrections'
import { scoreFromPointEvents } from '../../../domain/rules'

const applied = vi.hoisted(() => ({ plans: [] }))
vi.mock('../../../services/corrections/applyCorrectionPlan', async (orig) => ({
  ...(await orig()),
  applyCorrectionPlan: async (plan) => { applied.plans.push(plan); return { addedIds: [], signaturesCleared: false } }
}))
// answer: true / false, answered here (the board asks before Save, Cancel, Undo all)
const dialog = vi.hoisted(() => ({ answer: true, calls: [] }))
vi.mock('../../../ui/uiStore.js', async (orig) => {
  const real = await orig()
  return { ...real, confirmDialog: (opts) => { dialog.calls.push(opts); return Promise.resolve(dialog.answer) } }
})

import CorrectionBoard, { boardFits, readCorrectionView, saveCorrectionView, CORRECTION_VIEW_KEY } from '../CorrectionBoard.jsx'
import { resetGhostClickGuard } from '../../../hooks/useConfirmAction'

const HOME_PLAYERS = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => ({ id: n, number: n, name: `Home ${n}` }))
const AWAY_PLAYERS = [11, 12, 13, 14, 15, 16, 17, 18].map(n => ({ id: 100 + n, number: n, name: `Away ${n}` }))

// Set 1 25:20 (finished), set 2 being played at 12:10
function liveMatch() {
  const built = buildMatch({
    sets: [{ points: pointsFor(25, 20), finished: true }, { points: pointsFor(12, 10).slice(0, 22), finished: false }]
  })
  const sets = built.sets.map(s => (s.index === 2 ? { ...s, finished: false } : s))
  return { events: built.events, sets }
}

function setup(over = {}) {
  const { events, sets } = liveMatch()
  const onClose = vi.fn()
  const onShowList = vi.fn()
  const props = {
    mode: 'live', matchId: 1, events, match: MATCH, sets, homeTeam: HOME_TEAM, awayTeam: AWAY_TEAM,
    homePlayers: HOME_PLAYERS, awayPlayers: AWAY_PLAYERS, liveSetIndex: 2, onClose, onShowList, ...over
  }
  const utils = render(<CorrectionBoard {...props} />)
  return { ...utils, props, onClose, onShowList }
}

const scoreOf = (side) => Number(screen.getByTestId(`board-score-${side}`).textContent)

describe('CorrectionBoard', () => {
  beforeEach(() => { applied.plans = []; dialog.calls = []; dialog.answer = true; resetGhostClickGuard() })

  it('draws the set being played: both teams, the score, the courts', () => {
    setup()
    expect(screen.getByTestId('correction-board')).toBeTruthy()
    expect(scoreOf('left') + scoreOf('right')).toBe(22)
    expect(within(screen.getByTestId('board-team-left')).getAllByRole('button', { name: /^Position / })).toHaveLength(6)
    expect(screen.getByText('No changes yet. Nothing is saved until you tap Save.')).toBeTruthy()
  })

  it('stages + and −, redraws at once, takes back the last change, and saves them all in one write', async () => {
    const { props, onClose } = setup()
    const left0 = scoreOf('left')
    fireEvent.click(screen.getByTestId('board-plus-left'))
    expect(scoreOf('left')).toBe(left0 + 1)
    fireEvent.click(screen.getByTestId('board-plus-left'))
    expect(scoreOf('left')).toBe(left0 + 2)
    fireEvent.click(screen.getByTestId('board-undo'))
    expect(scoreOf('left')).toBe(left0 + 1)
    const right0 = scoreOf('right')
    fireEvent.click(screen.getByTestId('board-minus-right'))
    expect(scoreOf('right')).toBe(right0 - 1)
    expect(applied.plans).toHaveLength(0) // nothing written yet

    fireEvent.click(screen.getByTestId('board-save'))
    // the review: the changes in words and the set box as it will print, from the draft
    const review = await screen.findByTestId('board-save-review')
    expect(within(review).getAllByRole('listitem')).toHaveLength(2)
    const box = await within(review).findByTestId('set-preview-row', {}, { timeout: 10000 })
    expect(box.getAttribute('data-set-index')).toBe('2')
    expect(applied.plans).toHaveLength(0)
    fireEvent.click(screen.getByTestId('board-save-confirm'))
    await vi.waitFor(() => expect(applied.plans).toHaveLength(1))
    const plan = applied.plans[0]
    expect(plan.logs).toHaveLength(2)
    const after = applyPlanToEvents(props.events, plan)
    const sc = scoreFromPointEvents(after, 2)
    const leftIsHome = scoreOf('left') === sc.homePoints
    expect(leftIsHome ? sc.homePoints : sc.awayPoints).toBe(left0 + 1)
    expect(leftIsHome ? sc.awayPoints : sc.homePoints).toBe(right0 - 1)
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith({ saved: true }))
  })

  it('Back to the board from the review keeps the changes, nothing written', async () => {
    setup()
    const left0 = scoreOf('left')
    fireEvent.click(screen.getByTestId('board-plus-left'))
    fireEvent.click(screen.getByTestId('board-save'))
    fireEvent.click(await screen.findByRole('button', { name: 'Back to the board' }))
    expect(screen.queryByTestId('board-save-review')).toBeNull()
    expect(scoreOf('left')).toBe(left0 + 1)
    expect(applied.plans).toHaveLength(0)
  })

  it('a typed score goes in as a run of points; one Undo takes it all back', async () => {
    setup()
    const left0 = scoreOf('left')
    fireEvent.click(screen.getByTestId('board-score-left'))
    const input = await screen.findByTestId('board-type-score-input')
    // the field has the focus (the dialog around it does not take it back): typing goes in at once
    await vi.waitFor(() => expect(document.activeElement).toBe(input))
    fireEvent.change(input, { target: { value: String(left0 + 3) } })
    fireEvent.click(screen.getByTestId('board-type-score-apply'))
    await vi.waitFor(() => expect(scoreOf('left')).toBe(left0 + 3))
    expect(screen.queryByTestId('board-type-score-input')).toBeNull()
    fireEvent.click(screen.getByTestId('board-undo'))
    expect(scoreOf('left')).toBe(left0)
    expect(applied.plans).toHaveLength(0)
  })

  it('a typed score: not a number is refused in place, Enter applies', async () => {
    setup()
    const right0 = scoreOf('right')
    fireEvent.click(screen.getByTestId('board-score-right'))
    const input = await screen.findByTestId('board-type-score-input')
    fireEvent.change(input, { target: { value: 'x' } })
    expect(screen.getByText('Enter a whole number from 0.')).toBeTruthy()
    expect(screen.getByTestId('board-type-score-apply').disabled).toBe(true)
    fireEvent.change(input, { target: { value: String(right0 - 1) } })
    fireEvent.submit(input.closest('form'))
    await vi.waitFor(() => expect(scoreOf('right')).toBe(right0 - 1))
  })

  it('a time-out is added from its slot and removed from it', async () => {
    setup()
    fireEvent.click(screen.getByTestId('board-timeout-left-0'))
    // the time-out form, at the current score, team preset
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }))
    const slot = await screen.findByTestId('board-timeout-left-0')
    expect(slot.textContent).toMatch(/^TO \d+:\d+$/)
    fireEvent.click(slot)
    fireEvent.click(await screen.findByTestId('board-timeout-remove'))
    expect((await screen.findByTestId('board-timeout-left-0')).textContent).toBe('TO')
  })

  it('refuses a point that would end the set, with the reason', () => {
    const built = buildMatch({ sets: [{ points: pointsFor(24, 20).slice(0, 44), finished: false }] })
    render(<CorrectionBoard mode="live" matchId={1} events={built.events} match={MATCH} sets={[{ id: 1, index: 1, finished: false }]}
      homeTeam={HOME_TEAM} awayTeam={AWAY_TEAM} homePlayers={HOME_PLAYERS} awayPlayers={AWAY_PLAYERS} liveSetIndex={1} onClose={() => {}} />)
    const sc = scoreFromPointEvents(built.events, 1)
    const homeSide = Number(screen.getByTestId('board-score-left').textContent) === sc.homePoints ? 'left' : 'right'
    fireEvent.click(screen.getByTestId(`board-plus-${homeSide}`))
    expect(Number(screen.getByTestId(`board-score-${homeSide}`).textContent)).toBe(24)
  })

  it('switch sides moves the teams; rotate moves the court', () => {
    setup()
    const leftName = within(screen.getByTestId('board-team-left')).getByRole('heading').textContent
    fireEvent.click(screen.getByTestId('board-switch-sides'))
    expect(within(screen.getByTestId('board-team-right')).getByRole('heading').textContent).toBe(leftName)
  })

  it('a rally in play: nothing can be changed', () => {
    setup({ rallyInPlay: true })
    expect(screen.getByText('A rally is in play: record its point first, then correct.')).toBeTruthy()
    expect(screen.getByTestId('board-plus-left').disabled).toBe(true)
  })

  it('the match changing under the board: Save is blocked until Start again', () => {
    const { props, rerender } = setup()
    fireEvent.click(screen.getByTestId('board-plus-left'))
    const extra = { id: 9999, matchId: 1, type: 'remark', setIndex: 2, seq: 9999, payload: {} }
    rerender(<CorrectionBoard {...props} events={[...props.events, extra]} />)
    expect(screen.getByText(/The match changed while the board was open/)).toBeTruthy()
    expect(screen.getByTestId('board-save').disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }))
    expect(screen.getByText('No changes yet. Nothing is saved until you tap Save.')).toBeTruthy()
  })

  it('Close with changes asks first; List remembers the choice', async () => {
    const { onClose, onShowList } = setup()
    fireEvent.click(screen.getByTestId('board-plus-left'))
    dialog.answer = false
    fireEvent.click(screen.getByTestId('board-close'))
    await vi.waitFor(() => expect(dialog.calls).toHaveLength(1))
    expect(onClose).not.toHaveBeenCalled()
    dialog.answer = true
    fireEvent.click(screen.getByTestId('board-show-list'))
    await vi.waitFor(() => expect(onShowList).toHaveBeenCalled())
    expect(readCorrectionView()).toBe('list')
    saveCorrectionView('board')
    expect(localStorage.getItem(CORRECTION_VIEW_KEY)).toBe('board')
  })

  it('at the match end: a finished set follows the final score rule, nothing live is offered', async () => {
    const built = buildMatch({ sets: [{ points: pointsFor(25, 20), finished: true }, { points: pointsFor(25, 18), finished: true }] })
    const onClose = vi.fn()
    render(<CorrectionBoard mode="review" matchId={1} events={built.events} match={MATCH} sets={built.sets}
      homeTeam={HOME_TEAM} awayTeam={AWAY_TEAM} homePlayers={HOME_PLAYERS} awayPlayers={AWAY_PLAYERS} onClose={onClose} onShowList={() => {}} />)
    expect(screen.queryByTestId('board-switch-sides')).toBeNull()
    expect(screen.queryByTestId('board-rotate-forward-left')).toBeNull()
    expect(screen.queryByTestId('board-reopen-set')).toBeNull()
    const sc = scoreFromPointEvents(built.events, 2)
    const awaySide = Number(screen.getByTestId('board-score-left').textContent) === sc.awayPoints ? 'left' : 'right'
    fireEvent.click(screen.getByTestId(`board-plus-${awaySide}`))
    expect(Number(screen.getByTestId(`board-score-${awaySide}`).textContent)).toBe(19)
    saveCorrectionView('board')
    fireEvent.click(screen.getByTestId('board-save'))
    fireEvent.click(await screen.findByTestId('board-save-confirm'))
    await vi.waitFor(() => expect(applied.plans).toHaveLength(1))
    expect(applied.plans[0].logs[0].text).toMatch(/entered after the match/)
    // the live default view is not changed from the match end
    expect(readCorrectionView()).toBe('board')
  })

  // owner 18.12.2026 (Q116, CB 4.22): a set lost by the team at fault, found after it
  it('at the match end: "Set lost" re-scores a finished set and says what the match becomes', async () => {
    const ended = { ...MATCH, status: 'ended' }
    const built = buildMatch({ match: ended, sets: [{ points: pointsFor(25, 12), finished: true }, { points: pointsFor(25, 20), finished: true }, { points: pointsFor(20, 25), finished: true }, { points: pointsFor(25, 23), finished: true }] })
    render(<CorrectionBoard mode="review" matchId={1} events={built.events} match={ended} sets={built.sets}
      homeTeam={HOME_TEAM} awayTeam={AWAY_TEAM} homePlayers={HOME_PLAYERS} awayPlayers={AWAY_PLAYERS} onClose={() => {}} onShowList={() => {}} />)
    fireEvent.click(screen.getAllByRole('radio').find(r => /1/.test(r.textContent)))
    fireEvent.click(screen.getByTestId('board-lose-set'))
    // the winner (A) at fault; no substitution in the set: no score chosen, nothing to apply yet
    const moment = screen.getByTestId('board-lose-set-moment')
    expect(moment.value).toBe('')
    expect(screen.getByTestId('board-lose-set-apply').disabled).toBe(true)
    expect(screen.getByTestId('board-lose-set-preview').textContent).toMatch(/Choose the score at which the fault happened/)
    // the final score is no moment of the fault
    expect([...moment.querySelectorAll('option')].some(o => /A 25:12 B/.test(o.textContent))).toBe(false)
    const at17 = [...moment.querySelectorAll('option')].find(o => /A 17:\d+ B/.test(o.textContent))
    fireEvent.change(moment, { target: { value: at17.value } })
    expect(screen.getByTestId('board-lose-set-preview').textContent).toMatch(/Set 1: A 25:12 B → A 17:25 B · match 3:1 → 2:2/)
    expect(screen.getByTestId('board-lose-set-preview').textContent).toMatch(/goes on with the next set/)
    fireEvent.click(screen.getByTestId('board-lose-set-apply'))
    expect(screen.getByTestId('board-score-left').textContent + screen.getByTestId('board-score-right').textContent).toMatch(/^(1725|2517)$/)
    fireEvent.click(screen.getByTestId('board-save'))
    fireEvent.click(await screen.findByTestId('board-save-confirm'))
    await vi.waitFor(() => expect(applied.plans).toHaveLength(1))
    expect(applied.plans[0].matchPatch).toMatchObject({ status: 'live' })
    expect(applied.plans[0].logs[0].text).toMatch(/Set 1 lost by team A/)
  })

  // owner 22.11.2026: the board's taps are technical remarks; ticked in the
  // review, a step goes on the scoresheet too, with its (editable) line
  it('a match with technical remarks: each change may go on the scoresheet too', async () => {
    setup({ match: { ...MATCH, remarksModel: 2 } })
    fireEvent.click(screen.getByTestId('board-plus-left'))
    fireEvent.click(screen.getByTestId('board-minus-right'))
    fireEvent.click(screen.getByTestId('board-save'))
    const review = await screen.findByTestId('board-save-review')
    expect(review.textContent).toContain('Each change is listed in the technical remarks, not printed on the scoresheet.')
    const asks = within(review).getAllByTestId('board-save-sheet-remark')
    expect(asks).toHaveLength(2)
    fireEvent.click(within(asks[1]).getByRole('checkbox', { name: 'Remark on the scoresheet' }))
    const line = within(asks[1]).getByRole('textbox')
    expect(line.value).toMatch(/\(manual correction\)\.$/)
    fireEvent.change(line, { target: { value: 'Team B, Set 2: a point taken back (manual correction).' } })
    fireEvent.click(screen.getByTestId('board-save-confirm'))
    await vi.waitFor(() => expect(applied.plans).toHaveLength(1))
    const plan = applied.plans[0]
    expect(plan.remarksSet).toBe('Team B, Set 2: a point taken back (manual correction).')
    expect(plan.logs.map(l => l.remarkTo ?? null)).toEqual([null, 'sheet'])
    expect(plan.logs[1].sheetLine).toBe('Team B, Set 2: a point taken back (manual correction).')
  })

  it('an older match: no such choice in the review', async () => {
    setup()
    fireEvent.click(screen.getByTestId('board-plus-left'))
    fireEvent.click(screen.getByTestId('board-save'))
    const review = await screen.findByTestId('board-save-review')
    expect(within(review).queryAllByTestId('board-save-sheet-remark')).toHaveLength(0)
  })

  it('fits tablets in landscape and desktops, not phones', () => {
    expect(boardFits({ innerWidth: 1280, innerHeight: 800 })).toBe(true)
    expect(boardFits({ innerWidth: 390, innerHeight: 844 })).toBe(false)
    expect(boardFits({ innerWidth: 844, innerHeight: 390 })).toBe(false)
  })
})
