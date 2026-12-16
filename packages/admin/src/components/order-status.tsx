import { Badge } from '@talajs/ui/components/badge'

export function OrderStatusBadge({ status, isTab }: { status: string; isTab?: boolean }) {
  if (status === 'COMPLETED') return <Badge variant="secondary">Completed</Badge>
  if (status === 'VOIDED') return <Badge variant="destructive">Voided</Badge>
  return <Badge>{isTab ? 'Open tab' : 'Open'}</Badge>
}

const FULFILLMENT: Record<
  string,
  { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }
> = {
  AWAITING_PAYMENT: { label: 'Awaiting payment', variant: 'outline' },
  PAID: { label: 'To make', variant: 'default' },
  READY: { label: 'Ready', variant: 'secondary' },
  PICKED_UP: { label: 'Picked up', variant: 'secondary' },
  CANCELED: { label: 'Canceled', variant: 'destructive' },
}

/** An online order's progress (docs/design/online-ordering.md). */
export function FulfillmentBadge({ fulfillment }: { fulfillment: string | null }) {
  if (!fulfillment) return null
  const f = FULFILLMENT[fulfillment]
  return f ? <Badge variant={f.variant}>Online · {f.label}</Badge> : null
}
