import { useSyncExternalStore } from 'react'

/** Whether a media query matches, kept up to date. */
export function useMedia(query: string) {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(query)
      mql.addEventListener('change', onChange)
      return () => mql.removeEventListener('change', onChange)
    },
    () => window.matchMedia(query).matches,
    () => false,
  )
}

/** Landscape tablets and wider: the cart is a column beside the items. */
export const WIDE = '(min-width: 1024px)'
/** Wider than a phone: sheets become centred dialogs. */
export const NOT_PHONE = '(min-width: 640px)'
