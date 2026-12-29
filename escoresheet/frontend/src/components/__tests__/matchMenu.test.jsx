import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'

// t() resolves from the real English file, so the test reads what users see
vi.mock('react-i18next', async () => {
  const en = (await import('../../i18n/locales/en.json')).default
  const lookup = key => key.split('.').reduce((o, k) => (o == null ? o : o[k]), en)
  return {
    useTranslation: () => ({
      t: (key, a, b) => {
        const opts = typeof a === 'object' ? a : b
        const fallback = typeof a === 'string' ? a : opts?.defaultValue
        const text = typeof lookup(key) === 'string' ? lookup(key) : (fallback ?? key)
        return String(text).replace(/\{\{(\w+)\}\}/g, (_, k) => String(opts?.[k] ?? ''))
      }
    })
  }
})

import MenuList from '../MenuList'
import SanctionsResultsModal from '../SanctionsResultsModal'
import { matchMenuSections, toMenuListSections } from '../matchMenu'
import en from '../../i18n/locales/en.json'
import de from '../../i18n/locales/de.json'
import deCH from '../../i18n/locales/de-CH.json'
import fr from '../../i18n/locales/fr.json'
import it_ from '../../i18n/locales/it.json'

const LOCALES = { en, de, 'de-CH': deCH, fr, it: it_ }
const lookup = (dict, key) => key.split('.').reduce((o, k) => (o == null ? o : o[k]), dict)

const ACTION_NAMES = [
  'showRosters', 'showSanctions', 'showActionLog', 'openRemarks', 'editMatchInfo',
  'manualChanges', 'goBack', 'editRosterHome', 'editRosterAway', 'showPins', 'downloadGameData',
  'options', 'stopMatch'
]
const allActions = () => Object.fromEntries(ACTION_NAMES.map(n => [n, vi.fn()]))
const keyT = (key) => key

