// Every scorer confirmation dialog follows one pattern (hooks/useConfirmAction):
// snapshot at open, one run at a time, and the dialog never redraws from the
// data it writes: its close is requested before the first write and applied
// in the same render as the written data (runAction + deferUi, see
// hooks/useScorerActions). Scoreboard is too large to render in a unit test,
// so the source is checked for the wiring; the patterns themselves are tested
// in useConfirmAction.test.jsx and useScorerActions.test.jsx.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import en from '../../i18n/locales/en.json'
import de from '../../i18n/locales/de.json'
import deCH from '../../i18n/locales/de-CH.json'
import fr from '../../i18n/locales/fr.json'
import it_ from '../../i18n/locales/it.json'

const sb = readFileSync(resolve(__dirname, '../Scoreboard.jsx'), 'utf8')
const between = (from, to) => {
  const a = sb.indexOf(from)
  if (a < 0) throw new Error(`not found: ${from}`)
  return sb.slice(a, sb.indexOf(to, a + from.length))
}
// a useCallback body, from its header to its dependency list
const handler = header => {
  const a = sb.indexOf(header)
  if (a < 0) throw new Error(`not found: ${header}`)
  // `  })), [deps]`, or with runAction options `  }, { reason: 'undo' })), [deps]`
  const end = sb.slice(a).search(/\n  \}(, \{ [^\n]*\})?\)+, \[/)
  if (end < 0) throw new Error(`no end: ${header}`)
  return sb.slice(a, a + end)
}

// [handler header, the call that closes its dialog]
const DIALOGS = [
  ['const confirmTimeout = useCallback(', 'setTimeoutModal({ ...request, started: true'],
  ['const confirmSanction = useCallback(', 'setSanctionConfirm(null)'],
  ['const confirmPlayerSanction = useCallback(', 'setSanctionConfirmModal(null)'],
  ['const handleSanctionSubstitution = useCallback(', 'setSanctionSubstitutionModal(null)'],
  ['const confirmSubstitution = useCallback(', 'setSubstitutionConfirm(null)'],
  ['const confirmLibero = useCallback(', 'setLiberoConfirm(null)'],
  ['const confirmLiberoReentry = useCallback(', 'setLiberoReentryModal(null)'],
  ['const confirmLiberoRedesignation = useCallback(', 'setLiberoRedesignationModal(null)'],
  ['const handleSelectCaptainOnCourt = useCallback(', 'setCaptainOnCourtModal(null)'],
  ['const confirmCourtSwitch = useCallback(', 'setCourtSwitchModal(null)'],
  ['const cancelCourtSwitch = useCallback(', 'setCourtSwitchModal(null)'],
  ['const confirmSet5SideService = useCallback(', 'setSet5SideServiceModal(null)'],
  ['const handleUndo = useCallback(', 'setUndoConfirm(null)'],
  ['const handleDecisionChange = useCallback(', 'setReplayRallyConfirm(null)'],
]

