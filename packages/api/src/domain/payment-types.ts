import {
  type CreatePaymentType,
  type ListQuery,
  type UpdatePaymentType,
  uuidv7,
} from '@talajs/contracts'
import type { Prisma } from '@talajs/db'
import { HttpError, notFound } from '../errors.js'
import { toPage, withCursor } from '../lib/pagination.js'
import type { TenantContext, TenantTx } from '../types.js'
import { archivedFilter } from './archive.js'
import { fiscalSettings } from './fiscal.js'

const select = {
  id: true,
  name: true,
  method: true,
  requireReference: true,
  position: true,
  fiscal: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} as const

type Row = { method: string }
/** Payment types never take cash: that's built in. */
const typed = <T extends Row>(row: T) => row as T & { method: 'CARD' | 'CRYPTO' | 'OTHER' }

/** The default every business starts with: its own card terminal. */
export async function createDefaultPaymentTypes(
  tx: Pick<TenantTx, 'paymentType'>,
  tenantId: string,
) {
  await tx.paymentType.create({
    data: { id: uuidv7(), tenantId, name: 'Card', method: 'CARD', position: 0 },
  })
}

export async function listPaymentTypes(ctx: TenantContext, query: ListQuery) {
  const rows = await ctx.db.paymentType.findMany({
    where: withCursor(archivedFilter(query), query),
    orderBy: { id: 'asc' },
    take: query.limit + 1,
    select,
  })
  return toPage(rows.map(typed), query.limit)
}

export async function getPaymentType(ctx: TenantContext, id: string) {
  const row = await ctx.db.paymentType.findUnique({ where: { id }, select })
  if (!row) throw notFound('Payment type')
  return typed(row)
}

export async function createPaymentType(ctx: TenantContext, input: CreatePaymentType) {
  const position = input.position ?? (await ctx.db.paymentType.count())
  const row = await ctx.db.paymentType.create({
    data: {
      ...input,
      fiscal: fiscalSettings(ctx, 'paymentType', input.fiscal ?? {}) as Prisma.InputJsonValue,
      id: input.id ?? uuidv7(),
      tenantId: ctx.tenantId,
      position,
    },
    select,
  })
  return typed(row)
}

export async function updatePaymentType(ctx: TenantContext, id: string, input: UpdatePaymentType) {
  const data = {
    ...{ ...input, fiscal: undefined },
    ...(input.fiscal
      ? { fiscal: fiscalSettings(ctx, 'paymentType', input.fiscal) as Prisma.InputJsonValue }
      : {}),
  }
  return typed(await ctx.db.paymentType.update({ where: { id }, data, select }))
}

export async function setPaymentTypeArchived(ctx: TenantContext, id: string, archived: boolean) {
  return typed(
    await ctx.db.paymentType.update({
      where: { id },
      data: { archivedAt: archived ? new Date() : null },
      select,
    }),
  )
}

/** The type a payment is taken as, checked: it exists, isn't archived, and has its reference. */
export async function paymentTypeFor(
  ctx: TenantContext,
  id: string,
  reference: string | undefined,
) {
  const type = await ctx.db.paymentType.findUnique({ where: { id }, select })
  if (!type) throw notFound('Payment type')
  if (type.archivedAt) {
    throw new HttpError(409, 'invalid_state', `"${type.name}" is no longer offered`)
  }
  if (type.requireReference && !reference) {
    throw new HttpError(422, 'validation_error', `Enter the reference for "${type.name}"`)
  }
  return typed(type)
}
