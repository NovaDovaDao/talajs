import {
  EXTERNAL_PROVIDER,
  type ModifierUsage,
  type ModifierUsageQuery,
  type ReportQuery,
  type SalesReport,
  type SalesReportQuery,
} from '@talajs/contracts'
import { HttpError, notFound } from '../errors.js'
import type { TenantContext } from '../types.js'
import { assertStoreAccess } from './access.js'
import { paymentLabel } from './orders.js'

const MAX_DAYS = 366

/** The store, and the period as [lo, hi) instants for its time zone. */
async function period(ctx: TenantContext, query: ReportQuery) {
  assertStoreAccess(ctx, query.storeId)
  const store = await ctx.db.store.findUnique({
    where: { id: query.storeId },
    select: { id: true, currency: true, timezone: true },
  })
  if (!store) throw notFound('Store')
  const days = (Date.parse(query.to) - Date.parse(query.from)) / 86_400_000
  if (days < 0 || days > MAX_DAYS) {
    throw new HttpError(400, 'validation_error', `The period must be 0 to ${MAX_DAYS} days`)
  }
  return store
}

/**
 * Raw SQL here binds tenant_id and store_id explicitly (the tenant client doesn't scope raw
 * queries). The period is in the store's time zone and matches orders by completion time.
 */
function inPeriod(ctx: TenantContext, storeId: string, tz: string, q: ReportQuery) {
  return {
    tenantId: ctx.tenantId,
    storeId,
    lo: `${q.from} 00:00:00`,
    hi: q.to,
    tz,
  }
}

