// An answer of the help as blocks: most answers are one paragraph; a guide
// (the hall server's, Tablets in the hall with the desktop app) has one line
// per step. A line "1. …" is a numbered step, "• …" a point; other lines are
// paragraphs. Consecutive steps (points) make one list. Plain data: the
// "?" panel renders it (FAQItem); the website gets the text as it is
// (scripts/export-help.mjs).

const STEP = /^(\d{1,2})\.\s+(\S.*)$/
const POINT = /^[•–-]\s+(\S.*)$/

/**
 * [{ type: 'p', text } | { type: 'ol', start, items } | { type: 'ul', items }]
 * for an answer; one paragraph for a text without line breaks, [] for none.
 */
export function answerBlocks(text) {
  const lines = String(text ?? '').split('\n').map(l => l.trim()).filter(Boolean)
  const blocks = []
  for (const line of lines) {
    const step = STEP.exec(line)
    const point = step ? null : POINT.exec(line)
    const last = blocks[blocks.length - 1]
    if (step) {
      if (last?.type === 'ol') last.items.push(step[2])
      else blocks.push({ type: 'ol', start: Number(step[1]), items: [step[2]] })
    } else if (point) {
      if (last?.type === 'ul') last.items.push(point[1])
      else blocks.push({ type: 'ul', items: [point[1]] })
    } else {
      blocks.push({ type: 'p', text: line })
    }
  }
  return blocks
}
