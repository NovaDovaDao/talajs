import {
  type AddLine,
  type AddLines,
  type CompleteOrder,
  type CreateOrder,
  type CreatePayment,
  type CreateRefund,
  type DiscountRule,
  EXTERNAL_PROVIDER,
  priceOrder,
  safeMul,
  type UpdateOrder,
  uuidv7,
  type VoidRequest,
} from '@talajs/contracts'
import type { Prisma } from '@talajs/db'
import { HttpError, notFound } from '../errors.js'
import { emit } from '../events/publish.js'
import { recordChange } from '../lib/change-log.js'
import {
  type ChargeResult,
  type CheckoutPayment,
  type PaymentAccountContext,
  type PaymentAdapter,
  PaymentUnavailableError,
  type RefundResult,
} from '../payments.js'
import type { TenantContext, TenantTx } from '../types.js'
import { assertStoreAccess } from './access.js'
import { audit } from './audit.js'
import { allocate, storedDiscountSelect } from './discounts.js'
import { issueForOrder, orderDocument } from './fiscal.js'
import {
  assertNoRedemptions,
  orderLoyalty,
  returnAllRedemptions,
  settleOrder,
  takeBackForRefund,
} from './loyalty.js'
import { markPaidIfCovered, onlineSelect } from './online-fields.js'
import { accountFor, moduleOf } from './payment-modules.js'
import { paymentTypeFor } from './payment-types.js'
import {
  applyPlan,
  planForPayment,
  refreshPromotions,
  removePaymentDiscounts,
} from './promotions.js'

// ── errors ──────────────────────────────────────────────────────────────────

const notOpen = (status: string) =>
  new HttpError(409, 'invalid_state', `The order is ${status.toLowerCase()} and can't be changed`)
const unavailable = (message: string, details?: unknown) =>
  new HttpError(422, 'item_unavailable', message, details)
const invalid = (message: string, details?: unknown) =>
  new HttpError(422, 'validation_error', message, details)

// ── reading ─────────────────────────────────────────────────────────────────

const headerSelect = {
  id: true,
  storeId: true,
  terminalId: true,
  customerId: true,
  staffProfileId: true,
  number: true,
  status: true,
  source: true,
  isTab: true,
  tabName: true,
  tableId: true,
  mergedIntoId: true,
  table: { select: { name: true } },
  note: true,
  currency: true,
  pricesIncludeTax: true,
  taxProfileId: true,
  subtotalMinor: true,
  discountMinor: true,
  taxMinor: true,
  totalMinor: true,
  tipMinor: true,
  version: true,
  openedAt: true,
  openedBy: true,
  completedAt: true,
  completedBy: true,
  voidedAt: true,
  voidedBy: true,
  voidReason: true,
  createdAt: true,
  updatedAt: true,
  receiptSentAt: true,
  ...onlineSelect,
  payments: {
    select: {
      status: true,
      amountMinor: true,
      refunds: { select: { status: true, amountMinor: true } },
    },
  },
} satisfies Prisma.OrderSelect

const lineSelect = {
  id: true,
  variantId: true,
  itemName: true,
  variantName: true,
  unitPriceMinor: true,
  quantity: true,
  taxRateBps: true,
  modifiersTotalMinor: true,
  lineTotalMinor: true,
  note: true,
  addedAt: true,
  addedBy: true,
  voidedAt: true,
  voidedBy: true,
  voidReason: true,
  modifiers: {
    select: { id: true, modifierId: true, groupName: true, name: true, priceDeltaMinor: true },
    orderBy: { id: 'asc' },
  },
} satisfies Prisma.OrderLineSelect

