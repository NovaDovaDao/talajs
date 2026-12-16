import type { ShopCheckout, ShopOrder } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, Clock, Loader2, ShoppingBag, XCircle } from 'lucide-react'
import { useState } from 'react'
import { ApiError } from '@/lib/api'
import { money } from './money'
import { type CheckoutApi, CheckoutPage } from './page'

const time = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat(undefined, { timeStyle: 'short', timeZone }).format(new Date(iso))

/** How often the page checks on the order, by state. */
const POLL: Partial<Record<ShopOrder['fulfillment'], number>> = {
  AWAITING_PAYMENT: 5000,
  PAID: 10_000,
  READY: 30_000,
}

/**
 * An online order's status page (`<checkout base>/order/<token>`), linked from its emails: pay
 * for it, then follow it to pickup. Public: the token is the key.
 */
export function OrderStatus({ token, api }: { token: string; api: CheckoutApi }) {
  const [paying, setPaying] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const path = `/v1/shop/orders/${encodeURIComponent(token)}`
  const view = useQuery({
    queryKey: ['shop-order', token],
    queryFn: () => api.get<ShopOrder>(path),
    retry: false,
    refetchInterval: (q) => (q.state.data ? (POLL[q.state.data.fulfillment] ?? false) : false),
  })

  if (view.isPending) {
    return (
      <CheckoutPage title="Your order">
        <Loader2 className="mx-auto size-6 animate-spin" />
      </CheckoutPage>
    )
  }
  if (view.error || !view.data) {
    return (
      <CheckoutPage title="Your order">
        <p className="text-sm text-muted-foreground">
          We couldn't find this order. Check the link in your email.
        </p>
      </CheckoutPage>
    )
  }
  const o = view.data
  const tz = o.store.timezone
  const pickup = o.pickupAt ? `Pickup at ${time(o.pickupAt, tz)}` : 'Pickup as soon as it’s ready'

  const pay = async (provider: string) => {
    setError(null)
    setPaying(provider)
    try {
      const r = await api.post<ShopCheckout>(`${path}/pay`, { provider })
      if (r.checkoutUrl) window.location.assign(`${r.checkoutUrl}#order=${token}`)
      else await view.refetch()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong. Try again.')
      setPaying(null)
    }
  }

  const state: Record<ShopOrder['fulfillment'], { icon: React.ReactNode; headline: string }> = {
    AWAITING_PAYMENT: {
      icon: <Clock className="size-10 text-amber-600" />,
      headline: 'Pay to confirm your order',
    },
    PAID: {
      icon: <CheckCircle2 className="size-10 text-green-600" />,
      headline: "We've got your order",
    },
    READY: {
      icon: <ShoppingBag className="size-10 text-green-600" />,
      headline: 'Ready for pickup',
    },
    PICKED_UP: {
      icon: <CheckCircle2 className="size-10 text-muted-foreground" />,
      headline: 'Picked up. Enjoy!',
    },
    CANCELED: {
      icon: <XCircle className="size-10 text-destructive" />,
      headline: 'This order was canceled',
    },
  }
  const { icon, headline } = state[o.fulfillment]

  return (
    <CheckoutPage title={o.business.name} description={`${o.store.name} · Order ${o.number}`}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-col items-center gap-2 py-2 text-center">
          {icon}
          <p className="font-heading text-lg font-semibold">{headline}</p>
          {o.fulfillment === 'AWAITING_PAYMENT' && (
            <p className="text-sm text-muted-foreground">
              Pay by {time(o.paymentDueAt, tz)}, or it will be canceled. {pickup}.
            </p>
          )}
          {o.fulfillment === 'PAID' && <p className="text-sm text-muted-foreground">{pickup}.</p>}
          {o.fulfillment === 'READY' && (
            <p className="text-sm text-muted-foreground">Come to the counter at {o.store.name}.</p>
          )}
          {o.fulfillment === 'CANCELED' && (
            <p className="text-sm text-muted-foreground">
              {o.canceledReason ? `${o.canceledReason} ` : ''}
              {o.paidAt ? 'Your payment is being refunded.' : "You weren't charged."}
            </p>
          )}
        </div>

        {o.fulfillment === 'AWAITING_PAYMENT' && (
          <div className="flex flex-col gap-2">
            {o.checkoutUrl && (
              <Button size="lg" asChild>
                <a href={`${o.checkoutUrl}#order=${token}`}>Continue paying</a>
              </Button>
            )}
            {o.payments.map((p) => (
              <Button
                key={p.provider}
                size="lg"
                variant={o.checkoutUrl ? 'outline' : 'default'}
                disabled={paying !== null}
                onClick={() => pay(p.provider)}
              >
                {paying === p.provider ? <Loader2 className="animate-spin" /> : null}
                {o.checkoutUrl
                  ? `Start over with ${p.label}`
                  : `Pay ${money(o.balanceDueMinor, o.currency)} with ${p.label}`}
              </Button>
            ))}
            {o.payments.length === 0 && (
              <p className="text-sm text-muted-foreground">
                Online payment isn't available right now. Try again in a few minutes.
              </p>
            )}
            {error && <p className="text-sm text-destructive">{error}</p>}
          </div>
        )}

        <div className="rounded-md border p-3 text-sm">
          <ul className="flex flex-col gap-1">
            {o.lines.map((l, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: lines have no id here and never reorder
              <li key={i} className="flex gap-2">
                <span className="flex-1">
                  {l.quantity} × {l.name}
                  {l.modifiers.length > 0 && (
                    <span className="block text-xs text-muted-foreground">
                      {l.modifiers.join(', ')}
                    </span>
                  )}
                </span>
                <span className="tabular-nums">{money(l.totalMinor, o.currency)}</span>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex border-t pt-2 font-medium">
            <span className="flex-1">Total</span>
            <span className="tabular-nums">{money(o.totalMinor, o.currency)}</span>
          </div>
          {!o.pricesIncludeTax && o.taxMinor > 0 && (
            <p className="text-xs text-muted-foreground">
              Includes {money(o.taxMinor, o.currency)} tax
            </p>
          )}
        </div>
      </div>
    </CheckoutPage>
  )
}
