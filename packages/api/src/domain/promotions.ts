import {
  type ApplyCode,
  type CreatePromotion,
  type DiscountRule,
  EXTERNAL_PROVIDER,
  type ListQuery,
  type PaymentPreviewRequest,
  type PlannedPromotion,
  type PromotionCondition,
  type PromotionOrder,
  type PromotionReward,
  type PromotionRule,
  type PromotionSkipReason,
  planPromotions,
  triggerError,
  type UpdatePromotion,
  uuidv7,
} from '@talajs/contracts'
import type { Prisma } from '@talajs/db'
import { HttpError, notFound } from '../errors.js'
import { toPage, withCursor } from '../lib/pagination.js'
import type { TenantContext, TenantTx } from '../types.js'
import { archivedFilter } from './archive.js'
import { audit } from './audit.js'
import { allocate, storedDiscountSelect } from './discounts.js'
import {
  committedMinor,
  insertLines,
  type LockedOrder,
  loadOrder,
  lockOrder,
  priceLines,
  reprice,
  restockLines,
} from './orders.js'

/**
 * Promotions (docs/design/promotions.md). Which ones apply is decided by `planPromotions` from
 * @talajs/contracts; this module stores them, records what they do to orders, and undoes it.
 */

const invalid = (message: string, details?: unknown) =>
  new HttpError(422, 'validation_error', message, details)

const select = {
  id: true,
  name: true,
  trigger: true,
  code: true,
  maxRedemptions: true,
  conditions: true,
  reward: true,
  startsAt: true,
  endsAt: true,
  storeIds: true,
  priority: true,
  status: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.PromotionSelect
type Row = Prisma.PromotionGetPayload<{ select: typeof select }>

/** Completed orders each promotion was applied to. */
async function redemptions(tx: Pick<TenantTx, 'orderDiscount'>, ids: string[]) {
  if (ids.length === 0) return new Map<string, number>()
  const rows = await tx.orderDiscount.findMany({
    where: { promotionId: { in: ids }, removedAt: null, order: { status: 'COMPLETED' } },
    distinct: ['promotionId', 'orderId'],
    select: { promotionId: true },
  })
  const counts = new Map<string, number>()
  for (const r of rows) {
    if (r.promotionId) counts.set(r.promotionId, (counts.get(r.promotionId) ?? 0) + 1)
  }
  return counts
}

const toPromotion = (row: Row, counts: Map<string, number>) => ({
  ...row,
  status: row.status as 'ACTIVE' | 'PAUSED',
  trigger: row.trigger as 'AUTOMATIC' | 'CODE',
  conditions: row.conditions as PromotionCondition[],
  reward: row.reward as PromotionReward,
  storeIds: row.storeIds.length > 0 ? row.storeIds : null,
  redemptions: counts.get(row.id) ?? 0,
})

export async function listPromotions(ctx: TenantContext, query: ListQuery) {
  const rows = await ctx.db.promotion.findMany({
    where: withCursor(archivedFilter(query), query),
    orderBy: { id: 'asc' },
    take: query.limit + 1,
    select,
  })
  const counts = await redemptions(
    ctx.db,
    rows.map((r) => r.id),
  )
  return toPage(
    rows.map((r) => toPromotion(r, counts)),
    query.limit,
  )
}

export async function getPromotion(ctx: TenantContext, id: string) {
  const row = await ctx.db.promotion.findUnique({ where: { id }, select })
  if (!row) throw notFound('Promotion')
  return toPromotion(row, await redemptions(ctx.db, [id]))
}

/** Rewards and conditions must point at things that exist and can be sold. */
async function check(
  ctx: TenantContext,
  input: {
    conditions?: PromotionCondition[] | undefined
    reward?: PromotionReward | undefined
    storeIds?: string[] | null | undefined
  },
) {
  for (const c of input.conditions ?? []) {
    if (c.kind !== 'payment') continue
    const adapter = ctx.payments.find((a) => a.id === c.provider)
    if (!adapter?.methods.includes(c.method)) {
      throw invalid(`"${c.provider}" isn't a payment module for ${c.method} payments here`, {
        path: ['conditions'],
      })
    }
  }
  if (input.reward?.kind === 'free_item') {
    const variant = await ctx.db.variant.findUnique({
      where: { id: input.reward.variantId },
      select: {
        archivedAt: true,
        item: {
          select: {
            name: true,
            archivedAt: true,
            modifierGroups: {
              select: { group: { select: { name: true, minSelect: true, archivedAt: true } } },
            },
          },
        },
      },
    })
    if (!variant || variant.archivedAt || variant.item.archivedAt) {
      throw invalid('The free item is not on the menu', { path: ['reward', 'variantId'] })
    }
    const required = variant.item.modifierGroups.find(
      (g) => !g.group.archivedAt && g.group.minSelect > 0,
    )
    if (required) {
      throw invalid(
        `"${variant.item.name}" needs a choice from "${required.group.name}", so it can't be given away as it is`,
        { path: ['reward', 'variantId'] },
      )
    }
  }
  if (input.storeIds) {
    const found = await ctx.db.store.count({ where: { id: { in: input.storeIds } } })
    if (found !== new Set(input.storeIds).size) {
      throw invalid('Unknown store', { path: ['storeIds'] })
    }
  }
}

async function codeFree(tx: Pick<TenantTx, 'promotion'>, code: string, id: string) {
  const taken = await tx.promotion.findFirst({
    where: { code, id: { not: id } },
    select: { name: true },
  })
  if (taken) {
    throw new HttpError(
      409,
      'conflict',
      `The code ${code} is already used by "${taken.name}". Choose another code.`,
      { path: ['code'] },
    )
  }
}

export async function createPromotion(ctx: TenantContext, input: CreatePromotion) {
  await check(ctx, input)
  const id = input.id ?? uuidv7()
  return ctx.db.$transaction(async (tx) => {
    if (input.code) await codeFree(tx, input.code, id)
    const row = await tx.promotion.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        name: input.name,
        trigger: input.trigger,
        code: input.code,
        maxRedemptions: input.maxRedemptions,
        conditions: input.conditions as Prisma.InputJsonValue,
        reward: input.reward as Prisma.InputJsonValue,
        startsAt: input.startsAt ? new Date(input.startsAt) : null,
        endsAt: input.endsAt ? new Date(input.endsAt) : null,
        storeIds: input.storeIds ?? [],
        priority: input.priority,
        status: input.status,
      },
      select,
    })
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'promotion.created',
      subjectType: 'promotion',
      subjectId: row.id,
      details: { name: row.name },
    })
    return toPromotion(row, new Map())
  })
}

