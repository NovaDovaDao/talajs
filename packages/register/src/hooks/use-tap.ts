import { type PointerEvent, useRef } from 'react'

/** A tap moves less than this (px)… */
export const TAP_SLOP = 10
/** …and is shorter than this (ms). Longer is a long press, which never adds. */
export const TAP_MAX_MS = 500

/**
 * Handlers for a deliberate tap. Touch screens start a scroll with a pointerdown on whatever is
 * under the finger; a plain `onClick` would then add the tile the scroll began on. Here, only a
 * short press that stays put counts. Keyboard activation (Enter, Space) still works.
 */
export function useTap(onTap: () => void) {
  const start = useRef<{ x: number; y: number; t: number; id: number } | null>(null)
  const cancel = () => {
    start.current = null
  }
  return {
    onPointerDown(e: PointerEvent) {
      if (e.button !== 0) return
      start.current = { x: e.clientX, y: e.clientY, t: e.timeStamp, id: e.pointerId }
    },
    onPointerMove(e: PointerEvent) {
      const s = start.current
      if (!s || s.id !== e.pointerId) return
      if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > TAP_SLOP) cancel()
    },
    onPointerUp(e: PointerEvent) {
      const s = start.current
      cancel()
      if (!s || s.id !== e.pointerId) return
      if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > TAP_SLOP) return
      if (e.timeStamp - s.t > TAP_MAX_MS) return
      onTap()
    },
    // The browser took the gesture over (a scroll): never a tap.
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    // A long press opens no context menu on tiles.
    onContextMenu(e: { preventDefault(): void }) {
      e.preventDefault()
    },
    // Pointer clicks are handled above; `detail === 0` is a keyboard click.
    onClick(e: { detail: number }) {
      if (e.detail === 0) onTap()
    },
  }
}
