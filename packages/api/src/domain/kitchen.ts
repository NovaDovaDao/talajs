import {
  type KitchenQuery,
  type KitchenTicket,
  type KitchenTickets,
  localClock,
  type MarkPrepared,
} from '@talajs/contracts'
import type { Prisma } from '@talajs/db'
import { HttpError, notFound } from '../errors.js'
import type { TenantContext } from '../types.js'
import { assertStoreAccess } from './access.js'

/**
 * The kitchen and bar screen. Lines are made in the order they were added: a tab that orders a
 * second round shows up again with just the new lines to make. Marking lines made doesn't touch
 * the order itself (no new version), so it never conflicts with the register.
 */

const DONE_WINDOW_MS = 30 * 60_000
const DONE_LIMIT = 12

const lineSelect = {
  id: true,
  orderId: true,
  itemName: true,
  variantName: true,
  quantity: true,
  note: true,
  addedAt: true,
  preparedAt: true,
  modifiers: { select: { name: true }, orderBy: { id: 'asc' } },
  variant: { select: { item: { select: { categories: { select: { categoryId: true } } } } } },
} satisfies Prisma.OrderLineSelect
type LineRow = Prisma.OrderLineGetPayload<{ select: typeof lineSelect }>

const orderSelect = {
  id: true,
  number: true,
  source: true,
  tabName: true,
  table: { select: { name: true } },
  status: true,
  openedAt: true,
  fulfillment: true,
  pickupAt: true,
} satisfies Prisma.OrderSelect
type OrderRow = Prisma.OrderGetPayload<{ select: typeof orderSelect }>

const toLine = (l: LineRow) => ({
  id: l.id,
  itemName: l.itemName,
  variantName: l.variantName,
  quantity: l.quantity,
  modifiers: l.modifiers.map((m) => m.name),
  note: l.note,
  categoryIds: l.variant?.item.categories.map((c) => c.categoryId) ?? [],
  addedAt: l.addedAt.toISOString(),
  preparedAt: l.preparedAt?.toISOString() ?? null,
})

function toTicket(order: OrderRow, lines: LineRow[]): KitchenTicket {
  const sorted = [...lines].sort(
    (a, b) =>
      Number(a.preparedAt !== null) - Number(b.preparedAt !== null) ||
      a.addedAt.getTime() - b.addedAt.getTime() ||
      a.id.localeCompare(b.id),
  )
  return {
    orderId: order.id,
    number: order.number,
    source: order.source,
    tabName: order.tabName,
    tableName: order.table?.name ?? null,
    status: order.status as 'OPEN' | 'COMPLETED',
    openedAt: order.openedAt.toISOString(),
    ...(order.fulfillment ? { pickupAt: order.pickupAt?.toISOString() ?? null } : {}),
    lines: sorted.map(toLine),
  }
}

export async function kitchenTickets(ctx: TenantContext, q: KitchenQuery): Promise<KitchenTickets> {
  assertStoreAccess(ctx, q.storeId)
  const store = await ctx.db.store.findUnique({
    where: { id: q.storeId },
    select: { kitchenSince: true, timezone: true },
  })
  if (!store) throw notFound('Store')
  if (!store.kitchenSince) return { enabled: false, tickets: [], done: [] }
  const window = new Date(Date.now() - q.sinceHours * 3_600_000)
  const since = store.kitchenSince > window ? store.kitchenSince : window
  // Online orders for a later day show from the start of that day (docs/design/online-ordering-2.md).
  const { minutes } = localClock(new Date(), store.timezone)
  const dayStart = new Date(Math.floor(Date.now() / 60_000) * 60_000 - minutes * 60_000)
  const dayEnd = new Date(dayStart.getTime() + 24 * 3_600_000)
  const lines = await ctx.db.orderLine.findMany({
    where: {
      voidedAt: null,
      OR: [
        {
          addedAt: { gte: since },
          order: {
            // Online orders go to the kitchen once paid.
            OR: [
              { fulfillment: null },
              {
                fulfillment: { notIn: ['AWAITING_PAYMENT', 'CANCELED'] },
                OR: [{ pickupAt: null }, { pickupAt: { lt: dayEnd } }],
              },
            ],
          },
        },
        // Paid earlier for today: the lines were added before the window.
        {
          addedAt: { gte: store.kitchenSince },
          order: {
            fulfillment: { in: ['PAID', 'READY'] },
            pickupAt: { gte: dayStart, lt: dayEnd },
          },
        },
      ],
      order: { storeId: q.storeId, status: { in: ['OPEN', 'COMPLETED'] } },
    },
    select: { ...lineSelect, order: { select: orderSelect } },
  })
  const byOrder = new Map<string, { order: OrderRow; lines: LineRow[] }>()
  for (const l of lines) {
    const entry = byOrder.get(l.orderId) ?? { order: l.order, lines: [] }
    entry.lines.push(l)
    byOrder.set(l.orderId, entry)
  }

  const waiting: { at: number; ticket: KitchenTicket }[] = []
  const done: { at: number; ticket: KitchenTicket }[] = []
  const now = Date.now()
  for (const { order, lines } of byOrder.values()) {
    const open = lines.filter((l) => !l.preparedAt)
    if (open.length > 0) {
      // An order placed days ahead queues from the start of its day.
      const at = Math.max(Math.min(...open.map((l) => l.addedAt.getTime())), dayStart.getTime())
      // Lines made in an earlier round aren't part of this one.
      const round = lines.filter((l) => !l.preparedAt || l.preparedAt.getTime() >= at)
      waiting.push({ at, ticket: toTicket(order, round) })
      continue
    }
    const at = Math.max(...lines.map((l) => l.preparedAt?.getTime() ?? 0))
    if (now - at <= DONE_WINDOW_MS) done.push({ at, ticket: toTicket(order, lines) })
  }
  waiting.sort((a, b) => a.at - b.at)
  done.sort((a, b) => b.at - a.at)
  return {
    enabled: true,
    tickets: waiting.map((w) => w.ticket),
    done: done.slice(0, DONE_LIMIT).map((d) => d.ticket),
  }
}

/** Mark lines made (or not made). Lines already in that state are left as they are. */
export async function markPrepared(
  ctx: TenantContext,
  input: MarkPrepared,
): Promise<KitchenTicket> {
  const order = await ctx.db.order.findUnique({
    where: { id: input.orderId },
    select: { ...orderSelect, storeId: true },
  })
  if (!order) throw notFound('Order')
  assertStoreAccess(ctx, order.storeId)
  if (order.status === 'VOIDED') {
    throw new HttpError(409, 'conflict', 'This order was voided. There is nothing to make.')
  }
  const where: Prisma.OrderLineWhereInput = { orderId: order.id, voidedAt: null }
  if (input.lineIds) {
    const found = await ctx.db.orderLine.count({ where: { ...where, id: { in: input.lineIds } } })
    if (found !== new Set(input.lineIds).size) {
      throw new HttpError(
        422,
        'validation_error',
        'Some of those lines are not on this order, or were voided. Refresh the screen.',
      )
    }
    where.id = { in: input.lineIds }
  }
  await ctx.db.orderLine.updateMany({
    where: { ...where, preparedAt: input.prepared ? null : { not: null } },
    data: input.prepared
      ? { preparedAt: new Date(), preparedBy: ctx.actor }
      : { preparedAt: null, preparedBy: null },
  })
  const lines = await ctx.db.orderLine.findMany({
    where: { orderId: order.id, voidedAt: null },
    select: lineSelect,
  })
  return toTicket(order, lines)
}
