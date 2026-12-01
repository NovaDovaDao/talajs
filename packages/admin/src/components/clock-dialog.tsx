import type { ClockEventKind, PunchResult, Tenant } from '@talajs/contracts'
import { Badge } from '@talajs/ui/components/badge'
import { Button } from '@talajs/ui/components/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@talajs/ui/components/dialog'
import { Spinner } from '@talajs/ui/components/spinner'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Clock, Delete } from 'lucide-react'
import { useCallback, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { errorMessage, useResource } from '@/lib/queries'
import { useApp, useTenant } from '@/lib/session'

/** Who rings up sales on this browser's register: the last person to clock in here. */
export interface OnRegister {
  id: string
  name: string
}

const key = (tenantId: string, storeId: string) => `tala-admin:on-register:${tenantId}:${storeId}`
const listeners = new Set<() => void>()
const notify = () => {
  for (const l of listeners) l()
}

function read(k: string): OnRegister | null {
  try {
    return JSON.parse(localStorage.getItem(k) ?? 'null') as OnRegister | null
  } catch {
    return null
  }
}

/** The person on this register (for sales attribution), kept per store in this browser. */
export function useOnRegister(storeId: string | null) {
  const { tenantId } = useTenant()
  const k = storeId ? key(tenantId, storeId) : null
  const raw = useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => (k ? localStorage.getItem(k) : null),
  )
  const set = useCallback(
    (who: OnRegister | null) => {
      if (!k) return
      if (who) localStorage.setItem(k, JSON.stringify(who))
      else localStorage.removeItem(k)
      notify()
    },
    [k],
  )
  return [raw && k ? read(k) : null, set] as const
}

const ACTIONS: { kind: ClockEventKind; label: string; variant: 'default' | 'outline' }[] = [
  { kind: 'CLOCK_IN', label: 'Clock in', variant: 'default' },
  { kind: 'BREAK_START', label: 'Start break', variant: 'outline' },
  { kind: 'BREAK_END', label: 'End break', variant: 'outline' },
  { kind: 'CLOCK_OUT', label: 'Clock out', variant: 'default' },
]

const hm = (minutes: number) => `${Math.floor(minutes / 60)} h ${minutes % 60} min`

function describe(r: PunchResult, timezone: string) {
  const at = new Intl.DateTimeFormat(undefined, { timeStyle: 'short', timeZone: timezone }).format(
    new Date(r.event.at),
  )
  const name = r.staff.displayName
  switch (r.event.kind) {
    case 'CLOCK_IN':
      return `${name} clocked in at ${at}`
    case 'BREAK_START':
      return `${name} is on a break from ${at}`
    case 'BREAK_END':
      return `${name} is back from the break at ${at}`
    case 'CLOCK_OUT':
      return r.shift
        ? `${name} clocked out at ${at}: ${hm(r.shift.workedMinutes)} worked`
        : `${name} clocked out at ${at}`
  }
}

/** The register's "Clock in/out" button: a PIN pad, then the punch. */
export function ClockButton() {
  const tenant = useTenant()
  const store = tenant.stores.find((s) => s.id === tenant.storeId)
  const settings = useResource<Tenant>('')
  const length = settings.data?.pinLength ?? 4
  const [open, setOpen] = useState(false)
  const [pin, setPin] = useState('')
  const [onRegister, setOnRegister] = useOnRegister(tenant.storeId)
  // One id per attempt, so a retry after a network error never punches twice.
  const [attempt, setAttempt] = useState(() => crypto.randomUUID())
  const { api } = useApp()
  const client = useQueryClient()
  // Not useAction: a wrong PIN shows in the dialog, not as a toast too.
  const punch = useMutation({
    mutationFn: (kind: ClockEventKind) =>
      api.post<PunchResult>(tenant.path('/clock'), {
        id: attempt,
        pin,
        storeId: tenant.storeId,
        kind,
      }),
    onSuccess: (r) => {
      void client.invalidateQueries({ queryKey: ['t', tenant.tenantId] })
      toast.success(describe(r, store?.timezone ?? 'UTC'))
      if (r.event.kind === 'CLOCK_IN') setOnRegister({ id: r.staff.id, name: r.staff.displayName })
      if (r.event.kind === 'CLOCK_OUT' && onRegister?.id === r.staff.id) setOnRegister(null)
      setPin('')
      setAttempt(crypto.randomUUID())
      setOpen(false)
    },
  })
  const press = (d: string) => {
    if (pin.length < length) setPin(pin + d)
  }

  return (
    <div className="flex items-center gap-2">
      {onRegister && (
        <Badge
          variant="secondary"
          className="hidden md:inline-flex"
          title="Sales rung up here are attributed to them"
        >
          On register: {onRegister.name}
        </Badge>
      )}
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o)
          setPin('')
          punch.reset()
        }}
      >
        <DialogTrigger asChild>
          <Button
            variant="outline"
            className="h-11 min-w-11"
            disabled={!store}
            aria-label="Clock in or out"
          >
            <Clock /> <span className="hidden sm:inline">Clock in/out</span>
          </Button>
        </DialogTrigger>
        <DialogContent className="sm:max-w-xs">
          <DialogHeader>
            <DialogTitle>Clock in or out</DialogTitle>
            <DialogDescription>Enter your PIN, then choose.</DialogDescription>
          </DialogHeader>
          <div
            className="flex justify-center gap-2 py-2"
            role="status"
            aria-label={`${pin.length} of ${length} digits entered`}
          >
            {Array.from({ length }, (_, i) => (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length dots
                key={i}
                className={`size-3 rounded-full border ${i < pin.length ? 'bg-foreground' : ''}`}
              />
            ))}
          </div>
          <input
            className="sr-only"
            aria-label="PIN"
            inputMode="numeric"
            autoComplete="off"
            autoFocus
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, length))}
          />
          <div className="grid grid-cols-3 gap-2">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
              <Button key={d} variant="outline" size="touch" onClick={() => press(d)}>
                {d}
              </Button>
            ))}
            <span />
            <Button variant="outline" size="touch" onClick={() => press('0')}>
              0
            </Button>
            <Button
              variant="ghost"
              size="touch"
              aria-label="Delete"
              onClick={() => setPin(pin.slice(0, -1))}
            >
              <Delete />
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-2 pt-2">
            {ACTIONS.map((a) => (
              <Button
                key={a.kind}
                size="touch"
                variant={a.variant}
                disabled={pin.length !== length || punch.isPending}
                onClick={() => punch.mutate(a.kind)}
              >
                {punch.isPending && punch.variables === a.kind && <Spinner />}
                {a.label}
              </Button>
            ))}
          </div>
          {punch.error && (
            <p className="text-sm text-destructive" role="alert">
              {errorMessage(punch.error)}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