const paymentSelect = {
  id: true,
  orderId: true,
  method: true,
  provider: true,
  status: true,
  amountMinor: true,
  tipMinor: true,
  currency: true,
  externalId: true,
  asset: true,
  failureReason: true,
  checkoutToken: true,
  expiresAt: true,
  payer: true,
  reference: true,
  paymentTypeId: true,
  paymentType: { select: { name: true } },
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.PaymentSelect

const METHOD_LABEL: Record<string, string> = {
  CASH: 'Cash',
  CARD: 'Card',
  CRYPTO: 'Crypto',
  OTHER: 'Other',
}

/** How a payment is shown: "Cash", its payment type's name, or its payment module's label. */
export function paymentLabel(
  ctx: Pick<TenantContext, 'payments'>,
  p: { method: string; provider: string | null; paymentType: { name: string } | null },
) {
  if (p.method === 'CASH') return 'Cash'
  if (p.paymentType) return p.paymentType.name
  const method = METHOD_LABEL[p.method] ?? p.method
  if (p.provider === EXTERNAL_PROVIDER) return `${method} (outside Tala)`
  if (p.provider) return ctx.payments.find((a) => a.id === p.provider)?.label ?? p.provider
  return method
}

const refundSelect = {
  id: true,
  paymentId: true,
  amountMinor: true,
  currency: true,
  reason: true,
  status: true,
  externalId: true,
  failureReason: true,
  lineIds: true,
  restock: true,
  actor: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.RefundSelect

const discountSelect = {
  id: true,
  lineId: true,
  source: true,
  promotionId: true,
  code: true,
  paymentId: true,
  label: true,
  kind: true,
  value: true,
  amountMinor: true,
  addedLine: true,
  appliedBy: true,
  approvedBy: true,
  createdAt: true,
} satisfies Prisma.OrderDiscountSelect

const orderSelect = {
  ...headerSelect,
  // Only for `documentPage`: `loadOrder` takes it out of the result.
  documentToken: true,
  discounts: {
    where: { removedAt: null },
    select: discountSelect,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  },
  // In the order things happened: client ids aren't necessarily time-ordered.
  lines: { select: lineSelect, orderBy: [{ addedAt: 'asc' }, { id: 'asc' }] },
  payments: {
    select: {
      ...paymentSelect,
      refunds: { select: refundSelect, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  },
} satisfies Prisma.OrderSelect

interface Money {
  status: string
  amountMinor: number
}
const sumWhere = (rows: Money[], status: string) =>
  rows.reduce((sum, r) => (r.status === status ? sum + r.amountMinor : sum), 0)

/** The customer's page for a payment they finish themselves. */
export const checkoutLink = (ctx: Pick<TenantContext, 'checkoutBase'>, token: string) =>
  `${ctx.checkoutBase ?? '/pay'}/${encodeURIComponent(token)}`

/** The page where the customer downloads the sale's tax document, if it has one. */
function documentPage(ctx: Pick<TenantContext, 'documentBase' | 'fiscal'>, token: string | null) {
  if (!token || !ctx.fiscal || !ctx.documentBase) return null
  return { url: `${ctx.documentBase}/${token}`, language: ctx.fiscal.language ?? 'en' }
}

/** Paid = successful payments − successful refunds. Balance due only applies to open orders. */
function withBalance<
  O extends { status: string; totalMinor: number; payments: (Money & { refunds: Money[] })[] },
>(order: O) {
  const refundedMinor = sumWhere(
    order.payments.flatMap((p) => p.refunds),
    'SUCCESS',
  )
  const paidMinor = sumWhere(order.payments, 'SUCCESS') - refundedMinor
  const balanceDueMinor = order.status === 'OPEN' ? Math.max(order.totalMinor - paidMinor, 0) : 0
  return { ...order, paidMinor, refundedMinor, balanceDueMinor }
}

export async function loadOrder(
  ctx: TenantContext,
  tx: Pick<TenantTx, 'order' | 'fiscalDocument' | 'customer' | 'loyaltyEntry'>,
  id: string,
) {
  const row = await tx.order.findUnique({ where: { id }, select: orderSelect })
  if (!row) throw notFound('Order')
  assertStoreAccess(ctx, row.storeId)
  const { table, documentToken, ...order } = withBalance(row)
  const allocated = allocate(row.lines, row.discounts)
  return {
    fiscal: row.status === 'COMPLETED' ? await orderDocument(ctx, tx, id) : null,
    documentPage: documentPage(ctx, documentToken),
    ...(await orderLoyalty(tx, id, row.customerId)),
    ...order,
    tableName: table?.name ?? null,
    lines: order.lines.map((l) => ({ ...l, discountMinor: allocated.byLine.get(l.id) ?? 0 })),
    discounts: order.discounts.map((d) => ({
      ...d,
      amountMinor: allocated.amounts.get(d.id) ?? 0,
    })),
    payments: order.payments.map(({ refunds, paymentType, ...p }) => ({
      ...p,
      label: paymentLabel(ctx, { ...p, paymentType }),
      checkoutUrl: p.checkoutToken ? checkoutLink(ctx, p.checkoutToken) : null,
    })),
    refunds: order.payments.flatMap((p) => p.refunds),
  }
}

/** What's still committed to the total: successful and in-flight payments, less refunds. */
export async function committedMinor(tx: TenantTx, orderId: string) {
  const payments = await tx.payment.findMany({
    where: { orderId, status: { in: ['SUCCESS', 'PENDING'] } },
    select: { amountMinor: true, refunds: { select: { status: true, amountMinor: true } } },
  })
  return payments.reduce(
    (sum, p) =>
      sum +
      p.amountMinor -
      p.refunds.reduce((r, x) => (x.status === 'FAILED' ? r : r + x.amountMinor), 0),
    0,
  )
}

export const getOrder = (ctx: TenantContext, id: string) => loadOrder(ctx, ctx.db, id)

// ── locking ─────────────────────────────────────────────────────────────────

export interface LockedOrder {
  id: string
  storeId: string
  status: string
  currency: string
  pricesIncludeTax: boolean
}

/**
 * Take the order's row lock and bump its version, in one statement. Every mutation starts here,
 * so concurrent edits to one order (a tab open on two registers) run one after another, and an
 * `expectedVersion` check can't race. Stock rows are only ever locked after the order row, in id
 * order, so two orders can't deadlock on each other's stock.
 */
export async function lockOrder(
  ctx: TenantContext,
  tx: TenantTx,
  id: string,
  expectedVersion: number | undefined,
  { requireOpen = true } = {},
): Promise<LockedOrder> {
  const { count } = await tx.order.updateMany({
    where: { id, ...(expectedVersion === undefined ? {} : { version: expectedVersion }) },
    data: { version: { increment: 1 } },
  })
  const order = await tx.order.findUnique({
    where: { id },
    select: {
      id: true,
      storeId: true,
      status: true,
      currency: true,
      version: true,
      pricesIncludeTax: true,
    },
  })
  if (!order) throw notFound('Order')
  assertStoreAccess(ctx, order.storeId)
  if (count === 0) {
    throw new HttpError(409, 'version_conflict', 'The order has changed; reload and retry', {
      currentVersion: order.version,
    })
  }
  if (requireOpen && order.status !== 'OPEN') throw notOpen(order.status)
  return order
}

// ── stock ───────────────────────────────────────────────────────────────────

export interface StockTake {
  stockLevelId: string
  orderLineId: string
  quantity: number
}

/**
 * Take stock for new lines with the conditional decrement from docs/PLAN.md §2.4. A strictly
 * tracked level that would go below zero aborts the whole transaction with `insufficient_stock`.
 *
 * With `force` (sales a register already completed offline), stock is always taken; the ids of
 * strictly tracked levels that went below zero are returned for review.
 */
export async function takeStock(
  ctx: TenantContext,
  tx: TenantTx,
  takes: StockTake[],
  { force = false, syncMutationId = null as string | null } = {},
) {
  const negative: string[] = []
  const sorted = [...takes].sort((a, b) =>
    a.stockLevelId === b.stockLevelId
      ? a.orderLineId.localeCompare(b.orderLineId)
      : a.stockLevelId.localeCompare(b.stockLevelId),
  )
  const touched = new Set<string>()
  for (const take of sorted) {
    const { count } = await tx.stockLevel.updateMany({
      where: {
        id: take.stockLevelId,
        ...(force ? {} : { OR: [{ trackStrictly: false }, { onHand: { gte: take.quantity } }] }),
      },
      data: { onHand: { decrement: take.quantity } },
    })
    if (force) {
      const level = await tx.stockLevel.findUnique({
        where: { id: take.stockLevelId },
        select: { onHand: true, trackStrictly: true },
      })
      if (level?.trackStrictly && level.onHand < 0 && !negative.includes(take.stockLevelId)) {
        negative.push(take.stockLevelId)
      }
    }
    if (count === 0) {
      const error = new HttpError(409, 'insufficient_stock', 'Not enough stock for this order', {
        stockLevelId: take.stockLevelId,
      })
      error.messageCode = 'error.outOfStock'
      throw error
    }
    await tx.stockMovement.create({
      data: {
        id: uuidv7(),
        tenantId: ctx.tenantId,
        stockLevelId: take.stockLevelId,
        delta: -take.quantity,
        reason: 'SALE',
        orderLineId: take.orderLineId,
        syncMutationId,
        actor: ctx.actor,
      },
    })
    touched.add(take.stockLevelId)
  }
  for (const id of touched) await recordChange(tx, ctx.tenantId, 'stock_level', id, 'upsert')
  return negative
}

/**
 * Put back what the given lines still hold: each line's net movements per stock level (SALE
 * minus earlier VOID/REFUND), so restocking the same line twice is a no-op.
 */
export async function restockLines(
  ctx: TenantContext,
  tx: TenantTx,
  lineIds: string[],
  reason: 'VOID' | 'REFUND',
) {
  if (lineIds.length === 0) return
  const movements = await tx.stockMovement.findMany({
    where: { orderLineId: { in: lineIds } },
    select: { stockLevelId: true, orderLineId: true, delta: true },
  })
  const held = new Map<string, { stockLevelId: string; orderLineId: string; quantity: number }>()
  for (const m of movements) {
    const key = `${m.stockLevelId}/${m.orderLineId}`
    const entry = held.get(key) ?? {
      stockLevelId: m.stockLevelId,
      orderLineId: m.orderLineId as string,
      quantity: 0,
    }
    entry.quantity -= m.delta
    held.set(key, entry)
  }
  const touched = new Set<string>()
  const sorted = [...held.entries()].sort(([a], [b]) => a.localeCompare(b))
  for (const [, { stockLevelId, orderLineId, quantity }] of sorted) {
    if (quantity <= 0) continue
    await tx.stockLevel.updateMany({
      where: { id: stockLevelId },
      data: { onHand: { increment: quantity } },
    })
    await tx.stockMovement.create({
      data: {
        id: uuidv7(),
        tenantId: ctx.tenantId,
        stockLevelId,
        delta: quantity,
        reason,
        orderLineId,
        actor: ctx.actor,
      },
    })
    touched.add(stockLevelId)
  }
  for (const id of touched) await recordChange(tx, ctx.tenantId, 'stock_level', id, 'upsert')
}

// ── lines ───────────────────────────────────────────────────────────────────

const variantForSale = (storeId: string) =>
  ({
    id: true,
    name: true,
    priceMinor: true,
    currency: true,
    archivedAt: true,
    stockLevel: { select: { id: true, storeId: true } },
    item: {
      select: {
        name: true,
        archivedAt: true,
        taxRate: { select: { rateBps: true } },
        storeItems: { where: { storeId }, select: { available: true, priceOverrideMinor: true } },
        modifierGroups: {
          select: {
            group: {
              select: { id: true, name: true, minSelect: true, maxSelect: true, archivedAt: true },
            },
          },
        },
      },
    },
  }) satisfies Prisma.VariantSelect

const modifierForSale = {
  id: true,
  groupId: true,
  name: true,
  priceDeltaMinor: true,
  archivedAt: true,
  stockLevel: { select: { id: true, storeId: true } },
} satisfies Prisma.ModifierSelect

/**
 * Snapshot, insert and take stock for new lines. Catalog lines are priced from the catalog (with
 * the store's price override, if any) and validated: the item must be sold in this store and the
 * modifier choice must satisfy each group's min/max. A variant's or modifier's stock level is
 * only drawn down when it belongs to the order's store.
 */
export async function insertLines(
  ctx: TenantContext,
  tx: TenantTx,
  order: LockedOrder,
  lines: AddLine[],
) {
  const ids = lines.map((l) => l.id ?? uuidv7())
  if (new Set(ids).size !== ids.length) throw invalid('Line ids must be unique')

  const variantIds = [...new Set(lines.flatMap((l) => ('variantId' in l ? [l.variantId] : [])))]
  const modifierIds = [...new Set(lines.flatMap((l) => ('variantId' in l ? l.modifierIds : [])))]
  const taxRateIds = [
    ...new Set(lines.flatMap((l) => ('taxRateId' in l && l.taxRateId ? [l.taxRateId] : []))),
  ]
  const [variants, modifiers, taxRates] = await Promise.all([
    tx.variant.findMany({
      where: { id: { in: variantIds } },
      select: variantForSale(order.storeId),
    }),
    tx.modifier.findMany({ where: { id: { in: modifierIds } }, select: modifierForSale }),
    tx.taxRate.findMany({
      where: { id: { in: taxRateIds }, archivedAt: null },
      select: { id: true, rateBps: true },
    }),
  ])
  const variantById = new Map(variants.map((v) => [v.id, v]))
  const modifierById = new Map(modifiers.map((m) => [m.id, m]))
  const rateById = new Map(taxRates.map((r) => [r.id, r.rateBps]))

  const takes: StockTake[] = []
  const lineRows: Prisma.OrderLineCreateManyInput[] = []
  const modifierRows: Prisma.OrderLineModifierCreateManyInput[] = []

  lines.forEach((line, index) => {
    const lineId = ids[index] as string
    const base = {
      id: lineId,
      tenantId: ctx.tenantId,
      orderId: order.id,
      quantity: line.quantity,
      note: line.note ?? null,
      addedBy: ctx.actor,
    }

    if (!('variantId' in line)) {
      let taxRateBps = 0
      if (line.taxRateId) {
        const rate = rateById.get(line.taxRateId)
        if (rate === undefined) throw invalid('Unknown or archived tax rate', { index })
        taxRateBps = rate
      }
      lineRows.push({
        ...base,
        itemName: line.name,
        unitPriceMinor: line.unitPriceMinor,
        taxRateBps,
        lineTotalMinor: safeMul(line.unitPriceMinor, line.quantity),
      })
      return
    }

    const variant = variantById.get(line.variantId)
    if (!variant || variant.archivedAt || variant.item.archivedAt) {
      throw unavailable('This item is no longer sold', { index, variantId: line.variantId })
    }
    const storeItem = variant.item.storeItems[0]
    if (storeItem && !storeItem.available) {
      throw unavailable('This item is not sold in this store', { index, variantId: variant.id })
    }
    if (variant.currency !== order.currency) {
      throw invalid(
        `The item is priced in ${variant.currency}, the order is in ${order.currency}`,
        {
          index,
        },
      )
    }

    // Modifiers: each must belong to one of the item's groups; each group's limits hold.
    const groups = new Map(
      variant.item.modifierGroups
        .filter((g) => !g.group.archivedAt)
        .map((g) => [g.group.id, g.group]),
    )
    const chosen = new Map<string, number>()
    if (new Set(line.modifierIds).size !== line.modifierIds.length) {
      throw invalid('A modifier was chosen twice', { index })
    }
    const lineModifiers = line.modifierIds.map((id) => {
      const modifier = modifierById.get(id)
      const group = modifier && groups.get(modifier.groupId)
      if (!modifier || modifier.archivedAt || !group) {
        throw invalid("A modifier isn't available for this item", { index, modifierId: id })
      }
      chosen.set(group.id, (chosen.get(group.id) ?? 0) + 1)
      return { modifier, group }
    })
    for (const group of groups.values()) {
      const n = chosen.get(group.id) ?? 0
      if (n < group.minSelect || n > group.maxSelect) {
        throw invalid(
          `Choose ${group.minSelect === group.maxSelect ? group.minSelect : `${group.minSelect}–${group.maxSelect}`} from "${group.name}"`,
          { index, groupId: group.id },
        )
      }
    }

    const unitPriceMinor = storeItem?.priceOverrideMinor ?? variant.priceMinor
    const modifiersTotalMinor = lineModifiers.reduce((s, m) => s + m.modifier.priceDeltaMinor, 0)
    if (unitPriceMinor + modifiersTotalMinor < 0) {
      throw invalid('Modifiers would make this line negative', { index })
    }
    lineRows.push({
      ...base,
      variantId: variant.id,
      itemName: variant.item.name,
      variantName: variant.name,
      unitPriceMinor,
      taxRateBps: variant.item.taxRate?.rateBps ?? 0,
      modifiersTotalMinor,
      lineTotalMinor: safeMul(unitPriceMinor + modifiersTotalMinor, line.quantity),
    })
    for (const { modifier, group } of lineModifiers) {
      modifierRows.push({
        id: uuidv7(),
        tenantId: ctx.tenantId,
        orderLineId: lineId,
        modifierId: modifier.id,
        groupName: group.name,
        name: modifier.name,
        priceDeltaMinor: modifier.priceDeltaMinor,
      })
    }

    for (const level of [variant.stockLevel, ...lineModifiers.map((m) => m.modifier.stockLevel)]) {
      if (level && level.storeId === order.storeId) {
        takes.push({ stockLevelId: level.id, orderLineId: lineId, quantity: line.quantity })
      }
    }
  })

  await tx.orderLine.createMany({ data: lineRows })
  if (modifierRows.length > 0) await tx.orderLineModifier.createMany({ data: modifierRows })
  await takeStock(ctx, tx, takes)
}

/**
 * Price the order's lines and discounts with the shared pricing function. `extra` adds fixed
 * line discounts that aren't recorded yet (what a promotion would do), before the others.
 */
export async function priceLines(tx: TenantTx, order: LockedOrder, extra: DiscountRule[] = []) {
  const [lines, discounts] = await Promise.all([
    tx.orderLine.findMany({
      where: { orderId: order.id },
      select: {
        id: true,
        unitPriceMinor: true,
        modifiersTotalMinor: true,
        quantity: true,
        taxRateBps: true,
        lineTotalMinor: true,
        voidedAt: true,
      },
    }),
    tx.orderDiscount.findMany({
      where: { orderId: order.id, removedAt: null },
      select: storedDiscountSelect,
    }),
  ])
  const allocated = allocate(lines, discounts, extra)
  const byLine = allocated.byLine
  const priced = priceOrder({
    currency: order.currency,
    pricesIncludeTax: order.pricesIncludeTax,
    lines: lines.map((l) => ({
      unitPriceMinor: l.unitPriceMinor,
      modifierDeltasMinor: l.modifiersTotalMinor === 0 ? [] : [l.modifiersTotalMinor],
      quantity: l.quantity,
      taxRateBps: l.taxRateBps,
      voided: l.voidedAt !== null,
      discountMinor: byLine.get(l.id) ?? 0,
    })),
  })
  return { ...priced, discounts: allocated.amounts, stored: discounts }
}

/** Recompute the order's totals from its lines and discounts. */
export async function reprice(tx: TenantTx, order: LockedOrder) {
  const priced = await priceLines(tx, order)
  // Percentages and order-wide discounts follow the lines; keep what each comes to current.
  for (const d of priced.stored) {
    const amountMinor = priced.discounts.get(d.id) ?? 0
    if (amountMinor !== d.amountMinor) {
      await tx.orderDiscount.update({ where: { id: d.id }, data: { amountMinor } })
    }
  }
  await tx.order.update({
    where: { id: order.id },
    data: {
      subtotalMinor: priced.subtotalMinor,
      discountMinor: priced.discountMinor,
      taxMinor: priced.taxMinor,
      totalMinor: priced.totalMinor,
    },
  })
}

// ── mutations ───────────────────────────────────────────────────────────────

/** A table in the order's store that isn't archived (docs/design/tables.md). */
export async function assertTable(tx: TenantTx, storeId: string, tableId: string) {
  const table = await tx.floorTable.findUnique({
    where: { id: tableId },
    select: { storeId: true, archivedAt: true },
  })
  if (!table || table.storeId !== storeId) throw notFound('Table')
  if (table.archivedAt) throw new HttpError(409, 'invalid_state', 'The table is archived')
}

export async function assertStaff(tx: TenantTx, staffProfileId: string) {
  const staff = await tx.staffProfile.findUnique({
    where: { id: staffProfileId },
    select: { id: true },
  })
  if (!staff) throw notFound('Staff profile')
}

/** Returns `created: false` when an order with this id already exists (a retried create). */
/** `online` sets an online order's fields (domain/online.ts); it's created in the same insert. */
export async function createOrder(
  ctx: TenantContext,
  input: CreateOrder,
  online?: Omit<
    Prisma.OrderUncheckedCreateInput,
    'id' | 'tenantId' | 'storeId' | 'number' | 'currency' | 'pricesIncludeTax' | 'openedBy'
  >,
) {
  assertStoreAccess(ctx, input.storeId)
  if (input.id) {
    const existing = await ctx.db.order.findUnique({
      where: { id: input.id },
      select: { id: true },
    })
    if (existing) return { order: await loadOrder(ctx, ctx.db, input.id), created: false }
  }
  const id = input.id ?? uuidv7()

  const order = await ctx.db.$transaction(async (tx) => {
    const store = await tx.store.findUnique({
      where: { id: input.storeId },
      select: { archivedAt: true },
    })
    if (!store) throw notFound('Store')
    if (store.archivedAt) throw new HttpError(409, 'invalid_state', 'The store is archived')
    if (input.staffProfileId) await assertStaff(tx, input.staffProfileId)
    if (input.tableId) await assertTable(tx, input.storeId, input.tableId)
    // Row-locks the store, so numbers are handed out one at a time.
    const { nextOrderNumber, currency, pricesIncludeTax } = await tx.store.update({
      where: { id: input.storeId },
      data: { nextOrderNumber: { increment: 1 } },
      select: { nextOrderNumber: true, currency: true, pricesIncludeTax: true },
    })
    await tx.order.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        storeId: input.storeId,
        customerId: input.customerId,
        staffProfileId: input.staffProfileId,
        number: String(nextOrderNumber - 1),
        source: ctx.terminal ? 'POS' : input.source,
        terminalId: ctx.terminal?.id ?? null,
        isTab: input.isTab,
        tabName: input.tabName,
        tableId: input.tableId,
        note: input.note,
        currency,
        pricesIncludeTax,
        openedBy: ctx.actor,
        ...online,
      },
    })
    const locked = { id, storeId: input.storeId, status: 'OPEN', currency, pricesIncludeTax }
    if (input.lines.length > 0) {
      await insertLines(ctx, tx, locked, input.lines)
      await refreshPromotions(ctx, tx, locked)
      await reprice(tx, locked)
    }
    if (online) {
      await emit(ctx, tx, 'order.placed', id)
      await markPaidIfCovered(ctx, tx, id) // nothing to pay
    }
    return loadOrder(ctx, tx, id)
  })
  return { order, created: true }
}

export async function updateOrder(ctx: TenantContext, id: string, input: UpdateOrder) {
  const { expectedVersion, ...fields } = input
  return ctx.db.$transaction(async (tx) => {
    const order = await lockOrder(ctx, tx, id, expectedVersion)
    const current = await tx.order.findUnique({
      where: { id },
      select: { isTab: true, tabName: true, customerId: true },
    })
    if (fields.tableId) await assertTable(tx, order.storeId, fields.tableId)
    if (fields.staffProfileId) await assertStaff(tx, fields.staffProfileId)
    const isTab = fields.isTab ?? current?.isTab
    const tabName = fields.tabName === undefined ? current?.tabName : fields.tabName
    if (isTab && !tabName) throw invalid('A tab needs a name', { path: ['tabName'] })
    if (fields.customerId !== undefined && fields.customerId !== current?.customerId) {
      await assertNoRedemptions(tx, id)
      if (fields.customerId) {
        const customer = await tx.customer.findUnique({
          where: { id: fields.customerId },
          select: { archivedAt: true },
        })
        if (!customer || customer.archivedAt) throw notFound('Customer')
      }
    }
    await tx.order.update({ where: { id }, data: fields })
    return loadOrder(ctx, tx, id)
  })
}

export async function addLines(ctx: TenantContext, id: string, input: AddLines) {
  return ctx.db.$transaction(async (tx) => {
    const order = await lockOrder(ctx, tx, id, input.expectedVersion)
    const lineIds = input.lines.flatMap((l) => (l.id ? [l.id] : []))
    if (lineIds.length > 0) {
      const existing = await tx.orderLine.count({ where: { id: { in: lineIds } } })
      if (existing > 0) throw new HttpError(409, 'conflict', 'A line with this id already exists')
    }
    await insertLines(ctx, tx, order, input.lines)
    await refreshPromotions(ctx, tx, order)
    await reprice(tx, order)
    return loadOrder(ctx, tx, id)
  })
}

export async function voidLine(ctx: TenantContext, id: string, lineId: string, input: VoidRequest) {
  return ctx.db.$transaction(async (tx) => {
    const order = await lockOrder(ctx, tx, id, input.expectedVersion)
    const { count } = await tx.orderLine.updateMany({
      where: { id: lineId, orderId: id, voidedAt: null },
      data: { voidedAt: new Date(), voidedBy: ctx.actor, voidReason: input.reason },
    })
    if (count === 0) {
      const line = await tx.orderLine.findUnique({
        where: { id: lineId },
        select: { orderId: true },
      })
      if (!line || line.orderId !== id) throw notFound('Order line')
      throw new HttpError(409, 'invalid_state', 'The line is already voided')
    }
    await restockLines(ctx, tx, [lineId], 'VOID')
    await refreshPromotions(ctx, tx, order)
    await reprice(tx, order)
    const result = await loadOrder(ctx, tx, id)
    if (result.paidMinor > result.totalMinor) {
      throw new HttpError(
        409,
        'invalid_state',
        'Voiding this line would leave the order overpaid; refund a payment first',
      )
    }
    return result
  })
}

/** Abandon an open order. Orders with a successful payment must be refunded instead. */
export async function voidOrder(ctx: TenantContext, id: string, input: VoidRequest) {
  return ctx.db.$transaction(async (tx) => {
    await lockOrder(ctx, tx, id, input.expectedVersion)
    if ((await committedMinor(tx, id)) > 0) {
      throw new HttpError(409, 'invalid_state', 'The order has payments; refund them instead')
    }
    const lines = await tx.orderLine.findMany({
      where: { orderId: id, voidedAt: null },
      select: { id: true },
    })
    await restockLines(
      ctx,
      tx,
      lines.map((l) => l.id),
      'VOID',
    )
    const voided = await tx.order.update({
      where: { id },
      data: {
        status: 'VOIDED',
        voidedAt: new Date(),
        voidedBy: ctx.actor,
        voidReason: input.reason,
      },
      select: { fulfillment: true, refundedMinor: true },
    })
    await returnAllRedemptions(ctx, tx, id)
    await emit(ctx, tx, 'order.voided', id)
    // An online order is canceled with it, and its customer told.
    if (voided.fulfillment) {
      await tx.order.update({ where: { id }, data: { fulfillment: 'CANCELED' } })
      await emit(ctx, tx, 'order.canceled', id, {
        reason: input.reason,
        refunded: voided.refundedMinor > 0,
      })
    }
    return loadOrder(ctx, tx, id)
  })
}

export async function completeOrder(ctx: TenantContext, id: string, input: CompleteOrder) {
  return ctx.db.$transaction(async (tx) => {
    await lockOrder(ctx, tx, id, input.expectedVersion)
    const current = await loadOrder(ctx, tx, id)
    if (!current.lines.some((l) => l.voidedAt === null)) {
      throw new HttpError(409, 'invalid_state', 'The order has no lines; void it instead')
    }
    if (current.balanceDueMinor > 0) {
      throw new HttpError(409, 'balance_due', 'The order has an unpaid balance', {
        balanceDueMinor: current.balanceDueMinor,
      })
    }
    if (input.taxProfileId) {
      const profile = await tx.customerTaxProfile.findUnique({
        where: { id: input.taxProfileId },
        select: { archivedAt: true },
      })
      if (!profile || profile.archivedAt) throw notFound('Tax details')
    }
    const completed = await tx.order.update({
      where: { id },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        completedBy: ctx.actor,
        ...(input.taxProfileId === undefined ? {} : { taxProfileId: input.taxProfileId }),
      },
      select: { fulfillment: true },
    })
    // Completing an online order is handing it over.
    if (completed.fulfillment) {
      await tx.order.update({ where: { id }, data: { fulfillment: 'PICKED_UP' } })
    }
    // The sale's tax document, if the business issues them: built here, sent after.
    await issueForOrder(ctx, tx, id)
    await settleOrder(ctx, tx, id)
    await emit(ctx, tx, 'order.completed', id)
    return loadOrder(ctx, tx, id)
  })
}

