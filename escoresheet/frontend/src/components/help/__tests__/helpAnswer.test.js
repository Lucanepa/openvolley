// An answer as blocks (helpAnswer.js): one paragraph as before, a guide's
// lines as steps, points and paragraphs.
import { describe, it, expect } from 'vitest'
import { answerBlocks } from '../helpAnswer'

describe('answerBlocks', () => {
  it('a text without line breaks is one paragraph, as every answer was', () => {
    expect(answerBlocks('Open the menu (☰) and tap “Connect tablets”.')).toEqual([{ type: 'p', text: 'Open the menu (☰) and tap “Connect tablets”.' }])
    // a sentence that only starts with a number stays a paragraph
    expect(answerBlocks('5173 and 8080 are the ports.')).toEqual([{ type: 'p', text: '5173 and 8080 are the ports.' }])
    expect(answerBlocks('')).toEqual([])
    expect(answerBlocks(undefined)).toEqual([])
  })

  it('numbered lines are one list of steps, with the text before it as a paragraph', () => {
    expect(answerBlocks('Once:\n1. Install.\n2. Sign in.\n3. Practise.')).toEqual([
      { type: 'p', text: 'Once:' },
      { type: 'ol', start: 1, items: ['Install.', 'Sign in.', 'Practise.'] }
    ])
  })

  it('points (• or -) are one list, blank lines and spaces are left out', () => {
    expect(answerBlocks('• Same network.\n\n  • The page does not load.  \n- A dash too.')).toEqual([
      { type: 'ul', items: ['Same network.', 'The page does not load.', 'A dash too.'] }
    ])
  })

  it('a list after a paragraph after a list makes three blocks; a list keeps its first number', () => {
    expect(answerBlocks('3. Third.\n4. Fourth.\nThen:\n• a point')).toEqual([
      { type: 'ol', start: 3, items: ['Third.', 'Fourth.'] },
      { type: 'p', text: 'Then:' },
      { type: 'ul', items: ['a point'] }
    ])
  })
})
