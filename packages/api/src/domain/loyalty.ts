import {
  DEFAULT_LOYALTY_TIERS,
  type LoyaltyAdjustment,
  LoyaltyTier,
  loyaltyMultiplierBps,
  pointsForSpend,
  pointsToRedeem,
  pointsToTakeBack,
  type RedeemPoints,
  redemptionValueMinor,
  type UpdateLoyaltyProgram,
  uuidv7,
} from '@talajs/contracts'
import { z } from 'zod'
import { HttpError, notFound } from '../errors.js'
import { emit } from '../events/publish.js'
import { afterCursor, toKeysetPage } from '../lib/keyset.js'
import type { TenantContext, TenantTx } from '../types.js'
import { audit } from './audit.js'
import { allocate, storedDiscountSelect } from './discounts.js'
import { committedMinor, loadOrder, lockOrder, reprice } from './orders.js'

/**
 * Loyalty points (docs/design/loyalty.md). A balance is the sum of the customer's ledger entries.
 * The rules follow the Deloco protocol's `LoyaltyFacet`; the math is in @talajs/contracts.
 */

type Kind = 'EARN' | 'WELCOME' | 'REFERRAL' | 'REDEEM' | 'RETURN' | 'CLAWBACK' | 'ADJUST'
type Db = Pick<TenantTx, 'loyaltyEntry'>

const invalid = (message: string, details?: unknown) =>
  new HttpError(422, 'validation_error', message, details)

// ── the program ─────────────────────────────────────────────────────────────

const programSelect = {
  active: true,
  pointsPerUnit: true,
  redemptionRate: true,
  minimumSpendMinor: true,
  maxPointsPerOrder: true,
  referrerBounty: true,
  refereeWelcome: true,
  tiers: true,
  updatedAt: true,
} as const

const DEFAULT_PROGRAM = {
  active: false,
  pointsPerUnit: 10,
  redemptionRate: 200,
  minimumSpendMinor: 0,
  maxPointsPerOrder: 0,
  referrerBounty: 0,
  refereeWelcome: 0,
  tiers: DEFAULT_LOYALTY_TIERS,
  updatedAt: null,
}

const Tiers = z.array(LoyaltyTier)

/** The business's program; the defaults (off) until an owner saves it. */
export async function loadProgram(tx: Pick<TenantTx, 'loyaltyProgram'>) {
  const row = await tx.loyaltyProgram.findFirst({ select: programSelect })
  if (!row) return { ...DEFAULT_PROGRAM, tiers: [...DEFAULT_PROGRAM.tiers] }
  const tiers = Tiers.safeParse(row.tiers)
  return { ...row, tiers: tiers.success ? tiers.data : [] }
}
export type Program = Awaited<ReturnType<typeof loadProgram>>

export const getProgram = (ctx: TenantContext) => loadProgram(ctx.db)

export async function updateProgram(ctx: TenantContext, input: UpdateLoyaltyProgram) {
  return ctx.db.$transaction(async (tx) => {
    const current = await loadProgram(tx)
    const { updatedAt: _, ...base } = current
    const next = { ...base, ...input }
    next.tiers = [...next.tiers].sort((a, b) => a.minOrders - b.minOrders)
    await tx.loyaltyProgram.upsert({
      where: { tenantId: ctx.tenantId },
      create: { ...next, tenantId: ctx.tenantId },
      update: next,
    })
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'loyalty.program_updated',
      subjectType: 'tenant',
      subjectId: ctx.tenantId,
      details: { ...input },
    })
    return loadProgram(tx)
  })
}

// ── balances ────────────────────────────────────────────────────────────────

export async function balanceOf(db: Db, customerId: string) {
  const sum = await db.loyaltyEntry.aggregate({ where: { customerId }, _sum: { points: true } })
  return sum._sum.points ?? 0
}

/** Balances for a page of customers. */
export async function balancesOf(db: Db, customerIds: string[]) {
  if (customerIds.length === 0) return new Map<string, number>()
  const rows = await db.loyaltyEntry.groupBy({
    by: ['customerId'],
    where: { customerId: { in: customerIds } },
    _sum: { points: true },
  })
  return new Map(rows.map((r) => [r.customerId, r._sum.points ?? 0]))
}