/** Returns `created: false` if the id already exists on this order (a retried request). */
async function existingOn(
  find: () => Promise<{ orderId: string } | null>,
  orderId: string,
  what: string,
) {
  const existing = await find()
  if (!existing) return false
  if (existing.orderId !== orderId) throw new HttpError(409, 'conflict', `${what} id already used`)
  return true
}

function adapterFor(ctx: TenantContext, method: string, provider?: string) {
  const adapter = ctx.payments.find(
    (a) => a.methods.includes(method as never) && (!provider || a.id === provider),
  )
  if (!adapter) throw invalid(`No payment adapter is configured for ${method}`)
  return adapter
}

/** Refuse a payment through a module that can't take one now, saying why. Asks the module now. */
async function assertAvailable(ctx: TenantContext, adapter: PaymentAdapter) {
  const module = await moduleOf(ctx, adapter, { fresh: true })
  if (!module.available) {
    throw new HttpError(
      409,
      'payment_unavailable',
      `${module.label} can't take payments right now. ${module.message ?? ''}`.trim(),
      { provider: adapter.id, status: module.status },
    )
  }
}

/** Unpaid checkouts reserve their amount; cancel the ones past their expiry. */
export async function expireCheckouts(ctx: TenantContext, orderId?: string) {
  const expired = await ctx.db.payment.findMany({
    where: {
      status: 'PENDING',
      expiresAt: { lt: new Date() },
      ...(orderId ? { orderId } : {}),
    },
    select: { id: true, orderId: true },
    take: 200,
  })
  for (const p of expired) {
    // Ask the provider first: the customer may have just paid. Then close it there too.
    const paid = await closeAtProvider(ctx, p.id)
    await settlePayment(
      ctx,
      p.orderId,
      p.id,
      paid ?? { status: 'FAILED', failureReason: 'Not paid in time', canceled: true },
    )
  }
  return expired.length
}

