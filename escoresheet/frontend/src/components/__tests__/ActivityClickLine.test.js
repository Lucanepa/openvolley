// The Activity tab's line for a technical log row (db/068 click_log): what
// was tapped, the key, the dialog, the action or the page, after the tool.
import { describe, it, expect } from 'vitest'
import { clickLine } from '../manage/ActivityPanel'

const row = (kind, d, tool = 'manager') => ({ source: 'click', kind, data: { tool, sid: 'abc', seq: 1, a: 1, d } })

describe('clickLine', () => {
  it('names what the line is about', () => {
    expect(clickLine(row('ui.click', { tag: 'button', id: 'save-club' }))).toBe('manager · save-club')
    expect(clickLine(row('ui.key', { key: 'Enter', mods: ['ctrl'] }, 'scorer'))).toBe('scorer · ctrl+Enter')
    expect(clickLine(row('dialog.open', { title: 'Confirm time-out' }))).toBe('manager · Confirm time-out')
    expect(clickLine(row('action.commit', { key: 'point' }))).toBe('manager · point')
    expect(clickLine(row('page.load', { url: '/manager/' }))).toBe('manager · /manager/')
    expect(clickLine(row('page.error', { message: 'boom' }))).toBe('manager · boom')
    expect(clickLine({ kind: 'ui.click', data: {} })).toBe('')
  })
})
