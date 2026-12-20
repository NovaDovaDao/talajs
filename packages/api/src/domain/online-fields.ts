import { emit } from '../events/publish.js'
import type { TenantContext, TenantTx } from '../types.js'

/** An online order's fields, as orders and the orders list show them (docs/design/online-ordering.md). */
export const onlineSelect = {
  channelId: true,
  fulfillment: true,
  pickupAt: true,
  paymentDueAt: true,
  paidAt: true,
  readyAt: true,
  contactEmail: true,
  contactName: true,
  contactPhone: true,
  locale: true,
  statusUrl: true,
} as const

const iso = (d: Date | null) => d?.toISOString() ?? null

export function onlineFields(row: {
  pickupAt: Date | null
  paymentDueAt: Date | null
  paidAt: Date | null
  readyAt: Date | null
}) {
  return {
    pickupAt: iso(row.pickupAt),
    paymentDueAt: iso(row.paymentDueAt),
    paidAt: iso(row.paidAt),
    readyAt: iso(row.readyAt),
  }
}

/**
 * An online order awaiting payment becomes PAID once its successful payments cover the total,
 * however they came (a checkout, or cash at the counter). Call inside the transaction that
 * recorded a successful payment.
 */
export async function markPaidIfCovered(ctx: TenantContext, tx: TenantTx, orderId: string) {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: {
      status: true,
      fulfillment: true,
      totalMinor: true,
      payments: {
        where: { status: 'SUCCESS' },
        select: { amountMinor: true, refunds: { select: { status: true, amountMinor: true } } },
      },
    },
  })
  if (order?.status !== 'OPEN' || order.fulfillment !== 'AWAITING_PAYMENT') return false
  const paid = order.payments.reduce(
    (sum, p) =>
      sum +
      p.amountMinor -
      p.refunds.reduce((r, x) => (x.status === 'SUCCESS' ? r + x.amountMinor : r), 0),
    0,
  )
  if (paid < order.totalMinor) return false
  await tx.order.update({
    where: { id: orderId },
    data: { fulfillment: 'PAID', paidAt: new Date() },
  })
  await emit(ctx, tx, 'order.paid', orderId)
  return true
}