/** A checkout payment with what its adapter needs. */
async function checkoutOf(ctx: TenantContext, paymentId: string) {
  const p = await ctx.db.payment.findUnique({
    where: { id: paymentId },
    select: {
      id: true,
      orderId: true,
      status: true,
      method: true,
      provider: true,
      amountMinor: true,
      tipMinor: true,
      currency: true,
      expiresAt: true,
      externalId: true,
      checkoutToken: true,
    },
  })
  if (!p) return null
  const adapter = p.provider ? ctx.payments.find((a) => a.id === p.provider) : undefined
  const payment: CheckoutPayment = {
    id: p.id,
    tenantId: ctx.tenantId,
    orderId: p.orderId,
    amountMinor: p.amountMinor,
    tipMinor: p.tipMinor,
    currency: p.currency,
    expiresAt: p.expiresAt,
    externalId: p.externalId,
  }
  return { row: p, adapter, payment }
}

/**
 * Before canceling a checkout: if the provider says it was paid, return that outcome; otherwise
 * close it at the provider (best effort) and return null.
 */
async function closeAtProvider(ctx: TenantContext, paymentId: string) {
  const found = await checkoutOf(ctx, paymentId)
  const checkout = found?.adapter?.checkout
  if (!found?.adapter || !checkout) return null
  const account = await accountFor(ctx, found.adapter)
  try {
    const result = await checkout.check?.(found.payment, account)
    if (result?.status === 'SUCCESS') return result
    await checkout.cancel?.(found.payment, account)
  } catch (error) {
    console.error(`tala: payment adapter "${found.adapter.id}" could not close a checkout`, error)
  }
  return null
}

