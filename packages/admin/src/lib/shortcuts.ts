import { useEffect, useRef } from 'react'

/** Typing into a field: single-key shortcuts must not fire. */
const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))

const dialogOpen = () => document.querySelector('[role="dialog"], [role="alertdialog"]') !== null

/** The page's own search field (`data-page-search`), if it has one on screen. */
export function focusPageSearch(): boolean {
  const field = [...document.querySelectorAll<HTMLElement>('[data-page-search]')].find(
    (el) => el.offsetParent !== null,
  )
  if (!field) return false
  field.focus()
  if (field instanceof HTMLInputElement) field.select()
  return true
}

/**
 * The admin's keyboard shortcuts:
 * - ⌘K / Ctrl+K: the command palette, from anywhere.
 * - `/`: the page's search field. `?`: the list of shortcuts.
 * - `g` then a letter: go to a page (`goTo` returns false for a letter that isn't one).
 */
export function useShortcuts({
  onPalette,
  onHelp,
  goTo,
}: {
  onPalette: () => void
  onHelp: () => void
  goTo: ((key: string) => boolean) | null
}) {
  const handlers = useRef({ onPalette, onHelp, goTo })
  handlers.current = { onPalette, onHelp, goTo }

  useEffect(() => {
    let pendingG = 0
    const onKeyDown = (e: KeyboardEvent) => {
      const h = handlers.current
      if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey) && !e.altKey) {
        e.preventDefault()
        h.onPalette()
        return
      }
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
      if (typing(e.target) || dialogOpen()) return

      if (pendingG && Date.now() - pendingG < 1500) {
        pendingG = 0
        if (h.goTo?.(e.key.toLowerCase())) e.preventDefault()
        return
      }
      pendingG = 0
      if (e.key === '/') {
        if (focusPageSearch()) e.preventDefault()
      } else if (e.key === '?') {
        e.preventDefault()
        h.onHelp()
      } else if (e.key === 'g' && h.goTo) {
        pendingG = Date.now()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}

/** ⌘ on Apple devices, Ctrl elsewhere. */
export const MOD =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl'
