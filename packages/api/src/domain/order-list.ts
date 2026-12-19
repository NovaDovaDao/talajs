import type { OrderFilter, OrderListItem, OrderListQuery, OrderSort } from '@talajs/contracts'
import type { Prisma } from '@talajs/db'
import { HttpError } from '../errors.js'
import { businessDayEnd, zonedTime } from '../lib/business-day.js'
import { decodeCursor, encodeCursor } from '../lib/keyset.js'
import type { TenantContext } from '../types.js'
import { assertStoreAccess } from './access.js'
import { kindLabel } from './fiscal.js'
import { onlineFields, onlineSelect } from './online-fields.js'
import { paymentLabel } from './orders.js'

/**
 * The orders list: filters shared by the list, its totals and its CSV export, keyset paging over
 * any sort, and what each row shows (who sold it, how it was paid, its tax document).
 */

const itemSelect = {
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
  refundedMinor: true,
  version: true,
  openedAt: true,
  openedBy: true,
  completedAt: true,
  completedBy: true,
  voidedAt: true,
  voidedBy: true,
  voidReason: true,
  receiptSentAt: true,
  createdAt: true,
  updatedAt: true,
  ...onlineSelect,
  staffProfile: { select: { displayName: true } },
  customer: { select: { name: true, email: true } },
  channel: { select: { name: true } },
  payments: {
    where: { status: { in: ['SUCCESS', 'PENDING'] } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      status: true,
      method: true,
      provider: true,
      amountMinor: true,
      paymentType: { select: { name: true } },
    },
  },
  fiscalDocuments: {
    where: { status: { not: 'VOIDED' } },
    orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
    take: 10,
    select: { kind: true, number: true, status: true },
  },
} satisfies Prisma.OrderSelect

type Row = Prisma.OrderGetPayload<{ select: typeof itemSelect }>

function item(ctx: TenantContext, row: Row): OrderListItem {
  const { staffProfile, customer, channel, table, payments, fiscalDocuments, ...order } = row
  const paid = payments.filter((p) => p.status === 'SUCCESS').reduce((s, p) => s + p.amountMinor, 0)
  // The current invoice (notes adjusting it don't stand for the order).
  const doc = fiscalDocuments.find((d) => !ctx.fiscal || d.kind in ctx.fiscal.kinds)
  return {
    ...order,
    openedAt: order.openedAt.toISOString(),
    completedAt: order.completedAt?.toISOString() ?? null,
    voidedAt: order.voidedAt?.toISOString() ?? null,
    receiptSentAt: order.receiptSentAt?.toISOString() ?? null,
    ...onlineFields(order),
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    paidMinor: paid - order.refundedMinor,
    balanceDueMinor:
      order.status === 'OPEN' ? Math.max(order.totalMinor - (paid - order.refundedMinor), 0) : 0,
    tableName: table?.name ?? null,
    staffName: staffProfile?.displayName ?? null,
    customerName: customer?.name ?? null,
    customerEmail: customer?.email ?? null,
    channelName: channel?.name ?? null,
    paymentLabels: [
      ...new Set(payments.filter((p) => p.status === 'SUCCESS').map((p) => paymentLabel(ctx, p))),
    ],
    fiscal: doc
      ? {
          label: kindLabel(ctx.fiscal, doc.kind),
          number: doc.number,
          status: doc.status,
        }
      : null,
  }
}

/** The business-day window of each store the filter covers. */
async function dayWindows(ctx: TenantContext, filter: OrderFilter) {
  if (!filter.from && !filter.to) return null
  const stores = await ctx.db.store.findMany({
    where: {
      ...(filter.storeId ? { id: filter.storeId } : {}),
      ...(ctx.storeIds.length ? { id: { in: ctx.storeIds } } : {}),
    },
    select: { id: true, timezone: true, dayCutoffMinutes: true },
  })
  return stores.map((s) => ({
    storeId: s.id,
    start: filter.from ? zonedTime(filter.from, s.dayCutoffMinutes, s.timezone) : undefined,
    end: filter.to ? businessDayEnd(filter.to, s.timezone, s.dayCutoffMinutes) : undefined,
  }))
}

