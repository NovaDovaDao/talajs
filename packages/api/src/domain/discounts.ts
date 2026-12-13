import {
  type AddDiscount,
  allocateDiscounts,
  type DiscountRule,
  divRoundHalfUp,
  type RemoveDiscount,
  safeMul,
  uuidv7,
} from '@talajs/contracts'
import { HttpError, notFound } from '../errors.js'
import type { TenantContext } from '../types.js'
import { audit } from './audit.js'
import { removeRedemption } from './loyalty.js'
import { committedMinor, loadOrder, lockOrder, reprice } from './orders.js'
import { removePromotionDiscounts } from './promotions.js'

/**
 * Discounts on orders (docs/design/promotions.md). Every reader works out what each discount
 * comes to with `allocateDiscounts` from @talajs/contracts, so the order, its tax document and its
 * receipt agree.
 */

export interface StoredDiscount {
  id: string
  lineId: string | null
  kind: string
  value: number
  source: string
  createdAt: Date
}

export interface PricedLineRow {
  id: string
  lineTotalMinor: number
  voidedAt: Date | null
}

const SOURCE_ORDER: Record<string, number> = { PROMOTION: 0, MANUAL: 1, LOYALTY: 2 }

/** Promotions first, then manual discounts, then points, each in the order they were added. */
export function discountRules(discounts: StoredDiscount[]): DiscountRule[] {
  return [...discounts]
    .sort(
      (a, b) =>
        (SOURCE_ORDER[a.source] ?? 1) - (SOURCE_ORDER[b.source] ?? 1) ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    )
    .map((d) => ({
      id: d.id,
      lineId: d.lineId,
      kind: d.kind === 'PERCENT' ? 'PERCENT' : 'AMOUNT',
      value: d.value,
    }))
}

/** What each discount comes to and each line's total discount. */
export function allocate(
  lines: PricedLineRow[],
  discounts: StoredDiscount[],
  extra: DiscountRule[] = [],
) {
  return allocateDiscounts(
    lines.map((l) => ({ id: l.id, totalMinor: l.voidedAt ? 0 : l.lineTotalMinor })),
    [...extra, ...discountRules(discounts)],
  )
}

export const storedDiscountSelect = {
  id: true,
  lineId: true,
  kind: true,
  value: true,
  source: true,
  amountMinor: true,
  createdAt: true,
} as const

const approvalRequired = (message: string, details: unknown) =>
  new HttpError(403, 'approval_required', message, details)
const invalid = (message: string, details?: unknown) =>
  new HttpError(422, 'validation_error', message, details)

/** Who a PIN belongs to at this store, with their role (checked online, with the lockout). */
export type CheckPin = (
  storeId: string,
  pin: string,
) => Promise<{ id: string; displayName: string | null; role: string | null }>

const isManager = (role: string | null | undefined) => role === 'MANAGER' || role === 'OWNER'

