import { CustomerDisplay, type DisplayState, useWakeLock } from '@talajs/register'
import { Button } from '@talajs/ui/components/button'
import { QrCode } from '@talajs/ui/components/qr-code'
import { Maximize2, MonitorOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { channelName, type DisplayMessage } from '@/lib/display'

/**
 * The customer display window. It needs no sign-in: everything it shows comes from the register
 * that opened it, over a channel named by the key in the URL's hash.
 */
export function Display() {
  const key = window.location.hash.slice(1)
  const [state, setState] = useState<DisplayState | undefined>()
  const [ended, setEnded] = useState(false)
  const [full, setFull] = useState(!!document.fullscreenElement)
  useWakeLock(true)

  useEffect(() => {
    if (!key || typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel(channelName(key))
    channel.onmessage = (e: MessageEvent<DisplayMessage>) => {
      if (e.data.type === 'state') {
        setEnded(false)
        setState(e.data.state)
      }
      if (e.data.type === 'bye') setEnded(true)
    }
    channel.postMessage({ type: 'hello' } satisfies DisplayMessage)
    return () => channel.close()
  }, [key])

  useEffect(() => {
    const onChange = () => setFull(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  if (!key || ended) {
    return (
      <main className="flex h-svh flex-col items-center justify-center gap-3 p-8 text-center">
        <MonitorOff className="size-10 text-muted-foreground" />
        <h1 className="text-2xl font-semibold">
          {ended ? 'The register closed this display' : 'Open this from the register'}
        </h1>
        <p className="max-w-md text-muted-foreground">
          On the register, tap Customer display. It opens here in a new window, in the same browser.
        </p>
      </main>
    )
  }

  return (
    <main className="relative h-svh overflow-hidden bg-background text-foreground">
      <CustomerDisplay state={state} renderQr={(url) => <QrCode value={url} />} />
      {!full && document.fullscreenEnabled && (
        <Button
          variant="outline"
          size="sm"
          className="absolute top-3 right-3"
          onClick={() => void document.documentElement.requestFullscreen()}
        >
          <Maximize2 /> Full screen
        </Button>
      )}
    </main>
  )
}