/**
 * Bring a checkout payment in line with the provider: a pending one settles if the provider has
 * an outcome. A payment the provider approved after Tala canceled it becomes a review item, so
 * the money is refunded or recorded by a person, never lost.
 */
export async function reconcilePayment(ctx: TenantContext, paymentId: string) {
  const found = await checkoutOf(ctx, paymentId)
  if (!found) throw notFound('Payment')
  const check = found.adapter?.checkout?.check
  if (!found.adapter || !check || found.row.status === 'SUCCESS') return found.row.orderId
  const result = await check(found.payment, await accountFor(ctx, found.adapter))
  if (!result) return found.row.orderId
  if (found.row.status === 'PENDING') {
    await settlePayment(ctx, found.row.orderId, paymentId, result)
  } else if (result.status === 'SUCCESS') {
    await ctx.db.$transaction(async (tx) => {
      const known = await tx.reviewItem.count({
        where: { subjectType: 'payment', subjectId: paymentId, kind: 'PAYMENT_MISMATCH' },
      })
      if (known > 0) return
      await tx.reviewItem.create({
        data: {
          id: uuidv7(),
          tenantId: ctx.tenantId,
          kind: 'PAYMENT_MISMATCH',
          subjectType: 'payment',
          subjectId: paymentId,
          details: {
            reason: 'paid_after_cancel',
            orderId: found.row.orderId,
            provider: found.adapter?.id ?? null,
            amountMinor: found.row.amountMinor + found.row.tipMinor,
            currency: found.row.currency,
            reference: result.reference ?? null,
            message: `The customer paid through ${found.adapter?.label ?? found.adapter?.id} after the payment was canceled in Tala. Refund it at the provider, or take it as payment for the order.`,
          },
        },
      })
    })
  }
  return found.row.orderId
}

