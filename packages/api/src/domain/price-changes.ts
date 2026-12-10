import {
  type CreatePriceChange,
  type ListQuery,
  type PriceChangeStatus,
  uuidv7,
} from '@talajs/contracts'
import type { Prisma, TalaDb } from '@talajs/db'
import { HttpError, notFound } from '../errors.js'
import { toPage, withCursor } from '../lib/pagination.js'
import type { TenantContext, TenantTx } from '../types.js'
import { audit } from './audit.js'
import { checkoutContext } from './checkout.js'
import { touchItem } from './items.js'

/**
 * Price changes: new prices for many variants at once, now or at a set time. Applying one updates
 * each variant (and logs the change for registers to sync), and records the old prices, so the
 * list shows what changed. Scheduled ones are applied by `sweepPriceChanges` (Cron Trigger).
 */

const select = {
  id: true,
  name: true,
  effectiveAt: true,
  status: true,
  changes: true,
  appliedAt: true,
  createdBy: true,
  createdAt: true,
} satisfies Prisma.PriceChangeSelect
type Row = Prisma.PriceChangeGetPayload<{ select: typeof select }>

interface Line {
  variantId: string
  priceMinor: number
  fromMinor: number | null
}

const toPriceChange = (row: Row) => ({
  ...row,
  status: row.status as PriceChangeStatus,
  changes: row.changes as unknown as Line[],
})

const invalid = (message: string, details?: unknown) =>
  new HttpError(422, 'validation_error', message, details)

/** Apply a scheduled (or new) change, once: a second call for the same one does nothing. */
async function apply(tx: TenantTx, ctx: TenantContext, id: string) {
  const claimed = await tx.priceChange.updateMany({
    where: { id, status: 'SCHEDULED' },
    data: { status: 'APPLIED', appliedAt: new Date() },
  })
  if (claimed.count === 0) return
  const row = await tx.priceChange.findUniqueOrThrow({ where: { id }, select })
  const lines = row.changes as unknown as Line[]
  const variants = await tx.variant.findMany({
    where: { id: { in: lines.map((l) => l.variantId) }, archivedAt: null },
    select: { id: true, itemId: true, priceMinor: true },
  })
  const byId = new Map(variants.map((v) => [v.id, v]))
  const applied: Line[] = []
  const items = new Set<string>()
  for (const line of lines) {
    const variant = byId.get(line.variantId)
    // Gone (archived) since it was scheduled: skipped, shown without an old price.
    if (!variant) {
      applied.push({ ...line, fromMinor: null })
      continue
    }
    applied.push({ ...line, fromMinor: variant.priceMinor })
    if (variant.priceMinor === line.priceMinor) continue
    await tx.variant.update({ where: { id: variant.id }, data: { priceMinor: line.priceMinor } })
    items.add(variant.itemId)
  }
  for (const itemId of items) await touchItem(tx, ctx, itemId)
  await tx.priceChange.update({
    where: { id },
    data: { changes: applied as unknown as Prisma.InputJsonValue },
  })
  await audit(tx, ctx.tenantId, {
    actor: ctx.actor,
    action: 'price_change.applied',
    subjectType: 'price_change',
    subjectId: id,
    details: {
      summary: `${row.name}: ${applied.filter((l) => l.fromMinor !== null && l.fromMinor !== l.priceMinor).length} prices changed`,
    },
  })
}

export async function createPriceChange(ctx: TenantContext, input: CreatePriceChange) {
  const id = input.id ?? uuidv7()
  const now = new Date()
  const effectiveAt = input.effectiveAt ? new Date(input.effectiveAt) : now
  return ctx.db.$transaction(async (tx) => {
    const existing = await tx.priceChange.findUnique({ where: { id }, select })
    if (existing) return { change: toPriceChange(existing), created: false }
    const found = await tx.variant.findMany({
      where: { id: { in: input.changes.map((c) => c.variantId) }, archivedAt: null },
      select: { id: true },
    })
    if (found.length !== input.changes.length) {
      const known = new Set(found.map((v) => v.id))
      throw invalid('Some of these variants are not on the menu any more', {
        variantIds: input.changes.filter((c) => !known.has(c.variantId)).map((c) => c.variantId),
      })
    }
    await tx.priceChange.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        name: input.name,
        effectiveAt,
        status: 'SCHEDULED',
        changes: input.changes.map((c) => ({ ...c, fromMinor: null })),
        createdBy: ctx.actor,
      },
    })
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'price_change.created',
      subjectType: 'price_change',
      subjectId: id,
      details: {
        summary: `${input.name}: ${input.changes.length} prices${effectiveAt > now ? `, from ${effectiveAt.toISOString()}` : ''}`,
      },
    })
    if (effectiveAt <= now) await apply(tx, ctx, id)
    const row = await tx.priceChange.findUniqueOrThrow({ where: { id }, select })
    return { change: toPriceChange(row), created: true }
  })
}

/** Newest first. */
export async function listPriceChanges(
  ctx: TenantContext,
  query: ListQuery & { status?: PriceChangeStatus | undefined },
) {
  const rows = await ctx.db.priceChange.findMany({
    where: withCursor(query.status ? { status: query.status } : {}, query, 'desc'),
    orderBy: { id: 'desc' },
    take: query.limit + 1,
    select,
  })
  return toPage(rows.map(toPriceChange), query.limit)
}

export async function cancelPriceChange(ctx: TenantContext, id: string) {
  return ctx.db.$transaction(async (tx) => {
    const { count } = await tx.priceChange.updateMany({
      where: { id, status: 'SCHEDULED' },
      data: { status: 'CANCELED' },
    })
    const row = await tx.priceChange.findUnique({ where: { id }, select })
    if (!row) throw notFound('Price change')
    if (count === 0) {
      throw new HttpError(
        409,
        'invalid_state',
        row.status === 'APPLIED'
          ? 'It has already been applied. To undo it, make a new price change.'
          : 'It was already canceled',
      )
    }
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'price_change.canceled',
      subjectType: 'price_change',
      subjectId: id,
      details: { summary: row.name },
    })
    return toPriceChange(row)
  })
}

/**
 * Apply scheduled price changes that are due, in every business (for a Cron Trigger). Each is
 * applied once, however often this runs. Returns how many were applied.
 */
export async function sweepPriceChanges(db: TalaDb) {
  const due = await db.client.priceChange.findMany({
    where: { status: 'SCHEDULED', effectiveAt: { lte: new Date() } },
    orderBy: { effectiveAt: 'asc' },
    select: { id: true, tenantId: true },
    take: 100,
  })
  for (const { id, tenantId } of due) {
    const ctx = checkoutContext(
      db,
      tenantId,
      { payments: [], encryptionKey: null, events: [] },
      'schedule',
    )
    await ctx.db.$transaction((tx) => apply(tx, ctx, id))
  }
  return due.length
}