export async function addDiscount(
  ctx: TenantContext,
  orderId: string,
  input: AddDiscount,
  checkPin: CheckPin,
) {
  const id = input.id ?? uuidv7()
  if (input.id) {
    const existing = await ctx.db.orderDiscount.findUnique({
      where: { id },
      select: { orderId: true },
    })
    if (existing) {
      if (existing.orderId !== orderId)
        throw new HttpError(409, 'conflict', 'Discount id already used')
      return { order: await loadOrder(ctx, ctx.db, orderId), created: false }
    }
  }
  // The PIN is checked first, outside the transaction: a wrong one counts towards the lockout.
  let approver: { id: string; role: string | null } | null = null
  if (input.approvalPin) {
    const current = await ctx.db.order.findUnique({
      where: { id: orderId },
      select: { storeId: true },
    })
    if (!current) throw notFound('Order')
    approver = await checkPin(current.storeId, input.approvalPin)
    if (!isManager(approver.role)) {
      throw approvalRequired("That PIN isn't a manager's", {})
    }
  }

  const order = await ctx.db.$transaction(async (tx) => {
    const locked = await lockOrder(ctx, tx, orderId, input.expectedVersion)
    const [lines, discounts, tenant] = await Promise.all([
      tx.orderLine.findMany({
        where: { orderId },
        select: { id: true, lineTotalMinor: true, voidedAt: true },
      }),
      tx.orderDiscount.findMany({
        where: { orderId, removedAt: null },
        select: storedDiscountSelect,
      }),
      tx.tenant.findFirst({ select: { staffDiscountLimitBps: true } }),
    ])
    if (input.lineId) {
      const line = lines.find((l) => l.id === input.lineId)
      if (!line) throw notFound('Order line')
      if (line.voidedAt) throw new HttpError(409, 'invalid_state', 'The line is voided')
    }
    const rule = { id, lineId: input.lineId ?? null, kind: input.kind, value: input.value }
    const after = allocate(lines, [
      ...discounts,
      { ...rule, source: 'MANUAL', createdAt: new Date() },
    ])
    const amountMinor = after.amounts.get(id) ?? 0
    if (amountMinor === 0) throw invalid('There is nothing left to discount')

    // The staff limit, on everything taken off manually from what promotions left: on the line,
    // or on the whole order.
    if (!isManager(ctx.role) && !approver) {
      const limitBps = tenant?.staffDiscountLimitBps ?? 0
      const promotions = allocate(
        lines,
        discounts.filter((d) => d.source === 'PROMOTION'),
      )
      const manual = [...discounts.filter((d) => d.source === 'MANUAL'), { ...rule }]
      const onTarget = manual.filter((d) => (input.lineId ? d.lineId === input.lineId : true))
      const taken = onTarget.reduce((s, d) => s + (after.amounts.get(d.id) ?? 0), 0)
      const base = lines
        .filter((l) => !input.lineId || l.id === input.lineId)
        .reduce(
          (s, l) => s + (l.voidedAt ? 0 : l.lineTotalMinor - (promotions.byLine.get(l.id) ?? 0)),
          0,
        )
      // Rounded like a percentage discount is, so exactly the limit is allowed.
      if (taken > divRoundHalfUp(safeMul(base, limitBps), 10_000)) {
        throw approvalRequired(
          `Over ${limitBps / 100}% needs a manager's approval: ask a manager to enter their PIN`,
          { limitBps },
        )
      }
    }

    await tx.orderDiscount.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        orderId,
        lineId: input.lineId ?? null,
        source: 'MANUAL',
        label: input.reason,
        kind: input.kind,
        value: input.value,
        amountMinor,
        appliedBy: ctx.actor,
        approvedBy: approver ? `staff:${approver.id}` : null,
      },
    })
    await reprice(tx, locked)
    const result = await loadOrder(ctx, tx, orderId)
    if ((await committedMinor(tx, orderId)) > result.totalMinor) {
      throw new HttpError(
        409,
        'invalid_state',
        'This discount would leave the order overpaid; refund a payment first',
      )
    }
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'discount.added',
      subjectType: 'order',
      subjectId: orderId,
      details: {
        discountId: id,
        lineId: input.lineId ?? null,
        kind: input.kind,
        value: input.value,
        amountMinor,
        reason: input.reason,
        approvedBy: approver ? `staff:${approver.id}` : null,
      },
    })
    return result
  })
  return { order, created: true }
}

/** Take a manual discount off an open order. Promotions come off with their payment instead. */
export async function removeDiscount(
  ctx: TenantContext,
  orderId: string,
  discountId: string,
  input: RemoveDiscount,
) {
  return ctx.db.$transaction(async (tx) => {
    const locked = await lockOrder(ctx, tx, orderId, input.expectedVersion)
    const discount = await tx.orderDiscount.findUnique({
      where: { id: discountId },
      select: {
        orderId: true,
        source: true,
        removedAt: true,
        label: true,
        code: true,
        promotionId: true,
        paymentId: true,
      },
    })
    if (!discount || discount.orderId !== orderId) throw notFound('Discount')
    if (discount.removedAt) throw new HttpError(409, 'invalid_state', 'The discount was removed')
    if (discount.code && discount.promotionId && !discount.paymentId) {
      // A code comes off as a whole, with any free item it added.
      await removePromotionDiscounts(
        ctx,
        tx,
        locked,
        { promotionId: discount.promotionId },
        'Code removed',
      )
      await audit(tx, ctx.tenantId, {
        actor: ctx.actor,
        action: 'discount.removed',
        subjectType: 'order',
        subjectId: orderId,
        details: { discountId, code: discount.code, reason: discount.label },
      })
      return loadOrder(ctx, tx, orderId)
    }
    if (discount.source === 'LOYALTY') {
      await removeRedemption(ctx, tx, discountId)
      await reprice(tx, locked)
      await audit(tx, ctx.tenantId, {
        actor: ctx.actor,
        action: 'discount.removed',
        subjectType: 'order',
        subjectId: orderId,
        details: { discountId, reason: 'Points' },
      })
      return loadOrder(ctx, tx, orderId)
    }
    if (discount.source !== 'MANUAL') {
      throw new HttpError(
        409,
        'invalid_state',
        'A promotion comes off with its payment: cancel the payment instead',
      )
    }
    await tx.orderDiscount.update({
      where: { id: discountId },
      data: { removedAt: new Date(), removedBy: ctx.actor, removedReason: 'Removed' },
    })
    await reprice(tx, locked)
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'discount.removed',
      subjectType: 'order',
      subjectId: orderId,
      details: { discountId, reason: discount.label },
    })
    return loadOrder(ctx, tx, orderId)
  })
}
