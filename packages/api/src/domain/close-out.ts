import {
  type CloseDay,
  type CloseOut,
  type CloseOutQuery,
  EXTERNAL_PROVIDER,
} from '@talajs/contracts'
import { notFound } from '../errors.js'
import { businessDayEnd, zonedTime } from '../lib/business-day.js'
import type { TenantContext } from '../types.js'
import { assertStoreAccess } from './access.js'
import { audit } from './audit.js'
import { paymentLabel } from './orders.js'

/**
 * Closing a business day at a store: the day's sales, payments, the cash the drawer should hold,
 * discounts and voids by person, and tabs still open. Orders count on the day they were completed
 * (voids on the day they were voided), between the store's day cut-offs.
 */

function tally<K>(rows: Iterable<{ key: K; amountMinor: number }>) {
  const out = new Map<K, { count: number; amountMinor: number }>()
  for (const r of rows) {
    const t = out.get(r.key) ?? { count: 0, amountMinor: 0 }
    t.count += 1
    t.amountMinor += r.amountMinor
    out.set(r.key, t)
  }
  return out
}

const byActor = (m: Map<string, { count: number; amountMinor: number }>) =>
  [...m]
    .map(([actor, t]) => ({ actor, ...t }))
    .sort((a, b) => b.amountMinor - a.amountMinor || a.actor.localeCompare(b.actor))

async function dayOf(ctx: TenantContext, storeId: string, date: string) {
  assertStoreAccess(ctx, storeId)
  const store = await ctx.db.store.findUnique({
    where: { id: storeId },
    select: { id: true, currency: true, timezone: true, dayCutoffMinutes: true },
  })
  if (!store) throw notFound('Store')
  return {
    store,
    lo: zonedTime(date, store.dayCutoffMinutes, store.timezone),
    hi: businessDayEnd(date, store.timezone, store.dayCutoffMinutes),
  }
}