describe('match menu sections', () => {
  it('groups the rows, most used first and "Stop the match" alone at the end', () => {
    const sections = matchMenuSections(keyT, allActions())
    expect(sections.map(s => s.key)).toEqual(['info', 'corrections', 'devices', 'settings', 'end'])
    expect(sections.map(s => s.items.map(i => i.key))).toEqual([
      ['rosters', 'sanctions', 'action-log', 'remarks', 'edit-match-info'],
      ['go-back', 'manual', 'edit-roster-home', 'edit-roster-away'],
      ['pins', 'export'],
      ['options'],
      ['stop-match']
    ])
    const end = sections[sections.length - 1]
    expect(end.danger).toBe(true)
    expect(end.items[0].danger).toBe(true)
    // Every row has an icon
    sections.flatMap(s => s.items).forEach(i => expect(i.Icon).toBeTruthy())
  })

  it('"Pair a phone" sits with the devices when the scoreboard offers it', () => {
    const sections = matchMenuSections(keyT, { ...allActions(), pairPhone: vi.fn() })
    expect(sections.find(s => s.key === 'devices').items.map(i => i.key)).toEqual(['pins', 'pair-phone', 'export'])
    expect(en.phonePair.menu).toBe('Pair a phone (keyboard)')
  })

  it('"Show on a scoreboard" sits after Pair a phone, before Scoreboard settings, in every language', () => {
    const sections = matchMenuSections(keyT, { ...allActions(), pairPhone: vi.fn(), showOnScoreboard: vi.fn(), scoreboardSettings: vi.fn() })
    const devices = sections.find(s => s.key === 'devices')
    expect(devices.items.map(i => i.key)).toEqual(['pins', 'pair-phone', 'show-on-scoreboard', 'scoreboard-settings', 'export'])
    expect(devices.items.find(i => i.key === 'show-on-scoreboard').Icon).toBeTruthy()
    for (const [lang, dict] of Object.entries(LOCALES)) {
      const label = lookup(dict, 'scoreboardCode.menu')
      expect(typeof label, lang).toBe('string')
      expect(label.length, lang).toBeGreaterThan(3)
    }
    expect(en.scoreboardCode.menu).toBe('Show on a scoreboard')
  })

  it('"Show on a scoreboard" opens from the menu list', () => {
    const showOnScoreboard = vi.fn()
    const enT = (key, fallback) => (typeof lookup(en, key) === 'string' ? lookup(en, key) : fallback)
    render(<MenuList buttonLabel="Match" menuTitle="Match" columns={2} sections={toMenuListSections(matchMenuSections(enT, { ...allActions(), showOnScoreboard }))} />)
    fireEvent.click(screen.getByRole('button', { name: /Match/ }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Match' })).getByRole('menuitem', { name: 'Show on a scoreboard' }))
    expect(showOnScoreboard).toHaveBeenCalledTimes(1)
    for (const [lng, dict] of Object.entries(LOCALES)) {
      expect(JSON.stringify(lookup(dict, 'scoreboardCode')), lng).not.toMatch(/point ?hub|kscw|ledbox/i)
    }
  })

  it('drops a row without a handler (no match info page) and an empty section', () => {
    const actions = allActions()
    delete actions.editMatchInfo
    delete actions.options
    const sections = matchMenuSections(keyT, actions)
    expect(sections.find(s => s.key === 'info').items.map(i => i.key)).not.toContain('edit-match-info')
    expect(sections.map(s => s.key)).not.toContain('settings')
  })

  // A scoreboard display (an LED board) follows the match and named its
  // settings page (utils/scoreboardDisplay.js): one more row, after the PINs.
  // Without one, no row at all (the test above).
  it('"Scoreboard settings" only while a scoreboard offers its settings page', () => {
    const scoreboardSettings = vi.fn()
    const sections = matchMenuSections(keyT, { ...allActions(), scoreboardSettings })
    const devices = sections.find(s => s.key === 'devices')
    expect(devices.items.map(i => i.key)).toEqual(['pins', 'scoreboard-settings', 'export'])
    const row = devices.items[1]
    expect(row.label).toBe('scoreboard.menu.scoreboardSettings')
    expect(row.Icon).toBeTruthy()
    expect(row.danger).toBeUndefined()
    row.onClick()
    expect(scoreboardSettings).toHaveBeenCalledTimes(1)
    expect(matchMenuSections(keyT, { ...allActions(), scoreboardSettings: undefined }).find(s => s.key === 'devices').items.map(i => i.key)).toEqual(['pins', 'export'])
  })

  it('"Scoreboard settings" is a named menu item that opens the page', () => {
    const scoreboardSettings = vi.fn()
    const enT = (key, fallback) => (typeof lookup(en, key) === 'string' ? lookup(en, key) : fallback)
    render(<MenuList buttonLabel="Match" menuTitle="Match" columns={2} sections={toMenuListSections(matchMenuSections(enT, { ...allActions(), scoreboardSettings }))} />)
    fireEvent.click(screen.getByRole('button', { name: /Match/ }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Match' })).getByRole('menuitem', { name: 'Scoreboard settings' }))
    expect(scoreboardSettings).toHaveBeenCalledTimes(1)
    // brand- and club-free in every language
    for (const [lng, dict] of Object.entries(LOCALES)) {
      expect(lookup(dict, 'scoreboard.menu.scoreboardSettings'), lng).not.toMatch(/point ?hub|kscw|ledbox/i)
    }
  })

  it('every section title and row label exists in all five languages', () => {
    const keys = new Set()
    matchMenuSections((key) => { keys.add(key); return key }, { ...allActions(), scoreboardSettings: vi.fn(), showOnScoreboard: vi.fn() })
    expect(keys.size).toBeGreaterThan(10)
    for (const [lng, dict] of Object.entries(LOCALES)) {
      for (const key of keys) {
        expect(typeof lookup(dict, key), `${lng}: ${key}`).toBe('string')
      }
    }
  })
})

describe('MenuList with sections', () => {
  // detail 1: a pointer click; 0: Enter / Space on the button
  const setup = ({ detail = 1 } = {}) => {
    const actions = allActions()
    const sections = toMenuListSections(matchMenuSections(keyT, actions))
    render(<MenuList buttonLabel="Match" menuTitle="Match" columns={2} sections={sections} />)
    fireEvent.click(screen.getByRole('button', { name: /Match/ }), { detail })
    return actions
  }

  // UI tour 14.11: getByRole('button', { name: 'Go back' }) and
  // { name: 'Corrections' } found nothing in the Match menu. The rows are
  // menu items (role menuitem, the right role inside role="menu", with arrow
  // keys), named by their visible English labels: query them as menu items.
  it('Go back and Corrections are named menu items (English as users read it)', () => {
    const actions = allActions()
    const enT = (key, fallback) => (typeof lookup(en, key) === 'string' ? lookup(en, key) : fallback)
    render(<MenuList buttonLabel="Match" menuTitle="Match" columns={2} sections={toMenuListSections(matchMenuSections(enT, actions))} />)
    fireEvent.click(screen.getByRole('button', { name: /Match/ }))
    const menu = screen.getByRole('menu', { name: 'Match' })
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Go back' }))
    expect(actions.goBack).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /Match/ }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Match' })).getByRole('menuitem', { name: 'Corrections' }))
    expect(actions.manualChanges).toHaveBeenCalledTimes(1)
  })

  it('opened from the keyboard, the first row takes the focus', () => {
    setup({ detail: 0 })
    expect(document.activeElement).toBe(screen.getAllByRole('menuitem')[0])
    fireEvent.keyDown(document, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getAllByRole('menuitem')[1])
  })

  it('draws one labelled group per section, the danger one last', () => {
    setup()
    const groups = within(screen.getByRole('menu')).getAllByRole('group')
    expect(groups.map(g => g.getAttribute('data-menu-section'))).toEqual(['info', 'corrections', 'devices', 'settings', 'end'])
    expect(groups[0]).toHaveAccessibleName('scoreboard.menu.sections.matchInfo')
    expect(within(groups[4]).getByRole('menuitem')).toHaveTextContent('scoreboard.menu.stopMatch')
  })

  it('a row runs its own handler and closes the menu', () => {
    const actions = setup()
    fireEvent.click(screen.getByRole('menuitem', { name: 'scoreboard.menu.showSanctionsResults' }))
    expect(actions.showSanctions).toHaveBeenCalledTimes(1)
    expect(actions.stopMatch).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('arrow keys move between rows across the groups; Escape closes and refocuses the button', () => {
    setup()
    const rows = screen.getAllByRole('menuitem')
    fireEvent.keyDown(document, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[0])
    fireEvent.keyDown(document, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(rows[rows.length - 1])
    fireEvent.keyDown(document, { key: 'Home' })
    expect(document.activeElement).toBe(rows[0])
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Match/ }))
  })

  it('a flat items list still works (other toolbars)', () => {
    const onClick = vi.fn()
    render(<MenuList buttonLabel="Tools" menuTitle="Tools" items={[{ header: 'Group' }, { key: 'a', label: 'Alpha', onClick }]} />)
    fireEvent.click(screen.getByRole('button', { name: /Tools/ }))
    expect(screen.getByText('Group')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Alpha' }))
    expect(onClick).toHaveBeenCalled()
  })
})

describe('SanctionsResultsModal', () => {
  const ev = (seq, setIndex, type, payload) => ({ id: seq, seq, setIndex, type, payload, ts: new Date(2026, 0, 1, 10, 0, seq).toISOString() })
  const baseData = (over = {}) => ({
    match: { status: 'live', sanctions: { improperRequestAway: true }, remarks: 'Floor wiped', bestOf: 5, ...(over.match || {}) },
    homeTeam: { name: 'Home Club', color: '#ef4444' },
    awayTeam: { name: 'Away Club', color: '#3b82f6' },
    sets: over.sets || [
      { id: 's1', index: 1, homePoints: 25, awayPoints: 20, finished: true, startTime: '2026-01-01T10:00:00Z', endTime: '2026-01-01T10:24:00Z' },
      { id: 's2', index: 2, homePoints: 3, awayPoints: 1, finished: false, startTime: '2026-01-01T10:28:00Z' }
    ],
    events: [
      ev(1, 1, 'point', { team: 'home' }),
      ev(2, 1, 'point', { team: 'away' }),
      ev(3, 1, 'sanction', { team: 'away', type: 'warning', playerNumber: 7 }),
      ev(4, 1, 'timeout', { team: 'home' }),
      ev(5, 2, 'point', { team: 'home' }),
      ev(6, 2, 'sanction', { team: 'home', type: 'delay_penalty' }),
      ev(7, 2, 'sanction', { team: 'home', type: 'expulsion', role: 'Coach' }),
      ev(8, 2, 'sanction', { team: 'away', type: 'improper_request' })
    ]
  })

  it('lists every sanction with its cards, person, team, set and score', () => {
    render(<SanctionsResultsModal open onClose={() => {}} data={baseData()} teamAKey="home" leftIsHome onSign={() => {}} />)
    const rows = document.querySelectorAll('[data-sanction-row]')
    // the improper request is the crossed box, not a row
    expect([...rows].map(r => r.getAttribute('data-sanction-row'))).toEqual(['warning', 'delay_penalty', 'expulsion'])
    expect(rows[0]).toHaveTextContent('Warning')
    expect(rows[0]).toHaveTextContent('#7')
    expect(rows[0]).toHaveTextContent('B') // away is team B
    expect(rows[0]).toHaveTextContent('1:1') // away 1 : home 1 when warned
    expect(rows[1]).toHaveTextContent('Team')
    expect(rows[2]).toHaveTextContent('C')
    expect(rows[0].querySelector('[data-sanction="warning"]')).not.toBeNull()
    expect(rows[2].querySelector('[data-sanction="expulsion"]')).not.toBeNull()
    expect(document.querySelectorAll('[data-improper-request="yes"]')).toHaveLength(1)
    expect(screen.getByText('Floor wiped')).toBeInTheDocument()
  })

  it('shows the played sets from the current sides while the match runs', () => {
    render(<SanctionsResultsModal open onClose={() => {}} data={baseData()} teamAKey="home" leftIsHome onSign={() => {}} />)
    const set1 = document.querySelector('[data-set-row="1"]')
    expect(set1).toHaveTextContent('25')
    expect(set1).toHaveTextContent("24'")
    expect(document.querySelector('[data-set-row="2"]')).toHaveTextContent('3')
  })

  it('the set in play has no winner yet: W stays 0 on both sides', () => {
    render(<SanctionsResultsModal open onClose={() => {}} data={baseData()} teamAKey="home" leftIsHome onSign={() => {}} />)
    // Set | T S W P | Dur | P W S T
    const cells = (i) => [...document.querySelector(`[data-set-row="${i}"]`).querySelectorAll('td')].map(td => td.textContent)
    expect(cells(1)[3]).toBe('1') // home won set 1
    expect(cells(1)[7]).toBe('0')
    expect(cells(2)[3]).toBe('0') // home leads 3:1 in set 2, not won
    expect(cells(2)[7]).toBe('0')
  })

  it('a long club name wraps inside the results table instead of widening it', () => {
    const data = baseData()
    data.homeTeam = { ...data.homeTeam, name: 'Volleyballclub Kantonsschule Musterhausen Damen 1' }
    render(<SanctionsResultsModal open onClose={() => {}} data={data} teamAKey="home" leftIsHome onSign={() => {}} />)
    const table = document.querySelector('[data-set-row="1"]').closest('table')
    expect(table.style.tableLayout).toBe('fixed')
    const head = screen.getByText('Volleyballclub Kantonsschule Musterhausen Damen 1').closest('th')
    expect(head.style.whiteSpace).toBe('normal')
  })

  it('shows the totals and the captains\' sign buttons once the match is over', () => {
    const onSign = vi.fn()
    const data = baseData({ match: { status: 'ended' } })
    render(<SanctionsResultsModal open onClose={() => {}} data={data} teamAKey="home" leftIsHome onSign={onSign} />)
    expect(document.querySelector('[data-set-row]')).toBeNull()
    const sign = screen.getAllByRole('button', { name: en.scoreboard.sign })
    fireEvent.click(sign[1])
    expect(onSign).toHaveBeenCalledWith('away-captain')
  })

  it('renders nothing when closed', () => {
    const { container } = render(<SanctionsResultsModal open={false} onClose={() => {}} data={baseData()} teamAKey="home" leftIsHome onSign={() => {}} />)
    expect(container).toBeEmptyDOMElement()
  })
})
