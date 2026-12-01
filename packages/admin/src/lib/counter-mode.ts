import { useCallback, useSyncExternalStore } from 'react'

const KEY = 'tala-admin:counter-mode'
const listeners = new Set<() => void>()

/**
 * Counter mode: the register full screen, without the admin's navigation. Remembered per
 * device, so a counter tablet stays in it across reloads.
 */
export function useCounterMode() {
  const on = useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => localStorage.getItem(KEY) === '1',
  )
  const set = useCallback((value: boolean) => {
    if (value) localStorage.setItem(KEY, '1')
    else localStorage.removeItem(KEY)
    for (const l of listeners) l()
    // Full screen needs a tap; it's a bonus where the browser allows it.
    if (value && !document.fullscreenElement) {
      void document.documentElement.requestFullscreen?.().catch(() => {})
    } else if (!value && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
    }
  }, [])
  return [on, set] as const
}