export async function updatePromotion(ctx: TenantContext, id: string, input: UpdatePromotion) {
  await check(ctx, input)
  return ctx.db.$transaction(async (tx) => {
    const current = await tx.promotion.findUnique({
      where: { id },
      select: { startsAt: true, endsAt: true, trigger: true, code: true, conditions: true },
    })
    if (!current) throw notFound('Promotion')
    const error = triggerError(
      current.trigger,
      input.conditions ?? (current.conditions as PromotionCondition[]),
      input.code ?? current.code,
    )
    if (error) throw invalid(error.message, { path: error.path })
    if (input.code) await codeFree(tx, input.code, id)
    const startsAt =
      input.startsAt === undefined ? current.startsAt : input.startsAt && new Date(input.startsAt)
    const endsAt =
      input.endsAt === undefined ? current.endsAt : input.endsAt && new Date(input.endsAt)
    if (startsAt && endsAt && endsAt <= startsAt) {
      throw invalid('The end must be after the start', { path: ['endsAt'] })
    }
    const row = await tx.promotion.update({
      where: { id },
      data: {
        name: input.name,
        code: input.code,
        maxRedemptions: input.maxRedemptions,
        conditions: input.conditions as Prisma.InputJsonValue | undefined,
        reward: input.reward as Prisma.InputJsonValue | undefined,
        startsAt,
        endsAt,
        storeIds: input.storeIds === undefined ? undefined : (input.storeIds ?? []),
        priority: input.priority,
        status: input.status,
      },
      select,
    })
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'promotion.updated',
      subjectType: 'promotion',
      subjectId: id,
      details: { changed: Object.keys(input) },
    })
    return toPromotion(row, await redemptions(tx, [id]))
  })
}

export async function setPromotionArchived(ctx: TenantContext, id: string, archived: boolean) {
  return ctx.db.$transaction(async (tx) => {
    const row = await tx.promotion.update({
      where: { id },
      data: { archivedAt: archived ? new Date() : null },
      select,
    })
    if (archived) {
      await audit(tx, ctx.tenantId, {
        actor: ctx.actor,
        action: 'promotion.archived',
        subjectType: 'promotion',
        subjectId: id,
        details: { name: row.name },
      })
    }
    return toPromotion(row, await redemptions(tx, [id]))
  })
}

// ── on orders ───────────────────────────────────────────────────────────────

type Planned = PlannedPromotion & { addPriceMinor: number }

