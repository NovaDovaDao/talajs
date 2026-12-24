import type { Order } from '@talajs/contracts'
import { Badge } from '@talajs/ui/components/badge'
import { Button } from '@talajs/ui/components/button'
import { Input } from '@talajs/ui/components/input'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ShoppingBag } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { RegisterData, RegisterOnline } from '../data'
import { Panel } from './panel'

/** How often the register asks for new online orders. */
export const ONLINE_POLL_MS = 15_000
/** While the register's tab is hidden: still chimes for a new order, just later. */
export const ONLINE_POLL_HIDDEN_MS = 60_000

const time = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date(iso))
const dayAndTime = (iso: string) =>
  new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso))

/** Picked up on a later day than today (docs/design/online-ordering-2.md §4). */
export function isUpcoming(order: Order, now = new Date()) {
  if (!order.pickupAt) return false
  const end = new Date(now)
  end.setHours(24, 0, 0, 0)
  return Date.parse(order.pickupAt) >= end.getTime()
}

/** As soon as possible first (oldest payment first), then by pickup time. */
function byPickup(a: Order, b: Order) {
  const at = (o: Order) =>
    o.pickupAt ? Date.parse(o.pickupAt) : Date.parse(o.paidAt ?? o.openedAt)
  return Number(a.pickupAt !== null) - Number(b.pickupAt !== null) || at(a) - at(b)
}

/** A short two-note chime, made on the spot: no sound file to load. Silent if audio is blocked. */
function chime() {
  try {
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    for (const [i, freq] of [880, 1320].entries()) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = freq
      const start = ctx.currentTime + i * 0.18
      gain.gain.setValueAtTime(0.0001, start)
      gain.gain.exponentialRampToValueAtTime(0.25, start + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.3)
      osc.connect(gain).connect(ctx.destination)
      osc.start(start)
      osc.stop(start + 0.32)
    }
    setTimeout(() => ctx.close(), 1000)
  } catch {
    // No sound; the badge still shows.
  }
}

const queryKey = (data: RegisterData) => ['register', data.key, 'online']

/**
 * The toolbar's Online button: a badge with the paid orders still to make, and a chime when a
 * new one arrives. Polls while the register is open.
 */