/** Serialize changes to one customer's balance (two registers spending the same points). */
async function lockCustomer(ctx: TenantContext, tx: TenantTx, customerId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM tala.customer
    WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${customerId}::uuid FOR UPDATE`
  if (rows.length === 0) throw notFound('Customer')
}

/** Completed orders that count towards tiers: not refunded in full. */
async function completedOrders(tx: Pick<TenantTx, 'order'>, customerId: string, except?: string) {
  const orders = await tx.order.findMany({
    where: { customerId, status: 'COMPLETED', ...(except ? { id: { not: except } } : {}) },
    select: { totalMinor: true, refundedMinor: true },
  })
  return orders.filter((o) => o.totalMinor === 0 || o.refundedMinor < o.totalMinor).length
}

interface NewEntry {
  customerId: string
  kind: Kind
  points: number
  orderId?: string | null
  discountId?: string | null
  spendMinor?: number | null
  note?: string | null
}

/** Write entries and tell listeners (`loyalty.changed`, one event per customer). */
async function record(ctx: TenantContext, tx: TenantTx, entries: NewEntry[], id?: string) {
  const rows = entries
    .filter((e) => e.points !== 0)
    .map((e, i) => ({
      id: i === 0 && id ? id : uuidv7(),
      tenantId: ctx.tenantId,
      customerId: e.customerId,
      kind: e.kind,
      points: e.points,
      orderId: e.orderId ?? null,
      discountId: e.discountId ?? null,
      spendMinor: e.spendMinor ?? null,
      note: e.note ?? null,
      actor: ctx.actor,
    }))
  if (rows.length === 0) return
  await tx.loyaltyEntry.createMany({ data: rows })
  const byCustomer = new Map<string, { orderId: string | null; ids: string[] }>()
  for (const r of rows) {
    const group = byCustomer.get(r.customerId) ?? { orderId: r.orderId, ids: [] }
    group.ids.push(r.id)
    byCustomer.set(r.customerId, group)
  }
  for (const [customerId, group] of byCustomer) {
    await emit(ctx, tx, 'loyalty.changed', group.orderId, {
      customerId,
      entryIds: group.ids.join(','),
    })
  }
}

// ── a customer's points ─────────────────────────────────────────────────────

const entrySelect = {
  id: true,
  customerId: true,
  kind: true,
  points: true,
  orderId: true,
  discountId: true,
  note: true,
  actor: true,
  createdAt: true,
  order: { select: { number: true } },
} as const

export async function customerLoyalty(
  ctx: TenantContext,
  customerId: string,
  query: { limit: number; cursor?: string | undefined },
) {
  const customer = await ctx.db.customer.findUnique({
    where: { id: customerId },
    select: { id: true },
  })
  if (!customer) throw notFound('Customer')
  const [program, balance, lifetime, orders, rows] = await Promise.all([
    loadProgram(ctx.db),
    balanceOf(ctx.db, customerId),
    ctx.db.loyaltyEntry.aggregate({
      where: { customerId, kind: { in: ['EARN', 'WELCOME', 'REFERRAL', 'CLAWBACK'] } },
      _sum: { points: true },
    }),
    completedOrders(ctx.db, customerId),
    ctx.db.loyaltyEntry.findMany({
      where: { AND: [{ customerId }, afterCursor('createdAt', 'desc', query.cursor, true)] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      select: entrySelect,
    }),
  ])
  const page = toKeysetPage(rows, query.limit, (e) => e.createdAt)
  return {
    customerId,
    balance,
    lifetimePoints: lifetime._sum.points ?? 0,
    completedOrders: orders,
    multiplierBps: loyaltyMultiplierBps(program.tiers, orders),
    entries: page.data.map(({ order, ...e }) => ({ ...e, orderNumber: order?.number ?? null })),
    nextCursor: page.nextCursor,
  }
}

/** A manager adds or takes off points by hand, with a note. Idempotent by `id`. */
export async function adjustPoints(
  ctx: TenantContext,
  customerId: string,
  input: LoyaltyAdjustment,
) {
  if (input.id) {
    const existing = await ctx.db.loyaltyEntry.findUnique({
      where: { id: input.id },
      select: { customerId: true },
    })
    if (existing) {
      if (existing.customerId !== customerId) {
        throw new HttpError(409, 'conflict', 'Adjustment id already used')
      }
      return { result: await customerLoyalty(ctx, customerId, { limit: 20 }), created: false }
    }
  }
  await ctx.db.$transaction(async (tx) => {
    await lockCustomer(ctx, tx, customerId)
    const id = input.id ?? uuidv7()
    await record(
      ctx,
      tx,
      [{ customerId, kind: 'ADJUST', points: input.points, note: input.note }],
      id,
    )
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'loyalty.adjusted',
      subjectType: 'customer',
      subjectId: customerId,
      details: { entryId: id, points: input.points, note: input.note },
    })
  })
  return { result: await customerLoyalty(ctx, customerId, { limit: 20 }), created: true }
}

// ── spending points on an order ─────────────────────────────────────────────

/**
 * Take an amount off an open order with the customer's points. The points come off the balance
 * now; they come back if the discount is taken off or the order is voided.
 */
export async function redeemPoints(ctx: TenantContext, orderId: string, input: RedeemPoints) {
  const id = input.id ?? uuidv7()
  if (input.id) {
    const existing = await ctx.db.orderDiscount.findUnique({
      where: { id },
      select: { orderId: true },
    })
    if (existing) {
      if (existing.orderId !== orderId) {
        throw new HttpError(409, 'conflict', 'Discount id already used')
      }
      return { order: await loadOrder(ctx, ctx.db, orderId), created: false }
    }
  }

  const order = await ctx.db.$transaction(async (tx) => {
    const locked = await lockOrder(ctx, tx, orderId, input.expectedVersion)
    const [program, row] = await Promise.all([
      loadProgram(tx),
      tx.order.findUnique({ where: { id: orderId }, select: { customerId: true } }),
    ])
    if (!program.active) {
      throw new HttpError(409, 'invalid_state', 'Loyalty points are turned off for this business')
    }
    const customerId = row?.customerId
    if (!customerId) throw invalid('Add the customer to the order first')
    await lockCustomer(ctx, tx, customerId)

    const [balance, lines, discounts, committed, totals] = await Promise.all([
      balanceOf(tx, customerId),
      tx.orderLine.findMany({
        where: { orderId },
        select: { id: true, lineTotalMinor: true, voidedAt: true },
      }),
      tx.orderDiscount.findMany({
        where: { orderId, removedAt: null },
        select: storedDiscountSelect,
      }),
      committedMinor(tx, orderId),
      tx.order.findUnique({ where: { id: orderId }, select: { totalMinor: true } }),
    ])
    const worth = redemptionValueMinor(program.redemptionRate, balance, locked.currency)
    const due = Math.max(0, (totals?.totalMinor ?? 0) - committed)
    // What's left on the lines after every other discount: points can't take more than that.
    const left = allocate(lines, [
      ...discounts,
      {
        id,
        lineId: null,
        kind: 'AMOUNT',
        value: input.amountMinor,
        source: 'LOYALTY',
        createdAt: new Date(),
      },
    ]).amounts.get(id)
    const amountMinor = Math.min(input.amountMinor, due, left ?? 0)
    if (amountMinor <= 0) {
      throw new HttpError(409, 'invalid_state', 'There is nothing left to pay with points')
    }
    const points = pointsToRedeem(program.redemptionRate, amountMinor, locked.currency)
    if (points > balance) {
      throw invalid(`They have ${Math.max(balance, 0)} points: not enough for that amount`, {
        balance,
        maxMinor: Math.min(worth, due, left ?? 0),
      })
    }

    await tx.orderDiscount.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        orderId,
        lineId: null,
        source: 'LOYALTY',
        label: 'Points',
        kind: 'AMOUNT',
        value: amountMinor,
        amountMinor,
        appliedBy: ctx.actor,
      },
    })
    await record(ctx, tx, [
      { customerId, kind: 'REDEEM', points: -points, orderId, discountId: id },
    ])
    await reprice(tx, locked)
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'loyalty.redeemed',
      subjectType: 'order',
      subjectId: orderId,
      details: { discountId: id, customerId, points, amountMinor },
    })
    return loadOrder(ctx, tx, orderId)
  })
  return { order, created: true }
}

/** Give back the points still held by a redemption (`keep`: the points it ends up using). */
async function giveBack(ctx: TenantContext, tx: TenantTx, discountId: string, keep = 0) {
  const entries = await tx.loyaltyEntry.findMany({
    where: { discountId, kind: { in: ['REDEEM', 'RETURN'] } },
    select: { kind: true, points: true, customerId: true, orderId: true },
  })
  const spent = entries.find((e) => e.kind === 'REDEEM')
  if (!spent) return
  const held = -entries.reduce((s, e) => s + e.points, 0)
  const back = held - keep
  if (back > 0) {
    await record(ctx, tx, [
      {
        customerId: spent.customerId,
        kind: 'RETURN',
        points: back,
        orderId: spent.orderId,
        discountId,
      },
    ])
  }
}

/** Taking a points discount off an open order gives the points back. */
export async function removeRedemption(ctx: TenantContext, tx: TenantTx, discountId: string) {
  await tx.orderDiscount.update({
    where: { id: discountId },
    data: { removedAt: new Date(), removedBy: ctx.actor, removedReason: 'Removed' },
  })
  await giveBack(ctx, tx, discountId)
}

/** Voiding an order gives back every point spent on it. */
export async function returnAllRedemptions(ctx: TenantContext, tx: TenantTx, orderId: string) {
  const discounts = await tx.orderDiscount.findMany({
    where: { orderId, source: 'LOYALTY', removedAt: null },
    select: { id: true },
  })
  for (const d of discounts) await giveBack(ctx, tx, d.id)
}

/** The order's customer can't change while points are spent on it. */
export async function assertNoRedemptions(tx: TenantTx, orderId: string) {
  const count = await tx.orderDiscount.count({
    where: { orderId, source: 'LOYALTY', removedAt: null },
  })
  if (count > 0) {
    throw new HttpError(
      409,
      'invalid_state',
      'Points are spent on this order: take them off before changing the customer',
    )
  }
}

// ── completing and refunding ────────────────────────────────────────────────

/**
 * When an order is completed (online or synced): settle what its points discounts came to, then
 * earn points for what was spent, with the welcome bonus and the referrer's points on a referred
 * customer's first qualifying order. Earning happens once per order (a unique index backs it).
 */
export async function settleOrder(ctx: TenantContext, tx: TenantTx, orderId: string) {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: {
      customerId: true,
      currency: true,
      totalMinor: true,
      refundedMinor: true,
      discounts: {
        where: { source: 'LOYALTY', removedAt: null },
        select: { id: true, value: true, amountMinor: true },
      },
    },
  })
  if (!order) return

  // A points discount that ended up smaller (a line was voided) keeps only the points it used.
  for (const d of order.discounts) {
    if (d.amountMinor >= d.value) continue
    const spent = await tx.loyaltyEntry.findFirst({
      where: { discountId: d.id, kind: 'REDEEM' },
      select: { points: true },
    })
    if (!spent) continue
    const used = d.value > 0 ? Math.ceil((-spent.points * d.amountMinor) / d.value) : 0
    await giveBack(ctx, tx, d.id, used)
  }

  const customerId = order.customerId
  if (!customerId) return
  const program = await loadProgram(tx)
  if (!program.active) return
  const already = await tx.loyaltyEntry.count({ where: { orderId, kind: 'EARN' } })
  if (already > 0) return

  const spendMinor = Math.max(0, order.totalMinor - order.refundedMinor)
  const multiplierBps = loyaltyMultiplierBps(
    program.tiers,
    await completedOrders(tx, customerId, orderId),
  )
  const points = pointsForSpend(program, spendMinor, order.currency, multiplierBps)
  // As in Deloco: an order that earns nothing doesn't count for referrals either.
  if (points <= 0) return

  const entries: NewEntry[] = [{ customerId, kind: 'EARN', points, orderId, spendMinor }]
  const customer = await tx.customer.findUnique({
    where: { id: customerId },
    select: { referredById: true },
  })
  const referrer = customer?.referredById
  if (referrer && (program.refereeWelcome > 0 || program.referrerBounty > 0)) {
    // Once per referred customer, ever (even if that order is later refunded).
    const rewarded = await tx.loyaltyEntry.count({
      where: { kind: { in: ['WELCOME', 'REFERRAL'] }, order: { customerId } },
    })
    if (rewarded === 0) {
      entries.push(
        { customerId, kind: 'WELCOME', points: program.refereeWelcome, orderId },
        { customerId: referrer, kind: 'REFERRAL', points: program.referrerBounty, orderId },
      )
    }
  }
  await record(ctx, tx, entries)
}

/**
 * After a refund: take back the order's points in proportion to the money refunded since they
 * were earned, and on a full refund the welcome bonus and the referrer's points too. A balance can
 * go below zero (Deloco shrinks the refund instead).
 */
export async function takeBackForRefund(ctx: TenantContext, tx: TenantTx, orderId: string) {
  const [order, entries] = await Promise.all([
    tx.order.findUnique({
      where: { id: orderId },
      select: { totalMinor: true, refundedMinor: true },
    }),
    tx.loyaltyEntry.findMany({
      where: { orderId, kind: { in: ['EARN', 'WELCOME', 'REFERRAL', 'CLAWBACK'] } },
      select: { kind: true, points: true, customerId: true, spendMinor: true },
    }),
  ])
  const earn = entries.find((e) => e.kind === 'EARN')
  if (!order || !earn) return
  const spend = earn.spendMinor ?? order.totalMinor
  // Refunds before the points were earned were already left out of the spend.
  const refundedSince = order.refundedMinor - (order.totalMinor - spend)
  const full = refundedSince >= spend

  const target = new Map<string, number>()
  const add = (customerId: string, points: number) =>
    target.set(customerId, (target.get(customerId) ?? 0) + points)
  add(earn.customerId, pointsToTakeBack(earn.points, spend, refundedSince))
  for (const e of entries) {
    if (full && (e.kind === 'WELCOME' || e.kind === 'REFERRAL')) add(e.customerId, e.points)
  }
  const taken = new Map<string, number>()
  for (const e of entries) {
    if (e.kind === 'CLAWBACK') taken.set(e.customerId, (taken.get(e.customerId) ?? 0) - e.points)
  }
  const out: NewEntry[] = []
  for (const [customerId, points] of target) {
    const more = points - (taken.get(customerId) ?? 0)
    if (more > 0) out.push({ customerId, kind: 'CLAWBACK', points: -more, orderId })
  }
  await record(ctx, tx, out)
}

// ── reading, for orders ─────────────────────────────────────────────────────

/** The order's customer with their balance, and the points earned and spent on the order. */
export async function orderLoyalty(
  tx: Pick<TenantTx, 'customer' | 'loyaltyEntry'>,
  orderId: string,
  customerId: string | null,
) {
  const [customer, entries] = await Promise.all([
    customerId
      ? tx.customer.findUnique({
          where: { id: customerId },
          select: { id: true, name: true, email: true, phone: true },
        })
      : null,
    tx.loyaltyEntry.findMany({
      where: { orderId },
      select: { kind: true, points: true, customerId: true },
    }),
  ])
  const balance = customer ? await balanceOf(tx, customer.id) : 0
  const mine = entries.filter((e) => e.customerId === customerId)
  const sum = (kinds: Kind[]) =>
    mine.filter((e) => kinds.includes(e.kind)).reduce((s, e) => s + e.points, 0)
  return {
    customer: customer ? { ...customer, loyaltyPoints: balance } : null,
    loyalty:
      mine.length > 0
        ? { earned: sum(['EARN', 'WELCOME', 'CLAWBACK']), redeemed: -sum(['REDEEM', 'RETURN']) }
        : null,
  }
}
