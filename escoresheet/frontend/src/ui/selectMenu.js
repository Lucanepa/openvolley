// The list of every native <select>, in the app's own look (owner 29.12.2026).
//
// The browser draws that list itself: black on a dark Linux desktop, white in
// Chrome, another one in the Mac app. Here a press on a select opens our panel
// instead. The <select> stays the control: its value, `change` event, label,
// form behaviour and tests are as before, and so are all call sites.
//
// Only a press (mouse or tap) opens the panel. From the keyboard the browser's
// own list opens, which screen readers know. iPhone and iPad keep Apple's
// picker: it does not open on mousedown, so it cannot be held back here.
const GAP = 4
const MARGIN = 8
const MAX_HEIGHT = 340

let current = null // { select, panel, options, active }

const isApplePicker = () => /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)

export function closeSelectMenu() {
  if (!current) return
  const { select, panel } = current
  current = null
  panel.remove()
  select.removeAttribute('data-menu-open')
}

function setActive(i, scroll = true) {
  current.options.forEach(({ row }, n) => row.toggleAttribute('data-active', n === i))
  current.active = i
  if (scroll) current.options[i]?.row.scrollIntoView?.({ block: 'nearest' })
}

function choose(i) {
  const { select, options } = current
  const option = options[i]?.option
  closeSelectMenu()
  if (!option || option.disabled || option.selected) return
  select.selectedIndex = option.index
  select.dispatchEvent(new Event('input', { bubbles: true }))
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

function place() {
  const { select, panel } = current
  const a = select.getBoundingClientRect()
  const below = window.innerHeight - a.bottom - GAP - MARGIN
  const above = a.top - GAP - MARGIN
  panel.style.minWidth = `${a.width}px`
  panel.style.maxHeight = `${MAX_HEIGHT}px`
  const up = panel.offsetHeight > below && above > below
  panel.style.maxHeight = `${Math.max(80, Math.min(MAX_HEIGHT, up ? above : below))}px`
  const left = Math.max(MARGIN, Math.min(a.left, window.innerWidth - panel.offsetWidth - MARGIN))
  panel.style.left = `${left}px`
  panel.style.top = `${up ? a.top - GAP - panel.offsetHeight : a.bottom + GAP}px`
}

function openSelectMenu(select) {
  const panel = document.createElement('div')
  panel.className = 'ov-select-menu'
  panel.setAttribute('role', 'listbox')
  const label = select.getAttribute('aria-label')
  if (label) panel.setAttribute('aria-label', label)
  const options = []
  for (const option of select.options) {
    if (option.hidden) continue
    const group = option.parentElement
    if (group.tagName === 'OPTGROUP' && group.firstElementChild === option) {
      const head = document.createElement('div')
      head.className = 'ov-select-menu__group'
      head.textContent = group.label
      panel.append(head)
    }
    const row = document.createElement('div')
    row.className = 'ov-select-menu__option'
    row.setAttribute('role', 'option')
    row.setAttribute('aria-selected', String(option.selected))
    if (option.disabled) row.setAttribute('aria-disabled', 'true')
    row.textContent = option.label.trim() || '–'
    panel.append(row)
    options.push({ option, row })
  }
  if (!options.length) return
  document.body.append(panel)
  select.setAttribute('data-menu-open', '')
  current = { select, panel, options, active: -1 }
  place()
  setActive(options.findIndex(({ option }) => option.selected))
  select.focus({ preventScroll: true })
}

const rowIndex = (target) => current.options.findIndex(({ row }) => row === target)

function onMouseDown(e) {
  if (current?.panel.contains(e.target)) { e.preventDefault(); e.stopPropagation(); return }
  const was = current?.select
  closeSelectMenu()
  const select = e.target.closest?.('select')
  if (!select || e.button !== 0 || select.disabled || select.multiple || select.size > 1 || isApplePicker()) return
  e.preventDefault()
  if (select !== was) openSelectMenu(select)
}

function onKeyDown(e) {
  if (!current) return
  const { options, active } = current
  const move = (from, step) => {
    for (let i = from; i >= 0 && i < options.length; i += step) if (!options[i].option.disabled) return setActive(i)
  }
  if (e.key === 'Tab') return closeSelectMenu()
  if (e.key === 'Escape') closeSelectMenu()
  else if (e.key === 'Enter' || e.key === ' ') choose(active)
  else if (e.key === 'ArrowDown') move(active + 1, 1)
  else if (e.key === 'ArrowUp') move(active - 1, -1)
  else if (e.key === 'Home') move(0, 1)
  else if (e.key === 'End') move(options.length - 1, -1)
  else if (e.key.length === 1) {
    const hit = (o) => !o.option.disabled && o.option.label.trim().toLowerCase().startsWith(e.key.toLowerCase())
    const next = options.findIndex((o, i) => i > active && hit(o))
    move(next >= 0 ? next : options.findIndex(hit), 1)
  } else return
  // the dialog around the select must not close on this Escape, nor the
  // scoring shortcuts react
  e.preventDefault()
  e.stopImmediatePropagation()
}

export function installSelectMenu() {
  if (typeof window === 'undefined' || window.__ovSelectMenu) return
  window.__ovSelectMenu = true
  // on window, in the capture phase: before any "tap outside closes" handler
  const inPanel = (fn) => (e) => { if (current?.panel.contains(e.target)) { e.stopPropagation(); fn?.(e) } }
  window.addEventListener('mousedown', onMouseDown, true)
  window.addEventListener('keydown', onKeyDown, true)
  for (const type of ['pointerdown', 'pointerup', 'mouseup', 'touchstart', 'touchend']) {
    window.addEventListener(type, inPanel(), { capture: true, passive: true })
  }
  window.addEventListener('click', inPanel((e) => {
    const i = rowIndex(e.target)
    if (i >= 0 && !current.options[i].option.disabled) choose(i)
  }), true)
  window.addEventListener('mouseover', inPanel((e) => {
    const i = rowIndex(e.target)
    if (i >= 0 && !current.options[i].option.disabled) setActive(i, false)
  }), true)
  window.addEventListener('scroll', (e) => { if (current && !current.panel.contains(e.target)) closeSelectMenu() }, true)
  window.addEventListener('resize', closeSelectMenu)
  window.addEventListener('blur', closeSelectMenu)
}

installSelectMenu()
