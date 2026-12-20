import {
  type CancelOnlineOrder,
  type ErrorCode,
  OnlineHours,
  type PlaceOnlineOrder,
  paymentDueAt,
  pickupOptions,
  type ShopMenu,
  type ShopMessageKey,
  type ShopOrder,
  type ShopPaymentOption,
  uuidv7,
} from '@talajs/contracts'
import type { Prisma, TalaDb } from '@talajs/db'
import { englishText, HttpError, notFound, textError } from '../errors.js'
import { emit } from '../events/publish.js'
import type { PaymentAdapter } from '../payments.js'
import type { TenantContext } from '../types.js'
import { themeOf } from './channels.js'
import { checkoutContext } from './checkout.js'
import { removeDiscount } from './discounts.js'
import { imageUrl } from './items.js'
import { loadProgram, redeemPoints } from './loyalty.js'
import { markPaidIfCovered } from './online-fields.js'
import {
  cancelPayment,
  completeOrder,
  createOrder,
  createPayment,
  createRefund,
  expireCheckouts,
  loadOrder,
  lockOrder,
  newCheckoutToken,
  reconcilePayment,
  voidOrder,
} from './orders.js'
import { type ModuleCheck, moduleOf } from './payment-modules.js'
import { applyCode } from './promotions.js'

/**
 * Online ordering (docs/design/online-ordering.md, online-ordering-2.md): the public shop API's
 * menu and orders, codes, points and tips before paying, the staff's Ready / Picked up / Cancel,
 * and the sweep that cancels orders nobody paid for.
 */

export interface ShopChannel {
  id: string
  allItems: boolean
}

const conflict = (code: ErrorCode, message: string, details?: unknown) =>
  new HttpError(409, code, message, details)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const storeFields = {
  id: true,
  name: true,
  slug: true,
  currency: true,
  timezone: true,
  pricesIncludeTax: true,
  archivedAt: true,
  onlineOrders: true,
  onlineHours: true,
  onlinePrepMinutes: true,
  onlineSlotMinutes: true,
  onlineDaysAhead: true,
  onlineTipPercents: true,
} satisfies Prisma.StoreSelect
type StoreRow = Prisma.StoreGetPayload<{ select: typeof storeFields }>

async function shopStore(ctx: TenantContext, idOrSlug: string) {
  const store = await ctx.db.store.findFirst({
    where: UUID.test(idOrSlug) ? { id: idOrSlug } : { slug: idOrSlug },
    select: storeFields,
  })
  if (!store || store.archivedAt) throw notFound('Store')
  return store
}

const pickupFor = (store: StoreRow, now = new Date()) =>
  pickupOptions(
    {
      onlineOrders: store.onlineOrders,
      onlineHours: OnlineHours.catch([]).parse(store.onlineHours),
      onlinePrepMinutes: store.onlinePrepMinutes,
      onlineSlotMinutes: store.onlineSlotMinutes,
      onlineDaysAhead: store.onlineDaysAhead,
      timezone: store.timezone,
    },
    now,
  )

/**
 * Payment modules that are ready and can take a payment the customer completes online. The menu
 * trusts a check from the last minute and keeps a module open when its check fails; paying asks
 * again, so a module that's really down fails there (`error.payOptionGone`).
 */
async function onlinePayments(ctx: TenantContext, check: ModuleCheck) {
  const ready: { adapter: PaymentAdapter; option: ShopPaymentOption }[] = []
  for (const adapter of ctx.payments) {
    if (!adapter.checkout) continue
    const module = await moduleOf(ctx, adapter, check)
    if (!module.available) continue
    ready.push({
      adapter,
      // The module's `checkoutHint` describes the register's QR code, not paying online.
      option: { provider: adapter.id, label: module.label, hint: null },
    })
  }
  return ready
}

/** Why a store isn't taking orders, or null. */
/** Why the store isn't taking online orders now, as a key in the shop's message catalog. */
function closedCode(store: StoreRow, accepting: boolean, payments: number): ShopMessageKey | null {
  if (!store.onlineOrders) return 'closed.paused'
  if (payments === 0) return 'closed.noPayments'
  if (!accepting) return store.onlineDaysAhead > 0 ? 'closed.later' : 'closed.today'
  return null
}