export interface PaymentPlan {
  plans: Planned[]
  /** The order's total once the plan is applied. */
  totalMinor: number
}

/** The unit price of a free item to add, or null if it can't be sold here right now. */
async function sellablePrice(
  tx: TenantTx,
  order: LockedOrder,
  add: NonNullable<PlannedPromotion['add']>,
) {
  const variant = await tx.variant.findUnique({
    where: { id: add.variantId },
    select: {
      priceMinor: true,
      currency: true,
      archivedAt: true,
      stockLevel: { select: { storeId: true, trackStrictly: true, onHand: true } },
      item: {
        select: {
          archivedAt: true,
          storeItems: {
            where: { storeId: order.storeId },
            select: { available: true, priceOverrideMinor: true },
          },
          modifierGroups: {
            select: { group: { select: { minSelect: true, archivedAt: true } } },
          },
        },
      },
    },
  })
  if (!variant || variant.archivedAt || variant.item.archivedAt) return null
  if (variant.currency !== order.currency) return null
  const storeItem = variant.item.storeItems[0]
  if (storeItem && !storeItem.available) return null
  if (variant.item.modifierGroups.some((g) => !g.group.archivedAt && g.group.minSelect > 0)) {
    return null
  }
  const level = variant.stockLevel
  if (level?.storeId === order.storeId && level.trackStrictly && level.onHand < add.quantity) {
    return null
  }
  return storeItem?.priceOverrideMinor ?? variant.priceMinor
}