/** The Prisma filter for an order filter, limited to the caller's stores. */
export async function orderWhere(
  ctx: TenantContext,
  filter: OrderFilter,
): Promise<Prisma.OrderWhereInput> {
  if (filter.storeId) assertStoreAccess(ctx, filter.storeId)
  if (filter.from && filter.to && filter.from > filter.to) {
    throw new HttpError(400, 'validation_error', '`from` is after `to`')
  }
  const and: Prisma.OrderWhereInput[] = []
  if (ctx.storeIds.length) and.push({ storeId: { in: ctx.storeIds } })
  if (filter.storeId) and.push({ storeId: filter.storeId })
  if (filter.status) and.push({ status: filter.status })
  if (filter.isTab !== undefined) and.push({ isTab: filter.isTab })
  if (filter.fulfillment) and.push({ fulfillment: { in: filter.fulfillment } })
  if (filter.channelId) {
    and.push({ channelId: filter.channelId === 'none' ? null : filter.channelId })
  }
  if (filter.customerId) and.push({ customerId: filter.customerId })
  if (filter.staffProfileId) and.push({ staffProfileId: filter.staffProfileId })
  if (filter.minTotal !== undefined) and.push({ totalMinor: { gte: filter.minTotal } })
  if (filter.maxTotal !== undefined) and.push({ totalMinor: { lte: filter.maxTotal } })

  const fields = ctx.db.order.fields
  if (filter.refund === 'any') and.push({ refundedMinor: { gt: 0 } })
  if (filter.refund === 'none') and.push({ refundedMinor: 0 })
  if (filter.refund === 'full') {
    and.push({ refundedMinor: { gt: 0 } }, { refundedMinor: { gte: fields.totalMinor } })
  }
  if (filter.refund === 'partial') {
    and.push({ refundedMinor: { gt: 0 } }, { refundedMinor: { lt: fields.totalMinor } })
  }

  if (filter.method || filter.paymentTypeId || filter.provider) {
    and.push({
      payments: {
        some: {
          status: 'SUCCESS',
          ...(filter.method ? { method: filter.method } : {}),
          ...(filter.paymentTypeId ? { paymentTypeId: filter.paymentTypeId } : {}),
          ...(filter.provider ? { provider: filter.provider } : {}),
        },
      },
    })
  }
  if (filter.fiscalStatus || filter.fiscalKind) {
    and.push({
      fiscalDocuments: {
        some: {
          ...(filter.fiscalStatus ? { status: filter.fiscalStatus } : {}),
          ...(filter.fiscalKind ? { kind: filter.fiscalKind } : {}),
        },
      },
    })
  }
  if (filter.q) {
    const q = filter.q.trim().replace(/^#/, '')
    const contains = { contains: q, mode: 'insensitive' as const }
    and.push({
      OR: [
        { number: { equals: q } },
        { number: contains },
        { tabName: contains },
        { customer: { OR: [{ name: contains }, { email: contains }] } },
        { fiscalDocuments: { some: { number: contains } } },
      ],
    })
  }

  const windows = await dayWindows(ctx, filter)
  if (windows) {
    const range = (w: (typeof windows)[number]) => ({
      ...(w.start ? { gte: w.start } : {}),
      ...(w.end ? { lt: w.end } : {}),
    })
    and.push({
      OR: windows.flatMap((w) => [
        // A sale counts on the day it was completed; anything else on the day it was opened.
        { storeId: w.storeId, completedAt: range(w) },
        { storeId: w.storeId, completedAt: null, openedAt: range(w) },
      ]),
    })
  }
  return and.length ? { AND: and } : {}
}

const SORT_FIELD: Record<OrderSort, 'openedAt' | 'completedAt' | 'totalMinor'> = {
  opened: 'openedAt',
  number: 'openedAt',
  closed: 'completedAt',
  total: 'totalMinor',
}

/**
 * Rows after the cursor for `[field dir (nulls last), id dir]`. A null sort value (an order that
 * isn't closed) sits after every non-null one, whichever the direction.
 */
function afterCursor(
  field: 'openedAt' | 'completedAt' | 'totalMinor',
  dir: 'asc' | 'desc',
  cursor: string | undefined,
): Prisma.OrderWhereInput {
  if (!cursor) return {}
  const [raw, id] = decodeCursor(cursor)
  const op = dir === 'desc' ? 'lt' : 'gt'
  if (raw === '') return { [field]: null, id: { [op]: id } }
  const value = field === 'totalMinor' ? Number(raw) : new Date(raw)
  if (field !== 'totalMinor' && Number.isNaN((value as Date).getTime())) {
    throw new HttpError(400, 'validation_error', 'Invalid cursor')
  }
  return {
    OR: [
      { [field]: { [op]: value } },
      { [field]: value, id: { [op]: id } },
      ...(field === 'completedAt' ? [{ completedAt: null }] : []),
    ],
  }
}

/** A page of orders, filtered and sorted. Never by id: register ids may not be time-ordered. */
export async function listOrders(ctx: TenantContext, query: OrderListQuery & { limit: number }) {
  const field = SORT_FIELD[query.sort]
  const rows = await ctx.db.order.findMany({
    where: { AND: [await orderWhere(ctx, query), afterCursor(field, query.dir, query.cursor)] },
    orderBy: [
      field === 'completedAt'
        ? { completedAt: { sort: query.dir, nulls: 'last' } }
        : { [field]: query.dir },
      { id: query.dir },
    ],
    take: query.limit + 1,
    select: itemSelect,
  })
  const data = rows.slice(0, query.limit)
  const last = data.at(-1)
  const value = (r: Row) => {
    const v = r[field]
    return v instanceof Date ? v.toISOString() : v === null ? '' : v
  }
  return {
    data: data.map((r) => item(ctx, r)),
    nextCursor: rows.length > query.limit && last ? encodeCursor(value(last), last.id) : null,
  }
}

/** Totals for everything the filter matches, per currency (from the database, not a page). */
export async function orderTotals(ctx: TenantContext, filter: OrderFilter) {
  const groups = await ctx.db.order.groupBy({
    by: ['currency'],
    where: await orderWhere(ctx, filter),
    _count: { _all: true },
    _sum: {
      subtotalMinor: true,
      taxMinor: true,
      totalMinor: true,
      tipMinor: true,
      refundedMinor: true,
    },
    orderBy: { currency: 'asc' },
  })
  return {
    data: groups.map((g) => {
      const total = g._sum.totalMinor ?? 0
      const refunded = g._sum.refundedMinor ?? 0
      return {
        currency: g.currency,
        count: g._count._all,
        subtotalMinor: g._sum.subtotalMinor ?? 0,
        taxMinor: g._sum.taxMinor ?? 0,
        totalMinor: total,
        tipMinor: g._sum.tipMinor ?? 0,
        refundedMinor: refunded,
        netMinor: total - refunded,
      }
    }),
  }
}

/** At most this many rows in one export. */
export const EXPORT_LIMIT = 20_000

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v)
  // Quote everything that needs it; keep spreadsheets from treating text as formulas.
  const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** The filtered list as CSV, one row per order, in the stores' local time. */