export async function salesReport(ctx: TenantContext, q: SalesReportQuery): Promise<SalesReport> {
  const store = await period(ctx, q)
  const p = inPeriod(ctx, store.id, store.timezone, q)
  const db = ctx.db

  const [totals] = await db.$queryRaw<SalesReport['totals'][]>`
    SELECT count(*)::int AS "orders",
           coalesce(sum(subtotal_minor), 0)::int AS "subtotalMinor",
           coalesce(sum(discount_minor), 0)::int AS "discountMinor",
           coalesce(sum(tax_minor), 0)::int AS "taxMinor",
           coalesce(sum(total_minor), 0)::int AS "totalMinor",
           coalesce(sum(tip_minor), 0)::int AS "tipMinor",
           0 AS "refundedMinor"
    FROM tala."order"
    WHERE tenant_id = ${p.tenantId}::uuid AND store_id = ${p.storeId}::uuid
      AND status = 'COMPLETED'
      AND completed_at >= (${p.lo}::timestamp AT TIME ZONE ${p.tz})
      AND completed_at < ((${p.hi}::date + 1)::timestamp AT TIME ZONE ${p.tz})`
  const [refunds] = await db.$queryRaw<{ refunded: number }[]>`
    SELECT coalesce(sum(r.amount_minor), 0)::int AS refunded
    FROM tala.refund r
    JOIN tala.payment pay ON pay.tenant_id = r.tenant_id AND pay.id = r.payment_id
    JOIN tala."order" o ON o.tenant_id = pay.tenant_id AND o.id = pay.order_id
    WHERE r.tenant_id = ${p.tenantId}::uuid AND o.store_id = ${p.storeId}::uuid
      AND r.status = 'SUCCESS'
      AND r.created_at >= (${p.lo}::timestamp AT TIME ZONE ${p.tz})
      AND r.created_at < ((${p.hi}::date + 1)::timestamp AT TIME ZONE ${p.tz})`

  let rows: SalesReport['rows']
  if (q.groupBy === 'day') {
    rows = await db.$queryRaw<SalesReport['rows']>`
      SELECT to_char((completed_at AT TIME ZONE ${p.tz})::date, 'YYYY-MM-DD') AS key,
             to_char((completed_at AT TIME ZONE ${p.tz})::date, 'YYYY-MM-DD') AS label,
             count(*)::int AS orders,
             sum(total_minor)::int AS "amountMinor",
             sum(tip_minor)::int AS "tipMinor"
      FROM tala."order"
      WHERE tenant_id = ${p.tenantId}::uuid AND store_id = ${p.storeId}::uuid
        AND status = 'COMPLETED'
        AND completed_at >= (${p.lo}::timestamp AT TIME ZONE ${p.tz})
        AND completed_at < ((${p.hi}::date + 1)::timestamp AT TIME ZONE ${p.tz})
      GROUP BY 1 ORDER BY 1`
  } else if (q.groupBy === 'item') {
    rows = await db.$queryRaw<SalesReport['rows']>`
      SELECT coalesce(l.variant_id::text, l.item_name) AS key,
             l.item_name || coalesce(' (' || l.variant_name || ')', '') AS label,
             sum(l.quantity)::int AS quantity,
             sum(l.line_total_minor)::int AS "amountMinor"
      FROM tala.order_line l
      JOIN tala."order" o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
      WHERE l.tenant_id = ${p.tenantId}::uuid AND o.store_id = ${p.storeId}::uuid
        AND o.status = 'COMPLETED' AND l.voided_at IS NULL
        AND o.completed_at >= (${p.lo}::timestamp AT TIME ZONE ${p.tz})
        AND o.completed_at < ((${p.hi}::date + 1)::timestamp AT TIME ZONE ${p.tz})
      GROUP BY 1, 2 ORDER BY "amountMinor" DESC, label`
  } else if (q.groupBy === 'discount') {
    const raw = await db.$queryRaw<
      { source: string; key: string; label: string; orders: number; amountMinor: number }[]
    >`
      SELECT d.source::text AS source,
             coalesce(d.promotion_id::text, d.label) AS key,
             min(coalesce(p.name, d.label)) AS label,
             count(DISTINCT d.order_id)::int AS orders,
             sum(d.amount_minor)::int AS "amountMinor"
      FROM tala.order_discount d
      JOIN tala."order" o ON o.tenant_id = d.tenant_id AND o.id = d.order_id
      LEFT JOIN tala.promotion p ON p.tenant_id = d.tenant_id AND p.id = d.promotion_id
      WHERE d.tenant_id = ${p.tenantId}::uuid AND o.store_id = ${p.storeId}::uuid
        AND d.removed_at IS NULL AND o.status = 'COMPLETED'
        AND o.completed_at >= (${p.lo}::timestamp AT TIME ZONE ${p.tz})
        AND o.completed_at < ((${p.hi}::date + 1)::timestamp AT TIME ZONE ${p.tz})
      GROUP BY 1, 2`
    rows = raw
      .map((r) => ({
        key:
          r.source === 'PROMOTION'
            ? `promotion:${r.key}`
            : r.source === 'LOYALTY'
              ? 'loyalty'
              : `manual:${r.key}`,
        label: r.source === 'PROMOTION' || r.source === 'LOYALTY' ? r.label : `${r.label} (manual)`,
        orders: r.orders,
        amountMinor: r.amountMinor,
      }))
      .sort((a, b) => b.amountMinor - a.amountMinor || a.label.localeCompare(b.label))
  } else if (q.groupBy === 'channel') {
    const raw = await db.$queryRaw<
      {
        id: string | null
        name: string | null
        orders: number
        amountMinor: number
        tipMinor: number
      }[]
    >`
      SELECT o.channel_id::text AS id, min(c.name) AS name,
             count(*)::int AS orders,
             sum(o.total_minor)::int AS "amountMinor",
             sum(o.tip_minor)::int AS "tipMinor"
      FROM tala."order" o
      LEFT JOIN tala.channel c ON c.tenant_id = o.tenant_id AND c.id = o.channel_id
      WHERE o.tenant_id = ${p.tenantId}::uuid AND o.store_id = ${p.storeId}::uuid
        AND o.status = 'COMPLETED'
        AND o.completed_at >= (${p.lo}::timestamp AT TIME ZONE ${p.tz})
        AND o.completed_at < ((${p.hi}::date + 1)::timestamp AT TIME ZONE ${p.tz})
      GROUP BY 1`
    rows = raw
      .map((r) => ({
        key: r.id ? `channel:${r.id}` : 'store',
        label: r.id ? (r.name ?? 'Online') : 'In store',
        orders: r.orders,
        amountMinor: r.amountMinor,
        tipMinor: r.tipMinor,
      }))
      .sort((a, b) => b.amountMinor - a.amountMinor || a.label.localeCompare(b.label))
  } else {
    // One row per way of paying: cash, each payment type (the card terminal, a transfer), each
    // payment module (Wompi, USDC), and anything else taken outside Tala, by method.
    const raw = await db.$queryRaw<
      {
        method: string
        provider: string | null
        typeId: string | null
        typeName: string | null
        count: number
        amountMinor: number
        tipMinor: number
      }[]
    >`
      SELECT pay.method::text AS method, pay.provider, pay.payment_type_id::text AS "typeId",
             pt.name AS "typeName",
             count(*)::int AS count,
             sum(pay.amount_minor)::int AS "amountMinor",
             sum(pay.tip_minor)::int AS "tipMinor"
      FROM tala.payment pay
      JOIN tala."order" o ON o.tenant_id = pay.tenant_id AND o.id = pay.order_id
      LEFT JOIN tala.payment_type pt ON pt.tenant_id = pay.tenant_id AND pt.id = pay.payment_type_id
      WHERE pay.tenant_id = ${p.tenantId}::uuid AND o.store_id = ${p.storeId}::uuid
        AND pay.status = 'SUCCESS' AND o.status = 'COMPLETED'
        AND o.completed_at >= (${p.lo}::timestamp AT TIME ZONE ${p.tz})
        AND o.completed_at < ((${p.hi}::date + 1)::timestamp AT TIME ZONE ${p.tz})
      GROUP BY 1, 2, 3, 4 ORDER BY "amountMinor" DESC`
    rows = raw.map((r) => ({
      key:
        r.method === 'CASH'
          ? 'CASH'
          : r.typeId
            ? `type:${r.typeId}`
            : r.provider && r.provider !== EXTERNAL_PROVIDER
              ? `provider:${r.provider}`
              : `${r.method}:external`,
      label: paymentLabel(ctx, {
        method: r.method,
        provider: r.provider,
        paymentType: r.typeName ? { name: r.typeName } : null,
      }),
      count: r.count,
      amountMinor: r.amountMinor,
      tipMinor: r.tipMinor,
    }))
    rows.sort((a, b) => b.amountMinor - a.amountMinor || a.label.localeCompare(b.label))
  }

  return {
    storeId: store.id,
    currency: store.currency,
    timezone: store.timezone,
    from: q.from,
    to: q.to,
    groupBy: q.groupBy,
    totals: { ...(totals as SalesReport['totals']), refundedMinor: refunds?.refunded ?? 0 },
    rows,
  }
}