/** Items the channel sells at the store: on the channel, not archived, not off at the store. */
const offered = (channel: ShopChannel, storeId: string): Prisma.ItemWhereInput => ({
  archivedAt: null,
  ...(channel.allItems ? {} : { channels: { some: { channelId: channel.id } } }),
  storeItems: { none: { storeId, available: false } },
})

// ── the menu ────────────────────────────────────────────────────────────────

export async function shopMenu(
  ctx: TenantContext,
  channel: ShopChannel,
  storeRef: string,
  options: { accounts: boolean } = { accounts: false },
): Promise<ShopMenu> {
  const store = await shopStore(ctx, storeRef)
  const [tenant, stores, branding, program, payments, rows] = await Promise.all([
    ctx.db.tenant.findFirst({ select: { name: true } }),
    ctx.db.store.count({ where: { archivedAt: null } }),
    ctx.db.channel.findUniqueOrThrow({
      where: { id: channel.id },
      select: { displayName: true, theme: true, logoUrl: true },
    }),
    loadProgram(ctx.db),
    onlinePayments(ctx, { assumeReady: true }),
    ctx.db.item.findMany({
      where: offered(channel, store.id),
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        description: true,
        categories: { select: { categoryId: true } },
        modifierGroups: { select: { groupId: true }, orderBy: { sortOrder: 'asc' } },
        images: { select: { id: true, alt: true }, orderBy: { position: 'asc' }, take: 1 },
        storeItems: { where: { storeId: store.id }, select: { priceOverrideMinor: true } },
        variants: {
          where: { archivedAt: null, currency: store.currency },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          select: { id: true, name: true, priceMinor: true },
        },
      },
    }),
  ])
  const items = rows.filter((i) => i.variants.length > 0)
  const categoryIds = [...new Set(items.flatMap((i) => i.categories.map((c) => c.categoryId)))]
  const groupIds = [...new Set(items.flatMap((i) => i.modifierGroups.map((g) => g.groupId)))]
  const [categories, groups] = await Promise.all([
    ctx.db.category.findMany({
      where: { id: { in: categoryIds }, archivedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true },
    }),
    ctx.db.modifierGroup.findMany({
      where: { id: { in: groupIds }, archivedAt: null },
      select: {
        id: true,
        name: true,
        minSelect: true,
        maxSelect: true,
        modifiers: {
          where: { archivedAt: null },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          select: { id: true, name: true, priceDeltaMinor: true },
        },
      },
    }),
  ])
  const liveCategories = new Set(categories.map((c) => c.id))
  const liveGroups = new Set(groups.map((g) => g.id))
  const pickup = pickupFor(store)
  const closed = closedCode(store, pickup.accepting, payments.length)
  const message = closed && englishText(closed)
  return {
    store: {
      id: store.id,
      name: store.name,
      slug: store.slug,
      currency: store.currency,
      timezone: store.timezone,
      pricesIncludeTax: store.pricesIncludeTax,
    },
    business: { name: tenant?.name ?? '' },
    channel: {
      name: branding.displayName ?? tenant?.name ?? '',
      title:
        branding.displayName ??
        (stores > 1 ? `${tenant?.name ?? ''} · ${store.name}` : (tenant?.name ?? '')),
      theme: themeOf(branding.theme),
      logoUrl: branding.logoUrl,
    },
    accepting: message === null,
    message,
    messageCode: closed,
    asap: message === null && pickup.asap,
    prepMinutes: store.onlinePrepMinutes,
    slots: message === null ? pickup.slots.map((s) => s.toISOString()) : [],
    days:
      message === null
        ? pickup.days.map((d) => ({ date: d.date, slots: d.slots.map((s) => s.toISOString()) }))
        : [],
    payments: payments.map((p) => p.option),
    tipPercents: store.onlineTipPercents,
    loyalty: program.active && options.accounts ? { redemptionRate: program.redemptionRate } : null,
    accounts: options.accounts,
    categories,
    modifierGroups: groups,
    items: items.map((i) => {
      const override = i.storeItems[0]?.priceOverrideMinor
      const image = i.images[0]
      return {
        id: i.id,
        name: i.name,
        description: i.description,
        categoryIds: i.categories.map((c) => c.categoryId).filter((id) => liveCategories.has(id)),
        modifierGroupIds: i.modifierGroups.map((g) => g.groupId).filter((id) => liveGroups.has(id)),
        image: image ? { url: imageUrl(ctx, image.id), alt: image.alt } : null,
        variants: i.variants.map((v) => ({
          id: v.id,
          name: v.name,
          priceMinor: override ?? v.priceMinor,
        })),
      }
    }),
  }
}

