import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Lightbulb } from 'lucide-react'
import { cn } from '../../ui/cn.js'
import { Button, FOCUS_RING } from '../../ui/Button.jsx'
import { answerBlocks } from './helpAnswer'

// One question in the help sheet: a flat row (no card), the question in
// stone-800, the answer in stone-600 under it, and "Show me" as a kit ghost
// button. Rendered inside the panel's `.ov-kit` box.
/**
 * Whether the page has the "Show me" target now (SpotlightOverlay rings the
 * first one): no button that could only say "not visible" (the roster
 * editor's targets on Match setup's main page, Corrections' on the match end).
 */
export function helpTargetShown(helpId) {
  if (typeof document === 'undefined') return false
  return !!document.querySelector(`[data-help-id="${helpId}"]`)
}

/**
 * The answer: one paragraph as before, or a guide's lines (helpAnswer.js):
 * its numbered steps and points as lists, the other lines as paragraphs.
 */
function Answer({ text }) {
  const label = <span className="font-semibold text-emerald-700">A: </span>
  const blocks = answerBlocks(text)
  if (blocks.length <= 1 && (!blocks[0] || blocks[0].type === 'p')) {
    return <>{label}{text}</>
  }
  return (
    <div data-testid="help-answer-blocks" className="space-y-1.5">
      {blocks[0].type !== 'p' && <div>{label}</div>}
      {blocks.map((block, i) => {
        if (block.type === 'p') return <p key={i}>{i === 0 && label}{block.text}</p>
        const List = block.type === 'ol' ? 'ol' : 'ul'
        return (
          <List
            key={i}
            start={block.type === 'ol' && block.start !== 1 ? block.start : undefined}
            className={cn('space-y-1 pl-5 marker:text-stone-400', block.type === 'ol' ? 'list-decimal marker:font-semibold' : 'list-disc')}
          >
            {block.items.map((item, j) => <li key={j} className="pl-0.5">{item}</li>)}
          </List>
        )
      })}
    </div>
  )
}

// defaultOpen: the question a link opened the panel on (ContextualHelpPanel
// openQuestion): open, and scrolled into view
export default function FAQItem({ questionKey, answerKey, helpId, tooltipKey, onShowMe, defaultOpen = false }) {
  const { t } = useTranslation()
  const [isOpen, setIsOpen] = useState(defaultOpen)
  const rowRef = useRef(null)

  useEffect(() => {
    if (defaultOpen) rowRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [defaultOpen])

  return (
    <div ref={rowRef} data-question-key={questionKey}>
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        className={cn('flex min-h-12 w-full items-start gap-2 rounded-lg px-2 py-3 text-left text-sm font-medium text-stone-800 transition-colors hover:bg-stone-50', FOCUS_RING)}
      >
        <span className="shrink-0 font-semibold text-stone-400">Q:</span>
        <span className="flex-1">{t(questionKey)}</span>
        <ChevronDown size={14} aria-hidden="true" className={cn('mt-0.5 shrink-0 text-stone-400 transition-transform', isOpen && 'rotate-180')} />
      </button>
      {isOpen && (
        <div className="px-2 pb-3 pl-8 text-sm leading-relaxed text-stone-600">
          <Answer text={t(answerKey)} />

          {helpId && onShowMe && helpTargetShown(helpId) && (
            <div className="mt-2.5">
              <Button
                variant="ghost"
                size="sm"
                icon={Lightbulb}
                onClick={(e) => {
                  e.stopPropagation()
                  onShowMe(helpId, tooltipKey)
                }}
              >
                {t('contextHelp.showMe', 'Show me')}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