/** How often each modifier option is chosen, per item: the data behind "is this group right?". */
export async function modifierUsage(
  ctx: TenantContext,
  q: ModifierUsageQuery,
): Promise<ModifierUsage> {
  const store = await period(ctx, q)
  const p = inPeriod(ctx, store.id, store.timezone, q)

  let groupItems: string[] | null = null
  let groupOptions: { id: string; name: string }[] = []
  if (q.modifierGroupId) {
    const group = await ctx.db.modifierGroup.findUnique({
      where: { id: q.modifierGroupId },
      select: {
        modifiers: { where: { archivedAt: null }, select: { id: true, name: true } },
        items: { select: { item: { select: { name: true } } } },
      },
    })
    if (!group) throw notFound('Modifier group')
    groupOptions = group.modifiers
    groupItems = group.items.map((i) => i.item.name)
  }
  const optionIds = groupOptions.map((o) => o.id)

  const units = await ctx.db.$queryRaw<{ itemName: string; units: number }[]>`
    SELECT l.item_name AS "itemName", sum(l.quantity)::int AS units
    FROM tala.order_line l
    JOIN tala."order" o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
    WHERE l.tenant_id = ${p.tenantId}::uuid AND o.store_id = ${p.storeId}::uuid
      AND o.status = 'COMPLETED' AND l.voided_at IS NULL
      AND o.completed_at >= (${p.lo}::timestamp AT TIME ZONE ${p.tz})
      AND o.completed_at < ((${p.hi}::date + 1)::timestamp AT TIME ZONE ${p.tz})
    GROUP BY 1`
  const chosen = await ctx.db.$queryRaw<
    {
      itemName: string
      modifierId: string | null
      groupName: string
      name: string
      count: number
    }[]
  >`
    SELECT l.item_name AS "itemName", m.modifier_id::text AS "modifierId",
           m.group_name AS "groupName", m.name, sum(l.quantity)::int AS count
    FROM tala.order_line_modifier m
    JOIN tala.order_line l ON l.tenant_id = m.tenant_id AND l.id = m.order_line_id
    JOIN tala."order" o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
    WHERE m.tenant_id = ${p.tenantId}::uuid AND o.store_id = ${p.storeId}::uuid
      AND o.status = 'COMPLETED' AND l.voided_at IS NULL
      AND o.completed_at >= (${p.lo}::timestamp AT TIME ZONE ${p.tz})
      AND o.completed_at < ((${p.hi}::date + 1)::timestamp AT TIME ZONE ${p.tz})
    GROUP BY 1, 2, 3, 4`

  const relevant = chosen.filter(
    (c) => !q.modifierGroupId || (c.modifierId !== null && optionIds.includes(c.modifierId)),
  )
  const itemNames = new Set(relevant.map((c) => c.itemName))
  for (const name of groupItems ?? []) itemNames.add(name)
  const unitsOf = new Map(units.map((u) => [u.itemName, u.units]))

  const items = [...itemNames]
    .filter((name) => (unitsOf.get(name) ?? 0) > 0)
    .map((itemName) => {
      const unitsSold = unitsOf.get(itemName) ?? 0
      return {
        itemName,
        unitsSold,
        options: relevant
          .filter((c) => c.itemName === itemName)
          .sort((a, b) => b.count - a.count)
          .map((c) => ({
            modifierId: c.modifierId,
            groupName: c.groupName,
            name: c.name,
            count: c.count,
            share: unitsSold ? Math.round((c.count / unitsSold) * 1000) / 1000 : 0,
          })),
      }
    })
    .sort((a, b) => b.unitsSold - a.unitsSold)

  const used = new Set(relevant.map((c) => c.modifierId))
  return {
    storeId: store.id,
    from: q.from,
    to: q.to,
    items,
    unusedOptions: groupOptions
      .filter((o) => !used.has(o.id))
      .map((o) => ({ modifierId: o.id, name: o.name })),
  }
}