describe('Scoreboard confirmation dialogs: snapshot, close with the data, one run', () => {
  it.each(DIALOGS)('%s is guarded, one transaction, and closes with its data', (header, close) => {
    const body = handler(header)
    expect(body).toMatch(/=> run\w+\(\(\) => runAction\('\w+', async \(\) => \{/)
    const closeAt = body.indexOf(close)
    const firstAwait = body.indexOf('await ')
    expect(closeAt).toBeGreaterThan(-1)
    expect(firstAwait).toBeGreaterThan(-1)
    expect(closeAt).toBeLessThan(firstAwait)
    // requested before the first write, applied with the written data
    expect(body.slice(0, closeAt)).toMatch(/deferUi\(\(\) => \{?\s*$/)
    // the guard hook is declared right before the handler
    const runner = body.match(/=> (run\w+)\(\(\) => runAction/)[1]
    expect(sb).toContain(`const ${runner} = useConfirmAction(onConfirmFailed)`)
  })

  it('the replay branch of the decision change closes with its data too', () => {
    const body = handler('const handleReplayRally = useCallback(')
    const closeAt = body.indexOf('setReplayRallyConfirm(null)')
    expect(closeAt).toBeLessThan(body.indexOf('await '))
    expect(body.slice(0, closeAt)).toMatch(/deferUi\(\(\) => $/)
  })

  it('the decision change records what its dialog shows when nothing was chosen (swap)', () => {
    expect(handler('const handleDecisionChange = useCallback(')).toContain("replayRallyConfirm.selectedOption || 'swap'")
    expect(sb).toContain("const selectedOption = replayRallyConfirm.selectedOption || 'swap'")
  })

  it('reopening a set is guarded and closes first', () => {
    const click = between('onClick={() => runReopenSet(async () => {', 'Yes, reopen')
    expect(click.indexOf('setReopenSetConfirm(null)')).toBeLessThan(click.indexOf('await '))
  })
})

describe('time-out request (owner report: "this set?" and the 1st/2nd flash)', () => {
  it('the dialog is classified once, when it opens', () => {
    const open = between('const handleTimeout = useCallback(', 'const runTimeoutConfirm')
    expect(open).toContain('classifyTimeoutRequest(data.events, data.set.index, teamKey)')
    expect(open).toContain('ordinal: request.ordinal')
    expect(open).toContain('consecutive: request.consecutive')
  })

  it('the dialog wording never reads the live time-out count', () => {
    const dialog = between('{timeoutModal && !timeoutModal.started && (', '</Modal>')
    expect(dialog).not.toContain('timeoutsUsed')
    // just "TO 1 of 2" / "TO 2 of 2"; a second one in the same interruption is 2 of 2 (owner 22.11.2026)
    expect(dialog).toContain('const n = timeoutModal.consecutive || timeoutModal.ordinal === 2 ? 2 : 1')
    expect(dialog).toContain("t('scoreboard.timeoutRequest.count', { to: t('scoreboard.labels.to'), n })")
  })

  it('the dialog has only Confirm and Cancel (owner 22.11.2026)', () => {
    const dialog = between('{timeoutModal && !timeoutModal.started && (', '</Modal>')
    expect(dialog).toContain("<SbButton variant=\"positive\" onClick={confirmTimeout}>\n                {t('common.confirm')}")
    expect(dialog).toContain("{t('common.cancel')}")
    expect(dialog).not.toContain('confirmConsecutive')
  })

  it('there is one time-out dialog: the separate "already used a timeout this set" one is gone', () => {
    expect(sb).not.toContain('duplicateTimeoutConfirm')
    expect(sb).not.toContain('timeoutAlreadyTaken')
  })

  // Final human test 18.12.2026 (replaces owner 15.11.2026 "no third
  // time-out can be asked for"): the tap did nothing; like a 7th substitution
  // it opens the request warning (improper request / delay / cancel)
  it('a third time-out tap opens the request warning, from the TO counter too', () => {
    const open = between('const handleTimeout = useCallback(', 'const runTimeoutConfirm')
    // domain/interruptionRequests timeoutRequestIssues: third_timeout, set
    // interval, replay pending, after a delay warning
    expect(open).toContain('timeoutRequestIssues(data.events, data.set.index, teamKey')
    expect(open).not.toContain("if (issues.some(i => i.reason === 'third_timeout')) return")
    expect(open).toContain("openRequestWarning('timeout', { team: teamKey }, issues, acknowledged)")
    // the TO counters call it with both used
    for (const side of ['left', 'right']) {
      expect(sb).toContain(`const canCallTimeout = rallyStatus !== 'in_play' && !timeoutBlocked('${side}')\n`)
    }
  })

  // Final human test 18.12.2026
  it('the player penalty confirm says point and service to the opponent, as the delay penalty does', () => {
    const dialog = between('{sanctionConfirmModal && (() => {', '</Modal>')
    expect(dialog).toContain("sanctionConfirmModal.sanctionType === 'penalty' && (() => {")
    expect(dialog).toContain("t('scoreboard.teamSanctionConfirm.pointToOpponent'")
  })

  it('a refused substitute closes the player menu with its warning', () => {
    const at = sb.indexOf('data-refused-sub={refused.number}')
    const click = sb.slice(at, sb.indexOf("showAlert(refused.why, 'warning')", at))
    expect(click).toContain('setPlayerActionMenu(null)')
  })

  it('the sanction dialog shows and records the resolved sanction', () => {
    const open = between('const openTeamSanctionConfirm = useCallback(', '\n  }, [')
    expect(open).toContain('resolveSanction(requestedType')
    const confirm = handler('const confirmSanction = useCallback(')
    // the dialog's state, or the request warning's choice (resolved when it opened)
    expect(confirm).toContain('const chosen = explicit?.resolved ? explicit : sanctionConfirm')
    expect(confirm).toContain('resolved: type } = chosen')
    expect(confirm).not.toContain('resolveSanction(')
    const dialog = between('{sanctionConfirm && (', '</Modal>')
    expect(dialog).toContain("reason === 'third_timeout'")
    expect(dialog).toContain("t('scoreboard.teamSanctionConfirm.thirdTimeout'")
  })
})

describe('time-out and team-sanction texts', () => {
  const LOCALES = { en, de, 'de-CH': deCH, fr, it: it_ }
  const KEYS = [
    'timeoutRequest.title', 'timeoutRequest.count', 'timeoutRequest.notRecorded', 'confirmFailed',
    'teamSanctionConfirm.thirdTimeout', 'teamSanctionConfirm.applyImproperRequest',
    'teamSanctionConfirm.applyDelayWarning', 'teamSanctionConfirm.applyDelayPenalty',
    'teamSanctionConfirm.repeatedImproperRequest', 'teamSanctionConfirm.repeatedDelay',
    'teamSanctionConfirm.pointToOpponent'
  ]
  const get = (o, p) => p.split('.').reduce((x, k) => x?.[k], o)

  it.each(Object.keys(LOCALES))('%s has every key, with its placeholders', (lng) => {
    const s = LOCALES[lng].scoreboard
    for (const key of KEYS) {
      const value = get(s, key)
      expect(typeof value, `${lng} scoreboard.${key}`).toBe('string')
      const placeholders = (get(en.scoreboard, key).match(/\{\{\w+\}\}/g) || []).sort()
      expect((value.match(/\{\{\w+\}\}/g) || []).sort(), `${lng} scoreboard.${key}`).toEqual(placeholders)
    }
  })

  it('the request is just "TO n of 2", no sentence (owner 22.11.2026)', () => {
    expect(en.scoreboard.timeoutRequest.count).toBe('{{to}} {{n}} of 2')
    expect(fr.scoreboard.timeoutRequest.count).toBe('{{to}} {{n}} sur 2')
  })

  it('no machine-translated "network timeout" words in the time-out texts', () => {
    for (const lng of ['de', 'de-CH', 'fr']) {
      const text = JSON.stringify(LOCALES[lng].scoreboard.timeoutRequest)
      expect(text).not.toMatch(/Zeitüberschreitung|délai/i)
    }
  })
})