export async function exportOrders(ctx: TenantContext, query: OrderListQuery) {
  const stores = new Map(
    (await ctx.db.store.findMany({ select: { id: true, name: true, timezone: true } })).map((s) => [
      s.id,
      s,
    ]),
  )
  const local = (at: string | null, storeId: string) => {
    if (!at) return ''
    const tz = stores.get(storeId)?.timezone ?? 'UTC'
    return new Intl.DateTimeFormat('sv-SE', {
      timeZone: tz,
      dateStyle: 'short',
      timeStyle: 'medium',
    }).format(new Date(at))
  }
  const money = (minor: number) => (minor / 100).toFixed(2)
  const header = [
    'number',
    'store',
    'opened',
    'closed',
    'status',
    'tab',
    'staff',
    'customer',
    'customer_email',
    'channel',
    'payments',
    'tax_document',
    'tax_document_status',
    'currency',
    'subtotal',
    'tax',
    'total',
    'tips',
    'refunded',
    'due',
  ]
  const lines = [header.join(',')]
  let cursor: string | undefined
  let count = 0
  do {
    const page = await listOrders(ctx, { ...query, cursor, limit: 200 })
    for (const o of page.data) {
      lines.push(
        [
          o.number,
          stores.get(o.storeId)?.name ?? '',
          local(o.openedAt, o.storeId),
          local(o.completedAt, o.storeId),
          o.status,
          o.isTab ? (o.tabName ?? 'yes') : '',
          o.staffName,
          o.customerName,
          o.customerEmail,
          o.channelName,
          o.paymentLabels.join(' + '),
          o.fiscal?.number ?? '',
          o.fiscal?.status ?? '',
          o.currency,
          money(o.subtotalMinor),
          money(o.taxMinor),
          money(o.totalMinor),
          money(o.tipMinor),
          money(o.refundedMinor),
          money(o.balanceDueMinor),
        ]
          .map(csvCell)
          .join(','),
      )
    }
    count += page.data.length
    cursor = page.nextCursor ?? undefined
  } while (cursor && count < EXPORT_LIMIT)
  return `${lines.join('\r\n')}\r\n`
}