// ── placing an order ────────────────────────────────────────────────────────

/** The customer, found by email or added, so the order shows on their history and earns points. */
async function customerFor(ctx: TenantContext, input: PlaceOnlineOrder) {
  const email = input.contact.email.toLowerCase()
  const existing = await ctx.db.customer.findFirst({
    where: { email },
    select: { id: true, name: true, marketingOptIn: true, archivedAt: true },
  })
  if (existing) {
    if (existing.archivedAt) return null
    const data = {
      ...(input.marketingOptIn && !existing.marketingOptIn ? { marketingOptIn: true } : {}),
      ...(!existing.name && input.contact.name ? { name: input.contact.name } : {}),
    }
    if (Object.keys(data).length > 0) {
      await ctx.db.customer.update({ where: { id: existing.id }, data })
    }
    return existing.id
  }
  const id = uuidv7()
  try {
    await ctx.db.customer.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        email,
        name: input.contact.name ?? null,
        marketingOptIn: input.marketingOptIn,
      },
    })
    return id
  } catch {
    // Two orders with a new email at once: the other one added them.
    const raced = await ctx.db.customer.findFirst({ where: { email }, select: { id: true } })
    return raced?.id ?? null
  }
}

export async function placeOnlineOrder(
  ctx: TenantContext,
  channel: ShopChannel,
  input: PlaceOnlineOrder,
): Promise<{ order: ShopOrder; created: boolean }> {
  const email = input.contact.email.toLowerCase()
  if (input.id) {
    // A retried request answers the same order; an id that isn't theirs is refused.
    const existing = await ctx.db.order.findUnique({
      where: { id: input.id },
      select: { channelId: true, contactEmail: true },
    })
    if (existing) {
      if (existing.channelId !== channel.id || existing.contactEmail !== email) {
        throw conflict('conflict', 'Order id already used')
      }
      return { order: await shopOrder(ctx, input.id), created: false }
    }
  }

  const store = await shopStore(ctx, input.storeId)
  const payments = await onlinePayments(ctx, { assumeReady: true })
  const now = new Date()
  const pickup = pickupFor(store, now)
  const closed = closedCode(store, pickup.accepting, payments.length)
  if (closed) throw textError(409, 'not_accepting', closed)

  let pickupAt: Date | null = null
  if (input.pickupAt === null) {
    if (!pickup.asap) {
      throw textError(422, 'validation_error', 'error.asapUnavailable', undefined, {
        path: ['pickupAt'],
      })
    }
  } else {
    const wanted = new Date(input.pickupAt).getTime()
    const slot = pickup.days.flatMap((d) => d.slots).find((s) => s.getTime() === wanted)
    if (!slot) {
      throw textError(422, 'validation_error', 'error.slotGone', undefined, {
        path: ['pickupAt'],
        slots: pickup.slots.map((s) => s.toISOString()),
      })
    }
    pickupAt = slot
  }

  // Only what this channel sells at this store.
  const variantIds = [...new Set(input.lines.map((l) => l.variantId))]
  const variants = await ctx.db.variant.findMany({
    where: { id: { in: variantIds }, archivedAt: null, item: offered(channel, store.id) },
    select: { id: true, item: { select: { name: true } } },
  })
  const sold = new Set(variants.map((v) => v.id))
  const missing = input.lines.findIndex((l) => !sold.has(l.variantId))
  if (missing >= 0) {
    throw textError(422, 'item_unavailable', 'error.itemGone', undefined, {
      index: missing,
      variantId: input.lines[missing]?.variantId,
    })
  }

  const customerId = await customerFor(ctx, input)
  const statusToken = newCheckoutToken()
  const id = input.id ?? uuidv7()
  await createOrder(
    ctx,
    {
      id,
      storeId: store.id,
      source: 'ADMIN',
      customerId,
      staffProfileId: null,
      isTab: false,
      tabName: null,
      tableId: null,
      note: null,
      lines: input.lines.map((l) => ({
        variantId: l.variantId,
        quantity: l.quantity,
        modifierIds: l.modifierIds,
        ...(l.note ? { note: l.note } : {}),
      })),
    },
    {
      source: 'ONLINE',
      openedAt: now,
      channelId: channel.id,
      fulfillment: 'AWAITING_PAYMENT',
      pickupAt,
      paymentDueAt: paymentDueAt(now, pickupAt),
      contactEmail: email,
      contactName: input.contact.name ?? null,
      contactPhone: input.contact.phone ?? null,
      locale: input.locale ?? null,
      statusToken,
      statusUrl: `${ctx.checkoutBase ?? '/pay'}/order/${statusToken}`,
    },
  )
  return { order: await shopOrder(ctx, id), created: true }
}

