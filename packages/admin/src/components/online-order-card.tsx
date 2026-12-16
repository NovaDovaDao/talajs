import type { Order } from '@talajs/contracts'
import { Button } from '@talajs/ui/components/button'
import { Card, CardContent, CardHeader, CardTitle } from '@talajs/ui/components/card'
import { ExternalLink, PackageCheck, XCircle } from 'lucide-react'
import { Confirm } from '@/components/confirm'
import { FulfillmentBadge } from '@/components/order-status'
import { useAction } from '@/lib/queries'

const when = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  )

/** An online order's contact, pickup and progress, with Ready and Cancel and refund. */
export function OnlineOrderCard({ order }: { order: Order }) {
  const act = useAction(
    ({ action, reason }: { action: 'ready' | 'cancel-online'; reason?: string }, { api, tenant }) =>
      api.post(tenant.path(`/orders/${order.id}/${action}`), {
        expectedVersion: order.version,
        ...(reason ? { reason } : {}),
      }),
    {
      success: (r) =>
        (r as Order).fulfillment === 'READY'
          ? 'Marked ready. The customer was emailed.'
          : 'Canceled and refunded. The customer was emailed.',
    },
  )
  if (!order.fulfillment) return null
  const live = order.fulfillment === 'PAID' || order.fulfillment === 'READY'
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right">{value}</span>
    </div>
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Online order <FulfillmentBadge fulfillment={order.fulfillment} />
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        {row('Pickup', order.pickupAt ? when(order.pickupAt) : 'As soon as possible')}
        {order.contactName && row('Name', order.contactName)}
        {order.contactEmail &&
          row('Email', <a href={`mailto:${order.contactEmail}`}>{order.contactEmail}</a>)}
        {order.contactPhone && row('Phone', order.contactPhone)}
        {order.fulfillment === 'AWAITING_PAYMENT' &&
          order.paymentDueAt &&
          row('Canceled if unpaid at', when(order.paymentDueAt))}
        {order.paidAt && row('Paid', when(order.paidAt))}
        {order.readyAt && row('Ready', when(order.readyAt))}
        {order.statusUrl && (
          <a
            href={order.statusUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 underline"
          >
            The customer's status page <ExternalLink className="size-3" />
          </a>
        )}
        {(live || order.fulfillment === 'AWAITING_PAYMENT') && (
          <div className="mt-2 flex flex-wrap gap-2">
            {order.fulfillment === 'PAID' && (
              <Button
                size="sm"
                disabled={act.isPending}
                onClick={() => act.mutate({ action: 'ready' })}
              >
                <PackageCheck /> Ready
              </Button>
            )}
            <Confirm
              trigger={
                <Button size="sm" variant="outline" disabled={act.isPending}>
                  <XCircle /> {order.paidMinor > 0 ? 'Cancel and refund' : 'Cancel'}
                </Button>
              }
              title={`Cancel order ${order.number}?`}
              description={
                order.paidMinor > 0
                  ? 'What they paid is refunded through the payment module, the stock goes back, and they are emailed the reason.'
                  : 'The stock goes back, and they are emailed the reason.'
              }
              confirmLabel="Cancel order"
              destructive
              reason="Reason, for the customer"
              onConfirm={(reason) => act.mutate({ action: 'cancel-online', reason })}
            />
          </div>
        )}
      </CardContent>
    </Card>
  )
}