/** The register's poll: ask the provider about a payment waiting for the customer. */
export async function checkPayment(ctx: TenantContext, orderId: string, paymentId: string) {
  const found = await checkoutOf(ctx, paymentId)
  if (!found || found.row.orderId !== orderId) throw notFound('Payment')
  if (found.row.status === 'PENDING') {
    try {
      await reconcilePayment(ctx, paymentId)
    } catch (error) {
      console.error(`tala: payment adapter "${found.adapter?.id}" check failed`, error)
    }
  }
  await expireCheckouts(ctx, orderId)
  return loadOrder(ctx, ctx.db, orderId)
}

/**
 * A manager confirms by hand that a payment waiting for the customer was made (e.g. the
 * provider's confirmation never arrived): the checkout is closed and the amount recorded as an
 * external payment with the given reference. Logged.
 */
export async function recordByHand(
  ctx: TenantContext,
  orderId: string,
  paymentId: string,
  reference: string,
) {
  const found = await checkoutOf(ctx, paymentId)
  if (!found || found.row.orderId !== orderId) throw notFound('Payment')
  if (found.row.status !== 'PENDING' || !found.row.checkoutToken) {
    throw new HttpError(
      409,
      'invalid_state',
      'Only a payment waiting for the customer can be confirmed',
    )
  }
  const paid = await closeAtProvider(ctx, paymentId)
  if (paid) return settlePayment(ctx, orderId, paymentId, paid)
  // Promotions for paying this way stay: the customer did pay this way.
  await settlePayment(ctx, orderId, paymentId, {
    status: 'FAILED',
    failureReason: 'Confirmed by hand',
    canceled: true,
    keepDiscounts: true,
  })
  const recordedId = uuidv7()
  await createPayment(
    ctx,
    orderId,
    {
      id: recordedId,
      method: found.row.method,
      amountMinor: found.row.amountMinor,
      tipMinor: found.row.tipMinor,
      external: true,
      reference,
    },
    // Not the business's card terminal: it stays "Card (outside Tala)", with the reference.
    { defaultType: false },
  )
  await ctx.db.$transaction(async (tx) => {
    await tx.orderDiscount.updateMany({
      where: { paymentId, removedAt: null },
      data: { paymentId: recordedId },
    })
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'payment.confirmed_by_hand',
      subjectType: 'payment',
      subjectId: paymentId,
      details: {
        orderId,
        provider: found.adapter?.id ?? found.row.provider,
        amountMinor: found.row.amountMinor,
        tipMinor: found.row.tipMinor,
        reference,
      },
    })
  })
  return loadOrder(ctx, ctx.db, orderId)
}

/**
 * Record a pending payment's outcome, once: only a payment still `PENDING` changes, so a racing
 * retry, a late submission and an expiry can't settle it twice.
 */
