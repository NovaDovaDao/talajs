import type { Overview, OverviewQuery } from '@talajs/contracts'
import { notFound } from '../errors.js'
import { addDays, today, zonedTime } from '../lib/business-day.js'
import type { TenantContext } from '../types.js'
import { assertStoreAccess } from './access.js'
import { closeOut } from './close-out.js'

/**
 * The managers' overview (see the `Overview` contract). One pass over the last four weeks of
 * completed orders, bucketed by business day and local hour, gives the hourly, daily and busy-hours
 * views; raw SQL binds tenant_id and store_id explicitly (the tenant client doesn't scope it).
 */

const WEEKS = 4

const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay()

export async function overview(ctx: TenantContext, q: OverviewQuery): Promise<Overview> {
  assertStoreAccess(ctx, q.storeId)
  const store = await ctx.db.store.findUnique({
    where: { id: q.storeId },
    select: { id: true, currency: true, timezone: true, dayCutoffMinutes: true },
  })
  if (!store) throw notFound('Store')
  const tz = store.timezone
  const cutoff = store.dayCutoffMinutes
  const day = today(tz, cutoff)
  const start = (d: string) => zonedTime(d, cutoff, tz)
  const now = new Date()

  const [buckets, [lastWeek], topItems, close] = await Promise.all([
    ctx.db.$queryRaw<{ day: string; hour: number; orders: number; sales: number; tips: number }[]>`
      SELECT to_char(((o.completed_at AT TIME ZONE ${tz}) - make_interval(mins => ${cutoff}::int))::date,
                     'YYYY-MM-DD') AS day,
             extract(hour FROM o.completed_at AT TIME ZONE ${tz})::int AS hour,
             count(*)::int AS orders,
             coalesce(sum(o.total_minor), 0)::int AS sales,
             coalesce(sum(o.tip_minor), 0)::int AS tips
      FROM tala."order" o
      WHERE o.tenant_id = ${ctx.tenantId}::uuid AND o.store_id = ${store.id}::uuid
        AND o.status = 'COMPLETED' AND o.completed_at >= ${start(addDays(day, -7 * WEEKS))}
      GROUP BY 1, 2`,
    ctx.db.$queryRaw<{ orders: number; sales: number; tips: number }[]>`
      SELECT count(*)::int AS orders, coalesce(sum(o.total_minor), 0)::int AS sales,
             coalesce(sum(o.tip_minor), 0)::int AS tips
      FROM tala."order" o
      WHERE o.tenant_id = ${ctx.tenantId}::uuid AND o.store_id = ${store.id}::uuid
        AND o.status = 'COMPLETED'
        AND o.completed_at >= ${start(addDays(day, -7))}
        AND o.completed_at < ${new Date(now.getTime() - 7 * 86_400_000)}`,
    ctx.db.$queryRaw<{ name: string; quantity: number; amountMinor: number }[]>`
      SELECT l.item_name AS name, sum(l.quantity)::int AS quantity,
             sum(l.line_total_minor)::int AS "amountMinor"
      FROM tala.order_line l
      JOIN tala."order" o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
      WHERE l.tenant_id = ${ctx.tenantId}::uuid AND o.store_id = ${store.id}::uuid
        AND o.status = 'COMPLETED' AND l.voided_at IS NULL
        AND o.completed_at >= ${start(addDays(day, -6))}
      GROUP BY 1 ORDER BY 3 DESC, 1 LIMIT 8`,
    closeOut(ctx, { storeId: store.id, date: day }),
  ])

  const sum = (rows: typeof buckets, key: 'orders' | 'sales' | 'tips') =>
    rows.reduce((s, r) => s + r[key], 0)
  const onDay = (d: string) => buckets.filter((b) => b.day === d)
  const todays = onDay(day)

  // A typical day: the last four same weekdays that had any sales.
  const pastSameDays = Array.from({ length: WEEKS }, (_, i) => onDay(addDays(day, -7 * (i + 1))))
  const withSales = pastSameDays.filter((rows) => rows.length > 0)
  const firstHour = Math.floor(cutoff / 60)
  const hours = Array.from({ length: 24 }, (_, i) => {
    const hour = (firstHour + i) % 24
    const at = (rows: typeof buckets) => rows.find((r) => r.hour === hour)?.sales ?? 0
    return {
      hour,
      salesMinor: at(todays),
      typicalMinor:
        withSales.length === 0
          ? null
          : Math.round(withSales.reduce((s, rows) => s + at(rows), 0) / withSales.length),
    }
  })

  const days = Array.from({ length: 14 }, (_, i) => {
    const d = addDays(day, i - 13)
    const rows = onDay(d)
    return { date: d, salesMinor: sum(rows, 'sales'), orders: sum(rows, 'orders') }
  })

  // Each weekday occurs exactly WEEKS times in the four weeks before today.
  const busyCells = new Map<string, { weekday: number; hour: number; orders: number }>()
  for (const b of buckets) {
    if (b.day === day) continue
    const key = `${weekday(b.day)}/${b.hour}`
    const cell = busyCells.get(key) ?? { weekday: weekday(b.day), hour: b.hour, orders: 0 }
    cell.orders += b.orders
    busyCells.set(key, cell)
  }
  const busy = [...busyCells.values()].map((c) => ({
    ...c,
    orders: Math.round((c.orders / WEEKS) * 10) / 10,
  }))

  return {
    storeId: store.id,
    currency: store.currency,
    timezone: tz,
    date: day,
    today: {
      salesMinor: sum(todays, 'sales'),
      orders: sum(todays, 'orders'),
      tipMinor: sum(todays, 'tips'),
    },
    lastWeek: {
      salesMinor: lastWeek?.sales ?? 0,
      orders: lastWeek?.orders ?? 0,
      tipMinor: lastWeek?.tips ?? 0,
    },
    hours,
    days,
    busy,
    topItems,
    payments: close.payments.map((p) => ({
      key: p.key,
      label: p.label,
      amountMinor: p.amountMinor + p.tipMinor,
    })),
  }
}
