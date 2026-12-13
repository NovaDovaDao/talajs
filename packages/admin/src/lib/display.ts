import type { DisplayChannel, DisplayState } from '@talajs/register'
import { useCallback, useEffect, useState } from 'react'

/**
 * The customer display in the admin: a second browser window (on a monitor facing the customer)
 * that the register talks to over a `BroadcastChannel`. Both must be in the same browser on the
 * same computer. The channel is named with a random pairing key from the display's URL, so two
 * registers in one browser never show on each other's display.
 */

export type DisplayMessage =
  | { type: 'state'; state: DisplayState }
  /** The display opened (or reloaded) and wants the current state. */
  | { type: 'hello' }
  /** The register stopped using this display. */
  | { type: 'bye' }

export const channelName = (key: string) => `tala-display:${key}`

/** The display page's address for a key. The key is in the hash: it never reaches a server. */
export const displayUrl = (key: string) => new URL(`display#${key}`, document.baseURI).href

function newKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return btoa(String.fromCharCode(...bytes)).replace(/[+/=]/g, (c) =>
    c === '+' ? '-' : c === '/' ? '_' : '',
  )
}

/** A channel that remembers the last state, so a display that opens late catches up. */
export function broadcastDisplay(key: string): DisplayChannel & { close(): void; end(): void } {
  const channel = new BroadcastChannel(channelName(key))
  let last: DisplayState | null = null
  channel.onmessage = (e: MessageEvent<DisplayMessage>) => {
    if (e.data.type === 'hello' && last) channel.postMessage({ type: 'state', state: last })
  }
  return {
    send(state) {
      last = state
      try {
        channel.postMessage({ type: 'state', state } satisfies DisplayMessage)
      } catch {
        // A display is never worth failing a sale over.
      }
    },
    /** Leaving the register page: the display keeps showing the last state. */
    close() {
      channel.close()
    },
    /** Turned off: the display says so. */
    end() {
      channel.postMessage({ type: 'bye' } satisfies DisplayMessage)
    },
  }
}

/**
 * The register's display, per store: `open()` opens (or focuses) the display window, and the
 * pairing survives a reload of the register.
 */
export function useCustomerDisplay(storeId: string | null) {
  const storageKey = `tala-display:${storeId ?? 'none'}`
  const [key, setKey] = useState<string | null>(() => sessionStorage.getItem(storageKey))
  const [channel, setChannel] = useState<ReturnType<typeof broadcastDisplay> | null>(null)

  useEffect(() => {
    setKey(sessionStorage.getItem(storageKey))
  }, [storageKey])
  useEffect(() => {
    if (!key || typeof BroadcastChannel === 'undefined') return
    const c = broadcastDisplay(key)
    setChannel(c)
    return () => {
      c.close()
      setChannel(null)
    }
  }, [key])

  const open = useCallback(() => {
    const k = key ?? newKey()
    if (!key) {
      sessionStorage.setItem(storageKey, k)
      setKey(k)
    }
    // Named, so a second click focuses the window that's already open.
    window.open(displayUrl(k), `tala-display-${k}`, 'popup,width=1280,height=800')
  }, [key, storageKey])

  const stop = useCallback(() => {
    channel?.end()
    sessionStorage.removeItem(storageKey)
    setKey(null)
  }, [channel, storageKey])

  return { channel, open, stop, paired: !!key }
}