// ── the customer's view ─────────────────────────────────────────────────────

/** An order by its status token, across tenants: the status page has no key. */
export async function orderByToken(db: TalaDb, token: string) {
  const order = await db.client.order.findUnique({
    where: { statusToken: token },
    select: { id: true, tenantId: true, channelId: true },
  })
  if (!order) throw textError(404, 'not_found', 'error.orderNotFound')
  return order
}

/** Settle the order's checkouts with their providers, and cancel it if its time to pay is up. */
async function refresh(ctx: TenantContext, orderId: string) {
  const order = await ctx.db.order.findUnique({
    where: { id: orderId },
    select: {
      fulfillment: true,
      paymentDueAt: true,
      payments: { where: { status: 'PENDING' }, select: { id: true } },
    },
  })
  if (order?.fulfillment !== 'AWAITING_PAYMENT') return
  for (const p of order.payments) {
    try {
      await reconcilePayment(ctx, p.id)
    } catch (error) {
      console.error('tala: could not check an online payment', error)
    }
  }
  await expireCheckouts(ctx, orderId)
  if (order.paymentDueAt && order.paymentDueAt < new Date()) await expireOrder(ctx, orderId)
}

export async function shopOrder(ctx: TenantContext, id: string): Promise<ShopOrder> {
  const order = await loadOrder(ctx, ctx.db, id)
  const extra = await ctx.db.order.findUniqueOrThrow({
    where: { id },
    select: {
      statusToken: true,
      paymentDueAt: true,
      store: { select: { name: true, timezone: true, onlineTipPercents: true } },
      channel: { select: { theme: true } },
    },
  })
  if (!order.fulfillment || !extra.statusToken || !extra.paymentDueAt) throw notFound('Order')
  const { onlineTipPercents, ...store } = extra.store
  const theme = extra.channel ? themeOf(extra.channel.theme) : null
  const tenant = await ctx.db.tenant.findFirst({ select: { name: true } })
  const awaiting = order.fulfillment === 'AWAITING_PAYMENT'
  const pending = order.payments.filter((p) => p.status === 'PENDING' && p.checkoutUrl).at(-1)
  return {
    id: order.id,
    number: order.number,
    statusToken: extra.statusToken,
    statusUrl: order.statusUrl ?? '',
    fulfillment: order.fulfillment,
    store,
    business: { name: tenant?.name ?? '' },
    currency: order.currency,
    lines: order.lines
      .filter((l) => l.voidedAt === null)
      .map((l) => ({
        name:
          l.variantName && l.variantName !== l.itemName
            ? `${l.itemName} (${l.variantName})`
            : l.itemName,
        quantity: l.quantity,
        modifiers: l.modifiers.map((m) => m.name),
        totalMinor: l.lineTotalMinor,
      })),
    discounts: order.discounts.map((d) => ({
      id: d.id,
      label: d.label,
      code: d.code,
      kind: d.source === 'LOYALTY' ? 'points' : d.code ? 'code' : 'promotion',
      amountMinor: d.amountMinor,
    })),
    discountMinor: order.discountMinor,
    taxMinor: order.taxMinor,
    totalMinor: order.totalMinor,
    pricesIncludeTax: order.pricesIncludeTax,
    tipMinor: order.tipMinor,
    paidMinor: order.paidMinor,
    balanceDueMinor: order.balanceDueMinor,
    pickupAt: order.pickupAt?.toISOString() ?? null,
    paymentDueAt: extra.paymentDueAt.toISOString(),
    paidAt: order.paidAt?.toISOString() ?? null,
    readyAt: order.readyAt?.toISOString() ?? null,
    contactName: order.contactName,
    locale: order.locale,
    theme,
    checkoutUrl: awaiting ? (pending?.checkoutUrl ?? null) : null,
    payments: awaiting
      ? (await onlinePayments(ctx, { assumeReady: true })).map((p) => p.option)
      : [],
    tipPercents: awaiting ? onlineTipPercents : [],
    canceledReason: order.fulfillment === 'CANCELED' ? order.voidReason : null,
    placedAt: order.openedAt.toISOString(),
  }
}

