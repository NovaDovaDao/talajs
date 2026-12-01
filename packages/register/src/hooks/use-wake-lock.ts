import { useEffect } from 'react'

/**
 * Keep the screen on while `active`, where the browser allows it (the Screen Wake Lock API).
 * The lock drops when the page is hidden, so it's taken again when the page comes back.
 */
export function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return
    let lock: WakeLockSentinel | null = null
    let stopped = false
    const take = async () => {
      if (document.visibilityState !== 'visible' || stopped) return
      try {
        lock = await navigator.wakeLock.request('screen')
      } catch {
        // Denied (battery saver, no user gesture yet): the screen just follows its timeout.
      }
    }
    void take()
    document.addEventListener('visibilitychange', take)
    return () => {
      stopped = true
      document.removeEventListener('visibilitychange', take)
      void lock?.release().catch(() => {})
    }
  }, [active])
}