export async function closeOut(ctx: TenantContext, q: CloseOutQuery): Promise<CloseOut> {
  const { store, lo, hi } = await dayOf(ctx, q.storeId, q.date)
  const db = ctx.db
  const during = { gte: lo, lt: hi }

  const [orders, payments, refunds, discounts, voidedOrders, voidedLines, open, closing] =
    await Promise.all([
      db.order.findMany({
        where: { storeId: store.id, status: 'COMPLETED', completedAt: during },
        select: {
          subtotalMinor: true,
          discountMinor: true,
          taxMinor: true,
          totalMinor: true,
          tipMinor: true,
        },
      }),
      db.payment.findMany({
        where: {
          status: 'SUCCESS',
          order: { storeId: store.id, status: 'COMPLETED', completedAt: during },
        },
        select: {
          method: true,
          provider: true,
          amountMinor: true,
          tipMinor: true,
          paymentType: { select: { id: true, name: true } },
        },
      }),
      db.refund.findMany({
        where: { status: 'SUCCESS', createdAt: during, payment: { order: { storeId: store.id } } },
        select: { amountMinor: true, payment: { select: { method: true } } },
      }),
      db.orderDiscount.findMany({
        where: {
          removedAt: null,
          order: { storeId: store.id, status: 'COMPLETED', completedAt: during },
        },
        select: { source: true, label: true, amountMinor: true, appliedBy: true },
      }),
      db.order.findMany({
        where: { storeId: store.id, status: 'VOIDED', voidedAt: during, mergedIntoId: null },
        select: { totalMinor: true, voidedBy: true },
      }),
      // Lines voided on orders that went on to be completed (lines on voided orders count with
      // the order).
      db.orderLine.findMany({
        where: {
          voidedAt: during,
          order: { storeId: store.id, status: { not: 'VOIDED' } },
        },
        select: { lineTotalMinor: true, voidedBy: true },
      }),
      db.order.findMany({
        where: { storeId: store.id, status: 'OPEN', totalMinor: { gt: 0 } },
        select: { totalMinor: true },
      }),
      db.auditLog.findFirst({
        where: {
          action: 'day.closed',
          subjectId: store.id,
          details: { path: ['date'], equals: q.date },
        },
        orderBy: { id: 'desc' },
        select: { actor: true, createdAt: true, details: true },
      }),
    ])

  const sum = (rows: { [k: string]: unknown }[], k: string) =>
    rows.reduce((s, r) => s + (r[k] as number), 0)

  const byPayment = new Map<string, CloseOut['payments'][number]>()
  for (const p of payments) {
    const key =
      p.method === 'CASH'
        ? 'CASH'
        : p.paymentType
          ? `type:${p.paymentType.id}`
          : p.provider && p.provider !== EXTERNAL_PROVIDER
            ? `provider:${p.provider}`
            : `${p.method}:external`
    const row = byPayment.get(key) ?? {
      key,
      label: paymentLabel(ctx, p),
      count: 0,
      amountMinor: 0,
      tipMinor: 0,
    }
    row.count += 1
    row.amountMinor += p.amountMinor
    row.tipMinor += p.tipMinor
    byPayment.set(key, row)
  }
  const cashRow = byPayment.get('CASH')
  const cashTaken = cashRow ? cashRow.amountMinor + cashRow.tipMinor : 0
  const cashRefunded = refunds
    .filter((r) => r.payment.method === 'CASH')
    .reduce((s, r) => s + r.amountMinor, 0)
  const expected = cashTaken - cashRefunded

  const discountRows = tally(
    discounts.map((d) => ({ key: `${d.source}\u0000${d.label}`, amountMinor: d.amountMinor })),
  )
  const voidActors = tally([
    ...voidedOrders.map((o) => ({ key: o.voidedBy ?? 'unknown', amountMinor: o.totalMinor })),
    ...voidedLines.map((l) => ({ key: l.voidedBy ?? 'unknown', amountMinor: l.lineTotalMinor })),
  ])

  let closed: CloseOut['closed'] = null
  if (closing) {
    const d = closing.details as {
      countedCashMinor?: number
      expectedMinor?: number
      note?: string
    }
    const counted = d.countedCashMinor ?? 0
    closed = {
      at: closing.createdAt.toISOString(),
      by: closing.actor,
      countedCashMinor: counted,
      // Against what is expected now (a late refund changes it), not what it was at closing.
      differenceMinor: counted - expected,
      note: d.note ?? null,
    }
  }

  return {
    storeId: store.id,
    date: q.date,
    currency: store.currency,
    startsAt: lo.toISOString(),
    endsAt: hi.toISOString(),
    over: hi.getTime() <= Date.now(),
    sales: {
      orders: orders.length,
      grossMinor: sum(orders, 'subtotalMinor'),
      discountMinor: sum(orders, 'discountMinor'),
      taxMinor: sum(orders, 'taxMinor'),
      totalMinor: sum(orders, 'totalMinor'),
      tipMinor: sum(orders, 'tipMinor'),
      refundedMinor: refunds.reduce((s, r) => s + r.amountMinor, 0),
    },
    payments: [...byPayment.values()].sort(
      (a, b) => b.amountMinor - a.amountMinor || a.label.localeCompare(b.label),
    ),
    cash: { takenMinor: cashTaken, refundedMinor: cashRefunded, expectedMinor: expected },
    discounts: [...discountRows]
      .map(([key, t]) => {
        const [source, label] = key.split('\u0000') as ['PROMOTION' | 'MANUAL' | 'LOYALTY', string]
        return { label, source, ...t }
      })
      .sort((a, b) => b.amountMinor - a.amountMinor || a.label.localeCompare(b.label)),
    discountsByStaff: byActor(
      tally(
        discounts
          .filter((d) => d.source === 'MANUAL')
          .map((d) => ({ key: d.appliedBy, amountMinor: d.amountMinor })),
      ),
    ),
    voids: {
      orders: voidedOrders.length,
      ordersMinor: sum(voidedOrders, 'totalMinor'),
      lines: voidedLines.length,
      linesMinor: sum(voidedLines, 'lineTotalMinor'),
      byStaff: byActor(voidActors),
    },
    openTabs: { count: open.length, balanceMinor: sum(open, 'totalMinor') },
    closed,
  }
}

/** Record the cash counted for a day. Closing again replaces the count (the latest one shows). */
export async function closeDay(ctx: TenantContext, input: CloseDay): Promise<CloseOut> {
  const report = await closeOut(ctx, input)
  await ctx.db.$transaction((tx) =>
    audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'day.closed',
      subjectType: 'store',
      subjectId: input.storeId,
      details: {
        date: input.date,
        countedCashMinor: input.countedCashMinor,
        expectedMinor: report.cash.expectedMinor,
        differenceMinor: input.countedCashMinor - report.cash.expectedMinor,
        summary: `${input.date}: cash counted`,
        ...(input.note ? { note: input.note } : {}),
      },
    }),
  )
  return closeOut(ctx, input)
}