export async function viewOnlineOrder(ctx: TenantContext, id: string) {
  await refresh(ctx, id)
  return shopOrder(ctx, id)
}

/**
 * An order still waiting for payment, with the checkout under way closed: the customer is
 * changing it (a code, points), or starting a new checkout.
 */
async function awaitingPayment(ctx: TenantContext, id: string) {
  await refresh(ctx, id)
  const order = await ctx.db.order.findUniqueOrThrow({
    where: { id },
    select: {
      fulfillment: true,
      customerId: true,
      store: { select: { onlineTipPercents: true } },
      payments: { where: { status: 'PENDING' }, select: { id: true, checkoutToken: true } },
    },
  })
  if (order.fulfillment === 'CANCELED') {
    throw textError(409, 'invalid_state', 'error.orderCanceled')
  }
  if (order.fulfillment !== 'AWAITING_PAYMENT') {
    throw textError(409, 'invalid_state', 'error.alreadyPaid')
  }
  // Two tabs, or "try again": only the newest checkout stays open.
  for (const p of order.payments) {
    if (p.checkoutToken) await cancelPayment(ctx, id, p.id)
  }
  return order
}

/** Start a checkout for what's left to pay (plus a tip), canceling the one under way. */
export async function payOnlineOrder(
  ctx: TenantContext,
  id: string,
  input: { provider: string; tipMinor?: number },
) {
  const { provider } = input
  const tipMinor = input.tipMinor ?? 0
  const option = (await onlinePayments(ctx, { fresh: true })).find((p) => p.adapter.id === provider)
  const order = await awaitingPayment(ctx, id)
  if (!option) throw textError(422, 'validation_error', 'error.payOptionGone')
  if (tipMinor > 0 && order.store.onlineTipPercents.length === 0) {
    throw textError(422, 'validation_error', 'error.noTips', undefined, { path: ['tipMinor'] })
  }
  const current = await loadOrder(ctx, ctx.db, id)
  if (current.fulfillment !== 'AWAITING_PAYMENT' || current.balanceDueMinor === 0) {
    return { checkoutUrl: null, order: await shopOrder(ctx, id) }
  }
  const paymentId = uuidv7()
  await createPayment(ctx, id, {
    id: paymentId,
    method: option.adapter.methods[0] ?? 'CRYPTO',
    provider,
    amountMinor: current.balanceDueMinor,
    tipMinor,
    external: false,
  })
  const payment = await ctx.db.payment.findUniqueOrThrow({
    where: { id: paymentId },
    select: { status: true, checkoutToken: true, failureReason: true },
  })
  const shop = await shopOrder(ctx, id)
  if (payment.status !== 'PENDING' || !shop.checkoutUrl) {
    if (shop.fulfillment !== 'AWAITING_PAYMENT') return { checkoutUrl: null, order: shop }
    throw textError(409, 'payment_unavailable', 'error.paymentFailed', {
      reason: payment.failureReason,
    })
  }
  return { checkoutUrl: shop.checkoutUrl, order: shop }
}

// ── codes and points ────────────────────────────────────────────────────────

