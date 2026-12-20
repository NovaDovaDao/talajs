import type { ShopCheckout, ShopOrder } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, Clock, Loader2, ShoppingBag, XCircle } from 'lucide-react'
import { useState } from 'react'
import { errorText, usePageTranslator } from './i18n'
import { type CheckoutApi, CheckoutPage, useChannelTheme } from './page'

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
  const [error, setError] = useState<unknown>(null)
  const path = `/v1/shop/orders/${encodeURIComponent(token)}`
  const view = useQuery({
    queryKey: ['shop-order', token],
    queryFn: () => api.get<ShopOrder>(path),
    retry: false,
    refetchInterval: (q) => (q.state.data ? (POLL[q.state.data.fulfillment] ?? false) : false),
  })
  const tr = usePageTranslator(view.data?.locale)
  useChannelTheme(view.data?.theme)

  if (view.isPending) {
    return (
      <CheckoutPage title={tr.t('orderPage.title')}>
        <Loader2 className="mx-auto size-6 animate-spin" />
      </CheckoutPage>
    )
  }
  if (view.error || !view.data) {
    return (
      <CheckoutPage title={tr.t('orderPage.title')}>
        <p className="text-sm text-muted-foreground">{tr.t('orderPage.notFound')}</p>
      </CheckoutPage>
    )
  }
  const o = view.data
  const tz = o.store.timezone
  const pickup = o.pickupAt
    ? tr.isToday(o.pickupAt, tz)
      ? tr.t('status.pickupAt', { time: tr.time(o.pickupAt, tz) })
      : tr.t('status.pickupOn', { when: tr.when(o.pickupAt, tz) })
    : tr.t('status.pickupAsap')

  const pay = async (provider: string) => {
    setError(null)
    setPaying(provider)
    try {
      const r = await api.post<ShopCheckout>(`${path}/pay`, { provider })
      if (r.checkoutUrl) window.location.assign(`${r.checkoutUrl}#order=${token}`)
      else await view.refetch()
    } catch (e) {
      setError(e)
      setPaying(null)
    }
  }

  const icons: Record<ShopOrder['fulfillment'], React.ReactNode> = {
    AWAITING_PAYMENT: <Clock className="size-10 text-(--waiting)" />,
    PAID: <CheckCircle2 className="size-10 text-(--success)" />,
    READY: <ShoppingBag className="size-10 text-(--success)" />,
    PICKED_UP: <CheckCircle2 className="size-10 text-muted-foreground" />,
    CANCELED: <XCircle className="size-10 text-destructive" />,
  }
  const icon = icons[o.fulfillment]
  const headline = tr.t(`status.${o.fulfillment}`)

  return (
    <CheckoutPage
      title={o.business.name}
      description={tr.t('orderPage.subtitle', { store: o.store.name, number: o.number })}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col items-center gap-2 py-2 text-center">
          {icon}
          <p className="font-heading text-lg font-semibold">{headline}</p>
          {o.fulfillment === 'AWAITING_PAYMENT' && (
            <p className="text-sm text-muted-foreground">
              {tr.t('orderPage.payBy', { time: tr.when(o.paymentDueAt, tz), pickup })}
            </p>
          )}
          {o.fulfillment === 'PAID' && <p className="text-sm text-muted-foreground">{pickup}.</p>}
          {o.fulfillment === 'READY' && (
            <p className="text-sm text-muted-foreground">
              {tr.t('status.counter', { store: o.store.name })}
            </p>
          )}
          {o.fulfillment === 'CANCELED' && (
            <p className="text-sm text-muted-foreground">
              {o.canceledReason ? `${o.canceledReason} ` : ''}
              {o.paidAt ? tr.t('status.refunding') : tr.t('status.notCharged')}
            </p>
          )}
        </div>

        {o.fulfillment === 'AWAITING_PAYMENT' && (
          <div className="flex flex-col gap-2">
            {o.checkoutUrl && (
              <Button size="lg" asChild>
                <a href={`${o.checkoutUrl}#order=${token}`}>{tr.t('status.continuePaying')}</a>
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
                  ? tr.t('status.startOver', { method: p.label })
                  : tr.t('status.payWith', {
                      amount: tr.money(o.balanceDueMinor, o.currency),
                      method: p.label,
                    })}
              </Button>
            ))}
            {o.payments.length === 0 && (
              <p className="text-sm text-muted-foreground">{tr.t('orderPage.noPayments')}</p>
            )}
            {error ? <p className="text-sm text-destructive">{errorText(tr, error)}</p> : null}
          </div>
        )}

        <div className="rounded-md border p-3 text-sm">
          <ul className="flex flex-col gap-1">
            {o.lines.map((l, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: lines have no id here and never reorder
              <li key={i} className="flex gap-2">
                <span className="flex-1">
                  {tr.t('line.quantity', { quantity: l.quantity, name: l.name })}
                  {l.modifiers.length > 0 && (
                    <span className="block text-xs text-muted-foreground">
                      {l.modifiers.join(', ')}
                    </span>
                  )}
                </span>
                <span className="tala-amount">{tr.money(l.totalMinor, o.currency)}</span>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex border-t pt-2 font-medium">
            <span className="flex-1">{tr.t('common.total')}</span>
            <span className="tala-amount">{tr.money(o.totalMinor, o.currency)}</span>
          </div>
          {!o.pricesIncludeTax && o.taxMinor > 0 && (
            <p className="text-xs text-muted-foreground">
              {tr.t('orderPage.includesTax', { amount: tr.money(o.taxMinor, o.currency) })}
            </p>
          )}
        </div>
      </div>
    </CheckoutPage>
  )
}