export async function settlePayment(
  ctx: TenantContext,
  orderId: string,
  paymentId: string,
  result: ChargeResult & { canceled?: boolean; keepDiscounts?: boolean },
) {
  return ctx.db.$transaction(async (tx) => {
    const locked = await lockOrder(ctx, tx, orderId, undefined, { requireOpen: false })
    const status = result.status === 'SUCCESS' ? 'SUCCESS' : result.canceled ? 'CANCELED' : 'FAILED'
    const changed = await tx.payment.updateMany({
      where: { id: paymentId, status: 'PENDING' },
      data: {
        status,
        externalId: result.externalId ?? undefined,
        failureReason: status === 'SUCCESS' ? null : (result.failureReason ?? 'Declined'),
        asset: result.asset ?? undefined,
        payer: result.payer ?? undefined,
        reference: result.reference ?? undefined,
      },
    })
    if (changed.count === 1) {
      const payment = await tx.payment.findUniqueOrThrow({
        where: { id: paymentId },
        select: { tipMinor: true },
      })
      if (status === 'SUCCESS' && payment.tipMinor > 0) {
        await tx.order.update({
          where: { id: orderId },
          data: { tipMinor: { increment: payment.tipMinor } },
        })
      }
      // Promotions for paying this way come off if it didn't go through.
      if (status !== 'SUCCESS' && !result.keepDiscounts) {
        await removePaymentDiscounts(
          ctx,
          tx,
          locked,
          paymentId,
          status === 'CANCELED' ? 'Payment canceled' : 'Payment failed',
        )
      }
      await emit(ctx, tx, status === 'SUCCESS' ? 'payment.succeeded' : 'payment.failed', orderId, {
        paymentId,
      })
      if (status === 'SUCCESS') await markPaidIfCovered(ctx, tx, orderId)
    }
    return loadOrder(ctx, tx, orderId)
  })
}

const CHECKOUT_TOKEN_BYTES = 24
export const newCheckoutToken = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(CHECKOUT_TOKEN_BYTES))
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/** Cancel a payment the customer hasn't completed yet (the register's "Cancel"). */
export async function cancelPayment(ctx: TenantContext, orderId: string, paymentId: string) {
  const payment = await ctx.db.payment.findUnique({
    where: { id: paymentId },
    select: { orderId: true, status: true, checkoutToken: true },
  })
  if (!payment || payment.orderId !== orderId) throw notFound('Payment')
  if (payment.status !== 'PENDING' || !payment.checkoutToken) {
    throw new HttpError(
      409,
      'invalid_state',
      'Only a payment waiting for the customer can be canceled',
    )
  }
  // If the customer paid at the last moment, that wins over the cancel.
  const paid = await closeAtProvider(ctx, paymentId)
  return settlePayment(
    ctx,
    orderId,
    paymentId,
    paid ?? { status: 'FAILED', failureReason: 'Canceled', canceled: true },
  )
}

/**
 * Take a payment. Cash is recorded as successful in one transaction. Other methods go through
 * their adapter: the payment is recorded `PENDING` (reserving its amount against the balance),
 * the adapter is called outside the transaction, and the outcome is stored.
 */
export async function createPayment(
  ctx: TenantContext,
  id: string,
  input: CreatePayment,
  { defaultType = true } = {},
) {
  const paymentId = input.id ?? uuidv7()
  if (
    input.id &&
    (await existingOn(
      () => ctx.db.payment.findUnique({ where: { id: paymentId }, select: { orderId: true } }),
      id,
      'Payment',
    ))
  ) {
    return { order: await loadOrder(ctx, ctx.db, id), created: false }
  }
  // A payment type (the business's card terminal, a transfer) is an external payment of its method.
  let type: { id: string; name: string; method: string } | null = input.paymentTypeId
    ? await paymentTypeFor(ctx, input.paymentTypeId, input.reference)
    : null
  if (type && input.method !== type.method) {
    throw invalid(`"${type.name}" takes ${type.method} payments`)
  }
  const external = input.external || type !== null
  // Older registers record card terminals without a type: file them under the matching one.
  if (external && !type && defaultType && input.method !== 'CASH') {
    type = await ctx.db.paymentType.findFirst({
      where: { method: input.method, archivedAt: null },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, method: true },
    })
  }
  // Cash and externally charged payments are recorded as they are; others go through an adapter.
  const adapter =
    input.method === 'CASH' || external ? null : adapterFor(ctx, input.method, input.provider)
  let account: PaymentAccountContext | null = null
  let checkout: { token: string; expiresAt: Date } | null = null
  if (adapter) {
    await assertAvailable(ctx, adapter)
    account = await accountFor(ctx, adapter)
    await expireCheckouts(ctx, id)
    if (adapter.checkout) {
      checkout = {
        token: newCheckoutToken(),
        expiresAt: new Date(Date.now() + (adapter.checkout.expiresInMinutes ?? 15) * 60_000),
      }
    } else if (!adapter.charge) {
      throw invalid(`The payment adapter "${adapter.id}" can't take payments`)
    }
  }

  const provider = adapter?.id ?? (external ? EXTERNAL_PROVIDER : null)
  const pending = await ctx.db.$transaction(async (tx) => {
    const locked = await lockOrder(ctx, tx, id, input.expectedVersion)
    const committed = await committedMinor(tx, id)
    // Promotions for paying this way apply when this one payment covers the whole balance; it's
    // then for the reduced balance.
    let plan =
      committed === 0
        ? await planForPayment(ctx, tx, locked, { method: input.method, provider })
        : null
    if (plan && input.amountMinor < plan.totalMinor) plan = null
    const totalMinor = plan ? plan.totalMinor : (await loadOrder(ctx, tx, id)).totalMinor
    const amountMinor = plan ? plan.totalMinor : input.amountMinor
    const dueMinor = Math.max(totalMinor - committed, 0)
    if (amountMinor > dueMinor) {
      throw invalid('The payment is more than the balance due', { balanceDueMinor: dueMinor })
    }
    await tx.payment.create({
      data: {
        id: paymentId,
        tenantId: ctx.tenantId,
        orderId: id,
        method: input.method,
        provider,
        terminalId: ctx.terminal?.id ?? null,
        status: adapter ? 'PENDING' : 'SUCCESS',
        amountMinor,
        tipMinor: input.tipMinor,
        currency: locked.currency,
        checkoutToken: checkout?.token ?? null,
        expiresAt: checkout?.expiresAt ?? null,
        reference: external ? (input.reference ?? null) : null,
        paymentTypeId: type?.id ?? null,
      },
    })
    if (plan) await applyPlan(ctx, tx, locked, plan, paymentId)
    if (adapter) return { ...locked, amountMinor }
    if (input.tipMinor > 0) {
      await tx.order.update({ where: { id }, data: { tipMinor: { increment: input.tipMinor } } })
    }
    await emit(ctx, tx, 'payment.succeeded', id, { paymentId })
    await markPaidIfCovered(ctx, tx, id)
    return null
  })
  if (!adapter || !pending || !account) {
    return { order: await loadOrder(ctx, ctx.db, id), created: true }
  }

  const described = await ctx.db.order.findUniqueOrThrow({
    where: { id },
    select: { number: true, store: { select: { name: true } } },
  })
  const request = {
    tenantId: ctx.tenantId,
    storeId: pending.storeId,
    orderId: id,
    paymentId,
    method: input.method,
    amountMinor: pending.amountMinor,
    tipMinor: input.tipMinor,
    currency: pending.currency,
    description: `Order ${described.number} · ${described.store.name}`,
  }
  if (adapter.checkout) {
    // The customer completes it on the checkout page; it stays PENDING until then.
    try {
      const started = await adapter.checkout.start?.(request, account)
      if (started?.externalId) {
        await ctx.db.payment.update({
          where: { id: paymentId },
          data: { externalId: started.externalId },
        })
      }
    } catch (error) {
      const order = await settlePayment(ctx, id, paymentId, {
        status: 'FAILED',
        failureReason:
          error instanceof PaymentUnavailableError ? error.message : 'Could not start the payment',
        canceled: true,
      })
      if (error instanceof PaymentUnavailableError) {
        throw new HttpError(409, 'payment_unavailable', error.message)
      }
      console.error(`tala: payment adapter "${adapter.id}" failed to start`, error)
      return { order, created: true }
    }
    return { order: await loadOrder(ctx, ctx.db, id), created: true }
  }

  let result: ChargeResult
  try {
    result = await (adapter.charge as NonNullable<PaymentAdapter['charge']>)(request, account)
  } catch (error) {
    console.error(`tala: payment adapter "${adapter.id}" failed`, error)
    result = { status: 'FAILED', failureReason: 'The payment processor returned an error' }
  }
  return { order: await settlePayment(ctx, id, paymentId, result), created: true }
}

