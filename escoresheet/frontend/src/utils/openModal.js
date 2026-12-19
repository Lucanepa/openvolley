// "Is a dialog open?" for the whole app: a modal ([aria-modal="true"]) counts
// only while it is on screen. The tablet header menu stays mounted but hidden
// while closed (MainHeader, MenuPopover keepMounted) and must not count: it
// swallowed Android Back and blocked the scoring keys.

/** Neither the element nor a parent is display:none / visibility:hidden. */
export function isShown(el, view = el?.ownerDocument?.defaultView) {
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    const s = view?.getComputedStyle?.(n)
    if (s && (s.display === 'none' || s.visibility === 'hidden')) return false
  }
  return true
}

/** The modals on screen, in document order (the newest last). */
export function shownModals(doc = globalThis.document) {
  return [...(doc?.querySelectorAll?.('[aria-modal="true"]') || [])].filter((m) => isShown(m, doc.defaultView))
}

/** True while a modal is on screen. */
export const openModalShown = (doc = globalThis.document) => shownModals(doc).length > 0