/** The order as the promotion engine sees it, and the promotions already on it. */
async function promotionOrder(tx: TenantTx, order: LockedOrder): Promise<PromotionOrder> {
  const [lines, discounts] = await Promise.all([
    tx.orderLine.findMany({
      where: { orderId: order.id },
      orderBy: [{ addedAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        variantId: true,
        unitPriceMinor: true,
        modifiersTotalMinor: true,
        quantity: true,
        voidedAt: true,
        variant: {
          select: {
            itemId: true,
            item: { select: { categories: { select: { categoryId: true } } } },
          },
        },
      },
    }),
    tx.orderDiscount.findMany({
      where: { orderId: order.id, removedAt: null },
      select: { ...storedDiscountSelect, promotionId: true },
    }),
  ])
  // Promotions see line discounts only: discounts on the whole order apply after them.
  const byLine = allocate(
    lines.map((l) => ({
      id: l.id,
      voidedAt: l.voidedAt,
      lineTotalMinor: (l.unitPriceMinor + l.modifiersTotalMinor) * l.quantity,
    })),
    discounts.filter((d) => d.lineId !== null),
  ).byLine
  const promoted = new Set(
    discounts.flatMap((d) => (d.source === 'PROMOTION' && d.lineId ? [d.lineId] : [])),
  )
  return {
    storeId: order.storeId,
    lines: lines.map((l) => ({
      id: l.id,
      variantId: l.variantId,
      itemId: l.variant?.itemId ?? null,
      categoryIds: l.variant?.item.categories.map((c) => c.categoryId) ?? [],
      unitPriceMinor: l.unitPriceMinor,
      modifiersTotalMinor: l.modifiersTotalMinor,
      quantity: l.quantity,
      voided: l.voidedAt !== null,
      discountMinor: byLine.get(l.id) ?? 0,
      promoted: promoted.has(l.id),
    })),
    appliedPromotionIds: discounts.flatMap((d) => (d.promotionId ? [d.promotionId] : [])),
  }
}

const toRule = (r: Row): PromotionRule => ({
  ...r,
  conditions: Array.isArray(r.conditions) ? r.conditions : [],
  storeIds: r.storeIds.length > 0 ? r.storeIds : null,
})

/** Free items priced, dropping plans whose free item can't be sold here right now. */
async function priced(tx: TenantTx, order: LockedOrder, planned: PlannedPromotion[]) {
  const plans: Planned[] = []
  for (const plan of planned) {
    const addPriceMinor = plan.add ? await sellablePrice(tx, order, plan.add) : 0
    if (addPriceMinor !== null) plans.push({ ...plan, addPriceMinor })
  }
  return plans
}

/** The plans' discounts as rules, for pricing before they're recorded. */
const planRules = (plans: Planned[]): DiscountRule[] =>
  plans.flatMap((p, i) =>
    p.discounts.map((d, j) => ({
      id: `plan-${i}-${j}`,
      lineId: d.lineId,
      kind: d.kind,
      value: d.value,
    })),
  )

/**
 * What promotions would do if the whole balance were paid this way, without changing anything.
 * Null when none apply.
 */
export async function planForPayment(
  _ctx: TenantContext,
  tx: TenantTx,
  order: LockedOrder,
  payment: { method: string; provider: string | null },
): Promise<PaymentPlan | null> {
  const rules = await tx.promotion.findMany({
    where: { status: 'ACTIVE', archivedAt: null, trigger: 'AUTOMATIC' },
    select,
  })
  if (rules.length === 0) return null
  const planned = planPromotions(rules.map(toRule), await promotionOrder(tx, order), payment)
  // A free item that can't be sold here right now (out of stock, not on this store's menu)
  // means the promotion doesn't apply, rather than the payment failing.
  const plans = await priced(tx, order, planned)
  if (plans.length === 0) return null
  // Added lines come in fully discounted, so only the other discounts move the total.
  const total = await priceLines(tx, order, planRules(plans))
  return { plans, totalMinor: total.totalMinor }
}

/** Record a plan's discounts (and free lines) against the payment they depend on. */
export async function applyPlan(
  ctx: TenantContext,
  tx: TenantTx,
  order: LockedOrder,
  plan: Pick<PaymentPlan, 'plans'>,
  paymentId: string | null,
  code: string | null = null,
) {
  const rows: Prisma.OrderDiscountCreateManyInput[] = []
  for (const p of plan.plans) {
    const base = {
      tenantId: ctx.tenantId,
      orderId: order.id,
      source: 'PROMOTION' as const,
      promotionId: p.promotion.id,
      paymentId,
      code,
      label: p.promotion.name,
      appliedBy: ctx.actor,
    }
    for (const d of p.discounts) {
      rows.push({
        ...base,
        id: uuidv7(),
        lineId: d.lineId,
        kind: d.kind,
        value: d.value,
        amountMinor: d.discountMinor,
      })
    }
    if (p.add) {
      const lineId = uuidv7()
      await insertLines(ctx, tx, order, [
        { id: lineId, variantId: p.add.variantId, quantity: p.add.quantity, modifierIds: [] },
      ])
      const line = await tx.orderLine.findUniqueOrThrow({
        where: { id: lineId },
        select: { lineTotalMinor: true },
      })
      rows.push({
        ...base,
        id: uuidv7(),
        lineId,
        value: line.lineTotalMinor,
        amountMinor: line.lineTotalMinor,
        addedLine: true,
      })
    }
  }
  await tx.orderDiscount.createMany({ data: rows })
  await reprice(tx, order)
}

/** Undo what a payment's promotions did: their discounts come off, their free lines are voided. */
export async function removePaymentDiscounts(
  ctx: TenantContext,
  tx: TenantTx,
  order: LockedOrder,
  paymentId: string,
  reason: string,
) {
  await removePromotionDiscounts(ctx, tx, order, { paymentId }, reason)
}

/** Take a promotion's discounts off an order, voiding the lines it added. */
export async function removePromotionDiscounts(
  ctx: TenantContext,
  tx: TenantTx,
  order: LockedOrder,
  where: { paymentId: string } | { promotionId: string },
  reason: string,
) {
  const discounts = await tx.orderDiscount.findMany({
    where: { ...where, orderId: order.id, removedAt: null },
    select: { id: true, lineId: true, addedLine: true },
  })
  if (discounts.length === 0) return
  const now = new Date()
  await tx.orderDiscount.updateMany({
    where: { id: { in: discounts.map((d) => d.id) } },
    data: { removedAt: now, removedBy: ctx.actor, removedReason: reason },
  })
  const added = discounts.flatMap((d) => (d.addedLine && d.lineId ? [d.lineId] : []))
  if (added.length > 0) {
    await tx.orderLine.updateMany({
      where: { id: { in: added }, voidedAt: null },
      data: { voidedAt: now, voidedBy: ctx.actor, voidReason: reason },
    })
    await restockLines(ctx, tx, added, 'VOID')
  }
  await reprice(tx, order)
}

/** What paying the whole balance a certain way would do, for the register to show first. */
export async function previewPayment(
  ctx: TenantContext,
  orderId: string,
  input: PaymentPreviewRequest,
) {
  const current = await loadOrder(ctx, ctx.db, orderId)
  const unchanged = {
    promotions: [],
    totalMinor: current.totalMinor,
    balanceDueMinor: current.balanceDueMinor,
  }
  if (current.status !== 'OPEN') return unchanged
  const provider =
    input.method === 'CASH'
      ? null
      : (ctx.payments.find(
          (a) => a.methods.includes(input.method) && (!input.provider || a.id === input.provider),
        )?.id ??
        input.provider ??
        EXTERNAL_PROVIDER)
  const order: LockedOrder = {
    id: current.id,
    storeId: current.storeId,
    status: current.status,
    currency: current.currency,
    pricesIncludeTax: current.pricesIncludeTax,
  }
  return ctx.db.$transaction(async (tx) => {
    if ((await committedMinor(tx, orderId)) > 0) return unchanged
    const plan = await planForPayment(ctx, tx, order, { method: input.method, provider })
    if (!plan) return unchanged
    return {
      promotions: plan.plans.map((p) => ({
        id: p.promotion.id,
        name: p.promotion.name,
        discountMinor:
          p.discounts.reduce((s, d) => s + d.discountMinor, 0) +
          (p.add ? p.addPriceMinor * p.add.quantity : 0),
      })),
      totalMinor: plan.totalMinor,
      balanceDueMinor: plan.totalMinor,
    }
  })
}

// ── codes ───────────────────────────────────────────────────────────────────

const codeError = (reason: PromotionSkipReason | 'unavailable') => {
  const messages: Record<PromotionSkipReason | 'unavailable', string> = {
    inactive: 'This code is paused right now.',
    not_entered: "That code doesn't apply to this order.",
    already_applied: 'This code is already on the order.',
    store: "This code isn't valid at this store.",
    not_started: "This code isn't valid yet.",
    ended: 'This code has expired.',
    unknown_kind: 'This code needs a newer version of Tala. Ask the owner to update.',
    payment: "That code doesn't apply to this order.",
    contains: "The order doesn't have what this code needs yet.",
    min_subtotal: "The order doesn't reach this code's minimum spend yet.",
    nothing_to_discount: 'There is nothing in the order this code takes off.',
    unavailable: "This code's free item isn't available here right now.",
  }
  return invalid(messages[reason], { reason })
}

/** Orders, open or completed, a promotion is on (not counting `exceptOrderId`). */
async function inUse(tx: TenantTx, promotionId: string, exceptOrderId: string) {
  const rows = await tx.orderDiscount.findMany({
    where: {
      promotionId,
      removedAt: null,
      orderId: { not: exceptOrderId },
      order: { status: { in: ['OPEN', 'COMPLETED'] } },
    },
    distinct: ['orderId'],
    select: { orderId: true },
  })
  return rows.length
}

/**
 * Apply a promo code to an open order. Entering the same code again changes nothing. Codes are
 * checked online: the redemption limit counts open and completed orders.
 */
export async function applyCode(ctx: TenantContext, orderId: string, input: ApplyCode) {
  const code = input.code.trim().toUpperCase()
  return ctx.db.$transaction(async (tx) => {
    const order = await lockOrder(ctx, tx, orderId, input.expectedVersion)
    const promotion = await tx.promotion.findFirst({
      where: { code, trigger: 'CODE', archivedAt: null },
      select,
    })
    if (!promotion) {
      throw new HttpError(404, 'not_found', `${code} isn't a promo code here. Check the spelling.`)
    }
    // Two registers taking the last redemption at once: one waits for the other.
    await tx.$queryRaw`SELECT id FROM tala.promotion WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${promotion.id}::uuid FOR UPDATE`

    const current = await promotionOrder(tx, order)
    if (current.appliedPromotionIds.includes(promotion.id)) return loadOrder(ctx, tx, orderId)
    if (
      promotion.maxRedemptions !== null &&
      (await inUse(tx, promotion.id, orderId)) >= promotion.maxRedemptions
    ) {
      throw new HttpError(409, 'invalid_state', 'This code has been used up.')
    }

    let skipped: PromotionSkipReason = 'not_entered'
    const planned = planPromotions(
      [toRule(promotion)],
      { ...current, codePromotionIds: [promotion.id] },
      null,
      new Date(),
      (_, reason) => {
        skipped = reason
      },
    )
    if (planned.length === 0) throw codeError(skipped)
    const plans = await priced(tx, order, planned)
    if (plans.length === 0) throw codeError('unavailable')

    await applyPlan(ctx, tx, order, { plans }, null, code)
    const result = await loadOrder(ctx, tx, orderId)
    if ((await committedMinor(tx, orderId)) > result.totalMinor) {
      throw new HttpError(
        409,
        'invalid_state',
        'This code would leave the order overpaid; refund a payment first',
      )
    }
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'discount.added',
      subjectType: 'order',
      subjectId: orderId,
      details: { promotionId: promotion.id, code, reason: promotion.name },
    })
    return result
  })
}