/** A promo code on an order waiting for payment. Its limits and rules are the register's. */
export async function shopApplyCode(ctx: TenantContext, id: string, code: string) {
  await awaitingPayment(ctx, id)
  await applyCode(ctx, id, { code })
  return shopOrder(ctx, id)
}

/** Spend points on an order waiting for payment. Only its customer, signed in, can. */
export async function shopRedeemPoints(
  ctx: TenantContext,
  id: string,
  customerId: string,
  amountMinor: number,
) {
  const order = await awaitingPayment(ctx, id)
  if (order.customerId !== customerId) {
    throw textError(403, 'forbidden', 'error.pointsSignIn')
  }
  await redeemPoints(ctx, id, { amountMinor })
  return shopOrder(ctx, id)
}

/** Take a code or points off an order waiting for payment. Points go back to the customer. */
export async function shopRemoveDiscount(ctx: TenantContext, id: string, discountId: string) {
  await awaitingPayment(ctx, id)
  const discount = await ctx.db.orderDiscount.findUnique({
    where: { id: discountId },
    select: { orderId: true, source: true, code: true, removedAt: true },
  })
  if (!discount || discount.orderId !== id || discount.removedAt) throw notFound('Discount')
  if (discount.source !== 'LOYALTY' && !discount.code) {
    throw textError(409, 'invalid_state', 'error.discountStays')
  }
  await removeDiscount(ctx, id, discountId, {})
  return shopOrder(ctx, id)
}

// ── the staff's actions ─────────────────────────────────────────────────────

async function onlineOrder(ctx: TenantContext, id: string) {
  const order = await ctx.db.order.findUnique({
    where: { id },
    select: { id: true, storeId: true, fulfillment: true, version: true },
  })
  if (!order) throw notFound('Order')
  if (!order.fulfillment) throw conflict('invalid_state', 'This is not an online order.')
  return { ...order, fulfillment: order.fulfillment }
}

function assertVersion(current: number, expected: number | undefined) {
  if (expected !== undefined && expected !== current) {
    throw conflict('version_conflict', 'The order has changed; reload and retry', {
      currentVersion: current,
    })
  }
}

/** Ready for pickup: the customer is emailed. */
export async function markReady(ctx: TenantContext, id: string, expectedVersion?: number) {
  return ctx.db.$transaction(async (tx) => {
    await lockOrder(ctx, tx, id, expectedVersion)
    const order = await tx.order.findUniqueOrThrow({ where: { id }, select: { fulfillment: true } })
    if (order.fulfillment === 'READY') return loadOrder(ctx, tx, id)
    if (order.fulfillment !== 'PAID') {
      throw conflict(
        'invalid_state',
        order.fulfillment === 'AWAITING_PAYMENT'
          ? "This order isn't paid yet. Wait for the payment before making it."
          : 'This order is no longer waiting to be made.',
      )
    }
    await tx.order.update({ where: { id }, data: { fulfillment: 'READY', readyAt: new Date() } })
    await emit(ctx, tx, 'order.ready', id)
    return loadOrder(ctx, tx, id)
  })
}

/** Handed over: the order is completed (receipt, points, tax document), as any sale. */
export async function markPickedUp(ctx: TenantContext, id: string, expectedVersion?: number) {
  const order = await onlineOrder(ctx, id)
  if (order.fulfillment === 'PICKED_UP') return loadOrder(ctx, ctx.db, id)
  if (order.fulfillment !== 'PAID' && order.fulfillment !== 'READY') {
    throw conflict(
      'invalid_state',
      order.fulfillment === 'AWAITING_PAYMENT'
        ? "This order isn't paid yet. Take the payment first."
        : 'This order was canceled.',
    )
  }
  return completeOrder(ctx, id, { expectedVersion })
}

/**
 * Cancel an online order: close its checkouts, refund what was paid through the payment module
 * (or record it, for modules refunded in the provider's dashboard), then void it, putting the
 * stock back. The customer is emailed why.
 */