/**
 * Refund (part of) a successful payment. Cash refunds succeed at once; others go through the
 * payment's adapter, in the same two steps as a charge. Named lines can have their stock put
 * back; refunding a line twice never restocks it twice.
 */
export async function createRefund(ctx: TenantContext, id: string, input: CreateRefund) {
  const refundId = input.id ?? uuidv7()
  if (
    input.id &&
    (await existingOn(
      async () => {
        const r = await ctx.db.refund.findUnique({
          where: { id: refundId },
          select: { payment: { select: { orderId: true } } },
        })
        return r && { orderId: r.payment.orderId }
      },
      id,
      'Refund',
    ))
  ) {
    return { order: await loadOrder(ctx, ctx.db, id), created: false }
  }

  const prepared = await ctx.db.$transaction(async (tx) => {
    const locked = await lockOrder(ctx, tx, id, undefined, { requireOpen: false })
    if (locked.status === 'VOIDED') throw notOpen(locked.status)
    const payment = await tx.payment.findUnique({
      where: { id: input.paymentId },
      select: {
        orderId: true,
        status: true,
        provider: true,
        externalId: true,
        payer: true,
        amountMinor: true,
        currency: true,
        refunds: { select: { status: true, amountMinor: true } },
      },
    })
    if (!payment || payment.orderId !== id) throw notFound('Payment')
    if (payment.status !== 'SUCCESS') {
      throw new HttpError(409, 'invalid_state', 'Only successful payments can be refunded')
    }
    const refundable =
      payment.amountMinor -
      payment.refunds.reduce((s, r) => (r.status === 'FAILED' ? s : s + r.amountMinor), 0)
    if (input.amountMinor > refundable) {
      throw invalid('The refund is more than what is left of the payment', {
        refundableMinor: refundable,
      })
    }
    const lineIds = [...new Set(input.lineIds)]
    if (lineIds.length > 0) {
      const found = await tx.orderLine.count({
        where: { id: { in: lineIds }, orderId: id, voidedAt: null },
      })
      if (found !== lineIds.length) throw invalid('A line is not on this order or is voided')
    }

    // Cash and external payments are refunded outside Tala (the drawer, the card terminal) and
    // recorded here; others go back through their adapter.
    const viaAdapter = payment.provider && payment.provider !== EXTERNAL_PROVIDER
    const found = viaAdapter ? ctx.payments.find((a) => a.id === payment.provider) : undefined
    if (viaAdapter && !found) {
      throw invalid(`The payment adapter "${payment.provider}" is not configured`)
    }
    // Adapters without `refund` are refunded in the provider's dashboard; Tala records it.
    const adapter = found?.refund ? found : undefined
    await tx.refund.create({
      data: {
        id: refundId,
        tenantId: ctx.tenantId,
        paymentId: input.paymentId,
        amountMinor: input.amountMinor,
        currency: payment.currency,
        reason: input.reason,
        status: adapter ? 'PENDING' : 'SUCCESS',
        lineIds,
        restock: input.restock,
        actor: ctx.actor,
      },
    })
    if (adapter) return { adapter, payment, lineIds }
    if (input.restock) await restockLines(ctx, tx, lineIds, 'REFUND')
    await tx.order.update({
      where: { id },
      data: { refundedMinor: { increment: input.amountMinor } },
    })
    await takeBackForRefund(ctx, tx, id)
    await emit(ctx, tx, 'refund.succeeded', id, { refundId, paymentId: input.paymentId })
    return null
  })
  if (!prepared) return { order: await loadOrder(ctx, ctx.db, id), created: true }

  let result: RefundResult
  try {
    result = await (prepared.adapter.refund as NonNullable<PaymentAdapter['refund']>)(
      {
        tenantId: ctx.tenantId,
        paymentId: input.paymentId,
        refundId,
        externalId: prepared.payment.externalId,
        payer: prepared.payment.payer,
        amountMinor: input.amountMinor,
        currency: prepared.payment.currency,
      },
      await accountFor(ctx, prepared.adapter),
    )
  } catch (error) {
    console.error(`tala: payment adapter "${prepared.adapter.id}" refund failed`, error)
    result = { status: 'FAILED', failureReason: 'The payment processor returned an error' }
  }
  const order = await ctx.db.$transaction(async (tx) => {
    await lockOrder(ctx, tx, id, undefined, { requireOpen: false })
    await tx.refund.update({
      where: { id: refundId },
      data: {
        status: result.status,
        externalId: result.externalId ?? null,
        failureReason:
          result.status === 'FAILED' ? (result.failureReason ?? 'Refund failed') : null,
      },
    })
    if (result.status === 'SUCCESS') {
      if (input.restock) await restockLines(ctx, tx, prepared.lineIds, 'REFUND')
      await tx.order.update({
        where: { id },
        data: { refundedMinor: { increment: input.amountMinor } },
      })
      await takeBackForRefund(ctx, tx, id)
      await emit(ctx, tx, 'refund.succeeded', id, { refundId, paymentId: input.paymentId })
    }
    return loadOrder(ctx, tx, id)
  })
  return { order, created: true }
}