export function OnlineButton({ data, online }: { data: RegisterData; online: RegisterOnline }) {
  const [open, setOpen] = useState(false)
  const orders = useQuery({
    queryKey: queryKey(data),
    queryFn: () => online.list(),
    refetchInterval: () =>
      document.visibilityState === 'hidden' ? ONLINE_POLL_HIDDEN_MS : ONLINE_POLL_MS,
    refetchIntervalInBackground: true,
  })
  const waiting = (orders.data ?? []).filter((o) => o.fulfillment === 'PAID' && !isUpcoming(o))
  const seen = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (!orders.data) return
    const ids = new Set(orders.data.map((o) => o.id))
    // Not on the first load: only orders that arrive while the register is open.
    if (seen.current && [...ids].some((id) => !seen.current?.has(id))) {
      chime()
      toast('New online order')
    }
    seen.current = ids
  }, [orders.data])

  return (
    <>
      <Button
        variant="outline"
        className="relative h-11"
        aria-label={
          waiting.length > 0 ? `Online orders, ${waiting.length} to make` : 'Online orders'
        }
        onClick={() => setOpen(true)}
      >
        <ShoppingBag /> Online
        {waiting.length > 0 && (
          <span
            aria-hidden="true"
            className="absolute -top-1.5 -right-1.5 flex min-w-5 items-center justify-center rounded-full bg-primary px-1 text-xs font-semibold text-primary-foreground tabular-nums"
          >
            {waiting.length}
          </span>
        )}
      </Button>
      {open && (
        <OnlineSheet
          data={data}
          online={online}
          orders={orders.data}
          loading={orders.isPending}
          failed={!!orders.error}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

function OnlineSheet({
  data,
  online,
  orders,
  loading,
  failed,
  onClose,
}: {
  data: RegisterData
  online: RegisterOnline
  orders: Order[] | undefined
  loading: boolean
  failed: boolean
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  const [canceling, setCanceling] = useState<Order | null>(null)

  const run = async (order: Order, action: () => Promise<Order>, done: string) => {
    setBusy(order.id)
    try {
      await action()
      toast.success(done)
      await queryClient.invalidateQueries({ queryKey: queryKey(data) })
      return true
    } catch (error) {
      toast.error((error as Error).message || 'That didn’t work. Try again.')
      return false
    } finally {
      setBusy(null)
    }
  }

  const sorted = [...(orders ?? [])].sort(byPickup)
  const today = sorted.filter((o) => !isUpcoming(o))
  const upcoming = sorted.filter((o) => isUpcoming(o))
  const row = (o: Order) => {
    const later = isUpcoming(o)
    return (
      <li key={o.id} className="flex flex-col gap-2 py-3" data-testid="online-order">
        <div className="flex items-baseline gap-2">
          <span className="font-medium">
            Order {o.number}
            {o.contactName ? ` · ${o.contactName}` : ''}
          </span>
          <Badge variant={o.fulfillment === 'READY' ? 'secondary' : 'default'}>
            {o.fulfillment === 'READY' ? 'Ready' : 'To make'}
          </Badge>
          <span className="ml-auto text-sm text-muted-foreground">
            {o.pickupAt
              ? `Pickup ${later ? dayAndTime(o.pickupAt) : time(o.pickupAt)}`
              : 'As soon as possible'}
          </span>
        </div>
        <ul className="text-sm">
          {o.lines
            .filter((l) => l.voidedAt === null)
            .map((l) => (
              <li key={l.id}>
                {l.quantity} × {l.itemName}
                {l.variantName && l.variantName !== l.itemName ? ` ${l.variantName}` : ''}
                {l.modifiers.length > 0 && (
                  <span className="text-muted-foreground">
                    {' '}
                    ({l.modifiers.map((m) => m.name).join(', ')})
                  </span>
                )}
                {l.note && <span className="block text-muted-foreground">“{l.note}”</span>}
              </li>
            ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          {o.fulfillment === 'PAID' && !later && (
            <Button
              className="h-11"
              disabled={busy === o.id}
              onClick={() => run(o, () => online.ready(o), `Order ${o.number} is ready`)}
            >
              Ready
            </Button>
          )}
          {!later && (
            <Button
              variant={o.fulfillment === 'READY' ? 'default' : 'outline'}
              className="h-11"
              disabled={busy === o.id}
              onClick={() => run(o, () => online.pickedUp(o), `Order ${o.number} picked up`)}
            >
              Picked up
            </Button>
          )}
          <Button
            variant="ghost"
            className="h-11 text-destructive"
            disabled={busy === o.id}
            onClick={() => setCanceling(o)}
          >
            Cancel and refund
          </Button>
        </div>
      </li>
    )
  }

  return (
    <Panel onOpenChange={(open) => !open && onClose()} title="Online orders">
      {loading ? (
        <p className="py-6 text-center text-muted-foreground">Loading…</p>
      ) : failed && !orders ? (
        <p className="py-6 text-center text-destructive">Couldn't load online orders.</p>
      ) : !orders || orders.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-6 text-center text-muted-foreground">
          <ShoppingBag className="size-8" />
          <p>No online orders to make. Paid ones show up here.</p>
        </div>
      ) : (
        <>
          {today.length > 0 ? (
            <ul className="flex flex-col divide-y">{today.map(row)}</ul>
          ) : (
            <p className="py-4 text-center text-muted-foreground">Nothing to make today.</p>
          )}
          {upcoming.length > 0 && (
            <section className="mt-4 flex flex-col gap-1">
              <h3 className="font-medium">Upcoming</h3>
              <p className="text-sm text-muted-foreground">
                Paid for a later day. They show in the kitchen on their day.
              </p>
              <ul className="flex flex-col divide-y">{upcoming.map(row)}</ul>
            </section>
          )}
        </>
      )}
      {canceling && (
        <CancelOnline
          order={canceling}
          onClose={() => setCanceling(null)}
          onCancel={async (reason) => {
            const done = await run(
              canceling,
              () => online.cancel(canceling, reason),
              `Order ${canceling.number} canceled and refunded`,
            )
            if (done) setCanceling(null)
          }}
        />
      )}
    </Panel>
  )
}

function CancelOnline({
  order,
  onClose,
  onCancel,
}: {
  order: Order
  onClose: () => void
  onCancel: (reason: string) => Promise<void>
}) {
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const id = useId()
  return (
    <Panel
      onOpenChange={(open) => !open && onClose()}
      title={`Cancel order ${order.number}?`}
      description="What they paid is refunded, and they're emailed the reason."
      footer={
        <div className="flex gap-2">
          <Button variant="outline" className="h-12 flex-1" onClick={onClose}>
            Keep it
          </Button>
          <Button
            variant="destructive"
            className="h-12 flex-1"
            disabled={!reason.trim() || saving}
            onClick={async () => {
              setSaving(true)
              await onCancel(reason.trim())
              setSaving(false)
            }}
          >
            Cancel and refund
          </Button>
        </div>
      }
    >
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        Reason, for the customer
      </label>
      <Input
        id={id}
        className="h-11"
        value={reason}
        maxLength={300}
        placeholder="We ran out of oat milk."
        onChange={(e) => setReason(e.target.value)}
      />
    </Panel>
  )
}