export async function cancelOnlineOrder(ctx: TenantContext, id: string, input: CancelOnlineOrder) {
  const order = await onlineOrder(ctx, id)
  if (order.fulfillment === 'CANCELED') return loadOrder(ctx, ctx.db, id)
  if (order.fulfillment === 'PICKED_UP') {
    throw conflict('invalid_state', 'This order was picked up. Refund it from the order instead.')
  }
  assertVersion(order.version, input.expectedVersion)

  const pending = await ctx.db.payment.findMany({
    where: { orderId: id, status: 'PENDING', checkoutToken: { not: null } },
    select: { id: true },
  })
  for (const p of pending) await cancelPayment(ctx, id, p.id)

  const paid = await ctx.db.payment.findMany({
    where: { orderId: id, status: 'SUCCESS' },
    select: {
      id: true,
      amountMinor: true,
      refunds: { select: { status: true, amountMinor: true } },
    },
  })
  for (const p of paid) {
    const refundable =
      p.amountMinor - p.refunds.reduce((s, r) => (r.status === 'FAILED' ? s : s + r.amountMinor), 0)
    if (refundable <= 0) continue
    await createRefund(ctx, id, {
      paymentId: p.id,
      amountMinor: refundable,
      reason: input.reason,
      lineIds: [],
      restock: false,
    })
  }
  const refunds = await ctx.db.refund.findMany({
    where: { payment: { orderId: id }, status: { not: 'SUCCESS' } },
    select: { status: true, failureReason: true },
    orderBy: { createdAt: 'desc' },
  })
  const stuck = refunds.find((r) => r.status === 'PENDING')
  const failed = refunds.find((r) => r.status === 'FAILED')
  const committed = await ctx.db.payment.count({ where: { orderId: id, status: 'PENDING' } })
  if (committed > 0 || stuck) {
    throw conflict(
      'invalid_state',
      'A payment or refund on this order is still going through. Try again in a minute.',
    )
  }
  try {
    return await voidOrder(ctx, id, { reason: input.reason })
  } catch (error) {
    if (failed && error instanceof HttpError && error.status === 409) {
      throw conflict(
        'refund_failed',
        `The refund didn't go through (${failed.failureReason ?? 'declined'}). Try again, or refund it in the provider's dashboard and record it on the order.`,
      )
    }
    throw error
  }
}

// ── nobody paid ─────────────────────────────────────────────────────────────

const NOT_PAID = 'Not paid in time'

/** Cancel an order whose time to pay is up, unless a checkout just went through. */
async function expireOrder(ctx: TenantContext, id: string) {
  const pending = await ctx.db.payment.findMany({
    where: { orderId: id, status: 'PENDING', checkoutToken: { not: null } },
    select: { id: true },
  })
  for (const p of pending) await cancelPayment(ctx, id, p.id)
  const order = await ctx.db.order.findUniqueOrThrow({
    where: { id },
    select: { fulfillment: true },
  })
  if (order.fulfillment !== 'AWAITING_PAYMENT') return false
  // Payments may have covered it since (cash at the counter): check once more.
  const covered = await ctx.db.$transaction((tx) => markPaidIfCovered(ctx, tx, id))
  if (covered) return false
  await cancelOnlineOrder(ctx, id, { reason: NOT_PAID })
  return true
}

/**
 * Cancel online orders past their time to pay, in every tenant. Run it from the Cron Trigger
 * with `sweepCheckouts`, with the same payment adapters.
 */
export async function sweepOnlineOrders(
  db: TalaDb,
  services: { payments?: readonly PaymentAdapter[]; encryptionKey?: string | null } = {},
) {
  const due = await db.client.order.findMany({
    where: { fulfillment: 'AWAITING_PAYMENT', paymentDueAt: { lt: new Date() } },
    select: { id: true, tenantId: true },
    orderBy: { paymentDueAt: 'asc' },
    take: 200,
  })
  let canceled = 0
  for (const order of due) {
    const ctx = checkoutContext(
      db,
      order.tenantId,
      {
        payments: services.payments ?? [],
        encryptionKey: services.encryptionKey ?? null,
        events: [],
      },
      'shop',
    )
    try {
      if (await expireOrder(ctx, order.id)) canceled++
    } catch (error) {
      console.error(`tala: could not cancel unpaid online order ${order.id}`, error)
    }
  }
  return canceled
}
