import type { CheckoutView } from '@talajs/contracts'
import type { TalaDb } from '@talajs/db'
import { HttpError, notFound } from '../errors.js'
import type { ChargeResult, CheckoutPayment, PaymentAdapter } from '../payments.js'
import type { TenantContext } from '../types.js'
import { themeOf } from './channels.js'
import { expireCheckouts, settlePayment } from './orders.js'
import { accountFor, adapterById } from './payment-modules.js'

/** A tenant context for the public checkout, which acts for the business without a person. */
export function checkoutContext(
  db: TalaDb,
  tenantId: string,
  services: Pick<TenantContext, 'payments' | 'encryptionKey' | 'events'> &
    Partial<Pick<TenantContext, 'fiscal'>>,
  actor = 'checkout',
): TenantContext {
  return {
    tenantId,
    db: db.forTenant(tenantId),
    role: 'OWNER',
    storeIds: [],
    actor,
    membershipId: null,
    terminal: null,
    fiscal: null,
    ...services,
  }
}

export async function findCheckout(db: TalaDb, token: string) {
  const payment = await db.client.payment.findUnique({
    where: { checkoutToken: token },
    select: {
      id: true,
      tenantId: true,
      orderId: true,
      method: true,
      provider: true,
      status: true,
      amountMinor: true,
      tipMinor: true,
      currency: true,
      expiresAt: true,
      externalId: true,
      order: { select: { locale: true, channel: { select: { theme: true } } } },
    },
  })
  if (!payment?.provider) throw notFound('Payment')
  const tenant = await db.client.tenant.findUnique({
    where: { id: payment.tenantId },
    select: { name: true },
  })
  return { ...payment, tenantName: tenant?.name ?? '' }
}

type Found = Awaited<ReturnType<typeof findCheckout>>

const toCheckoutPayment = (p: Found): CheckoutPayment => ({
  id: p.id,
  tenantId: p.tenantId,
  orderId: p.orderId,
  amountMinor: p.amountMinor,
  tipMinor: p.tipMinor,
  currency: p.currency,
  expiresAt: p.expiresAt,
  externalId: p.externalId,
})

/** What the customer's page shows. Expired checkouts are canceled on sight. */
export async function viewCheckout(ctx: TenantContext, found: Found): Promise<CheckoutView> {
  await expireCheckouts(ctx, found.orderId)
  const current = await ctx.db.payment.findUniqueOrThrow({
    where: { id: found.id },
    select: { status: true },
  })
  const adapter = adapterById(ctx, found.provider as string)
  const data =
    current.status === 'PENDING' && adapter.checkout
      ? await adapter.checkout.view(toCheckoutPayment(found), await accountFor(ctx, adapter))
      : null
  return {
    businessName: found.tenantName,
    provider: adapter.id,
    method: found.method,
    status: current.status,
    totalMinor: found.amountMinor + found.tipMinor,
    currency: found.currency,
    expiresAt: found.expiresAt?.toISOString() ?? null,
    locale: found.order.locale,
    theme: found.order.channel ? themeOf(found.order.channel.theme) : null,
    data,
  }
}

/** The customer's submission (e.g. a signed authorization). Settles the payment once. */
export async function submitCheckout(
  ctx: TenantContext,
  found: Found,
  data: Record<string, unknown>,
) {
  await expireCheckouts(ctx, found.orderId)
  const claimed = await ctx.db.payment.updateMany({
    // Claim it: only one submission per payment goes to the provider.
    where: { id: found.id, status: 'PENDING', payer: null },
    data: { payer: 'submitting' },
  })
  if (claimed.count !== 1) {
    const current = await ctx.db.payment.findUniqueOrThrow({
      where: { id: found.id },
      select: { status: true },
    })
    if (current.status === 'SUCCESS') return viewCheckout(ctx, found)
    throw new HttpError(
      409,
      'invalid_state',
      current.status === 'PENDING'
        ? 'This payment is already being processed'
        : 'This payment is no longer open; ask for a new one',
    )
  }
  const adapter = adapterById(ctx, found.provider as string)
  const submit = adapter.checkout?.submit
  if (!submit) {
    await ctx.db.payment.updateMany({
      where: { id: found.id, status: 'PENDING', payer: 'submitting' },
      data: { payer: null },
    })
    throw new HttpError(409, 'invalid_state', 'This payment is completed on the provider’s page')
  }
  let result: ChargeResult
  try {
    result = await submit(toCheckoutPayment(found), await accountFor(ctx, adapter), data)
  } catch (error) {
    // Let the customer try again (e.g. a wrong network or a rejected signature).
    await ctx.db.payment.updateMany({
      where: { id: found.id, status: 'PENDING', payer: 'submitting' },
      data: { payer: null },
    })
    throw new HttpError(400, 'validation_error', (error as Error).message)
  }
  if (result.status === 'FAILED') {
    await ctx.db.payment.updateMany({
      where: { id: found.id, status: 'PENDING', payer: 'submitting' },
      data: { payer: null },
    })
    throw new HttpError(402, 'insufficient_funds', result.failureReason ?? 'The payment failed')
  }
  await settlePayment(ctx, found.orderId, found.id, result)
  return viewCheckout(ctx, found)
}

/**
 * Cancel unpaid checkouts past their expiry, in every business (for a Cron Trigger). Their
 * events land in the outbox and go out with `redeliverEvents`. Pass the app's payment adapters
 * and encryption key so providers are asked first (a last-minute payment wins) and their
 * payment pages are closed too.
 */
export async function sweepCheckouts(
  db: TalaDb,
  services: { payments?: readonly PaymentAdapter[]; encryptionKey?: string | null } = {},
) {
  const tenants = await db.client.payment.findMany({
    where: { status: 'PENDING', expiresAt: { lt: new Date() } },
    select: { tenantId: true },
    distinct: ['tenantId'],
    take: 100,
  })
  let canceled = 0
  for (const { tenantId } of tenants) {
    const ctx = checkoutContext(db, tenantId, {
      payments: services.payments ?? [],
      encryptionKey: services.encryptionKey ?? null,
      events: [],
    })
    canceled += await expireCheckouts(ctx)
  }
  return canceled
}
