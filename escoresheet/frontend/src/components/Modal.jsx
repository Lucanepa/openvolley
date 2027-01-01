import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { IconButton } from '../ui/IconButton.jsx'
import { DialogHelpButton } from './help/HelpButton.jsx'

// The app's legacy modal shell, on the volleyui recipe (kit Modal, plain layout):
// stone-900/50 scrim with blur, white rounded-2xl panel with shadow-2xl, a
// text-lg title and the round × close button. The API and behaviour are
// unchanged on purpose: the backdrop swallows taps and never closes the modal
// (scoring screens depend on that), there is no Escape handling, and
// `width`, `position`, `customStyle` and `zIndex` work as before. `panelStyle`
// adds to the centred panel's style (a large dialog's own maxHeight).
// `helpScreen` puts a help button beside the close: it opens the help panel on
// that screen (components/help/helpSections.js).
//
// Children are NOT wrapped in `.ov-kit`: they are legacy views (lineup grid,
// set-end readouts...) that rely on the legacy element rules. Only the close
// button sits in its own `.ov-kit` box, so the legacy `button` rule (scoring
// green) cannot reach it.
const OVERLAY = 'no-print fixed inset-0 bg-stone-900/50 backdrop-blur-sm'
const PANEL = 'bg-white rounded-2xl shadow-2xl p-5 max-h-[85vh] phone-wide:max-h-[calc(var(--ov-vh100)-1rem)] overflow-auto text-stone-800'

/** The overlay's padding that centres its panel in the left or right half. */
export const halfOverlay = (side) => (side === 'left' ? { paddingRight: '50vw' } : side === 'right' ? { paddingLeft: '50vw' } : null)

// Open modals, oldest first. Escape answers for the topmost one only, and
// only where that one asks for it (closeOnEscape): a decision dialog on top
// of an Options dialog is not closed by Escape, and neither is the one below.
const openLayers = []

export default function Modal({ title, open, onClose, children, width = 800, hideCloseButton = false, position = 'center', customStyle = {}, zIndex = 1000, panelStyle = null, helpScreen = null, closeOnEscape = false }) {
  const { t } = useTranslation()
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!open) return undefined
    const layer = { closeOnEscape }
    openLayers.push(layer)
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (openLayers[openLayers.length - 1] !== layer || !layer.closeOnEscape) return
      e.preventDefault()
      e.stopPropagation()
      closeRef.current?.()
    }
    // capture on window: the scorer's own Escape keys do not act as well
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      const i = openLayers.indexOf(layer)
      if (i >= 0) openLayers.splice(i, 1)
    }
  }, [open, closeOnEscape])

  if (!open) return null

  // Modal dimensions should NOT be scaled - scaling is for scoreboard content, not UI chrome
  // clear of the notch of a phone held sideways (100vw counts it)
  const modalWidth = width === 'auto' ? 'auto' : `min(95vw,${width}px,calc(100vw - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)))`

  // Stop all clicks/touches on backdrop to prevent interaction with elements behind modal
  const handleBackdropClick = (e) => {
    e.stopPropagation()
    e.preventDefault()
  }

  const closeLabel = t('modal.close', 'Close')
  const header = (title || !hideCloseButton || helpScreen) && (
    <div className="flex items-start justify-between gap-3 mb-3">
      <h3 className="m-0 min-w-0 pt-1.5 text-lg font-bold leading-snug text-stone-900">{title}</h3>
      {(helpScreen || !hideCloseButton) && (
        <span className="ov-kit -mr-2 -mt-1 flex shrink-0 items-center">
          {helpScreen && <DialogHelpButton screen={helpScreen} />}
          {/* data-modal-close: Android's Back closes the modal with it (appLifecycle.js) */}
          {!hideCloseButton && <IconButton variant="close" label={closeLabel} icon={X} onClick={onClose} data-modal-close="" />}
        </span>
      )}
    </div>
  )

  // For custom positioning, the parent div will handle it
  if (position === 'custom') {
    return (
      <div
        className={OVERLAY}
        style={{ zIndex, pointerEvents: 'auto' }}
        onClick={handleBackdropClick}
        onTouchStart={handleBackdropClick}
      >
        <div
          role="dialog"
          aria-modal="true"
          className={PANEL}
          style={{ width: modalWidth, ...customStyle }}
          onClick={(e) => e.stopPropagation()}
        >
          {header}
          {children}
        </div>
      </div>
    )
  }

  // Regular positioning; 'left' / 'right': in the middle of that half of the
  // screen (a team's own side of the court)
  const half = position === 'left' || position === 'right'
  const halfPanel = half ? { maxWidth: 'calc(50vw - 24px)' } : null

  return (
    <div
      className={`${OVERLAY} flex items-center justify-center`}
      style={{ zIndex, ...halfOverlay(position) }}
      onClick={handleBackdropClick}
      onTouchStart={handleBackdropClick}
    >
      <div
        role="dialog"
        aria-modal="true"
        className={PANEL}
        style={{ width: modalWidth, ...halfPanel, ...panelStyle }}
        onClick={(e) => e.stopPropagation()}
      >
        {header}
        {children}
      </div>
    </div>
  )
}
