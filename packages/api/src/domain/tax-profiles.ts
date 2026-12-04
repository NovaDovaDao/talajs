import type { CreateTaxProfile, ListQuery, UpdateTaxProfile } from '@talajs/contracts'
import { uuidv7 } from '@talajs/contracts'
import type { Prisma } from '@talajs/db'
import { notFound } from '../errors.js'
import { toPage, withCursor } from '../lib/pagination.js'
import type { TenantContext } from '../types.js'
import { archivedFilter } from './archive.js'
import { validateTaxProfile } from './fiscal.js'

const select = {
  id: true,
  customerId: true,
  taxId: true,
  registration: true,
  legalName: true,
  tradeName: true,
  activityCode: true,
  activity: true,
  address: true,
  email: true,
  phone: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} as const

type Row = Prisma.CustomerTaxProfileGetPayload<{ select: typeof select }>
const out = (row: Row) => ({ ...row, address: (row.address ?? {}) as Record<string, unknown> })

/** Tax ids are compared without spaces or dashes ("0614-280390-112-1" = "06142803901121"). */
export const normalizeTaxId = (s: string) => s.replace(/[\s-]/g, '').toUpperCase()

export async function listTaxProfiles(
  ctx: TenantContext,
  query: ListQuery & { q?: string; customerId?: string },
) {
  const q = query.q?.trim()
  const rows = await ctx.db.customerTaxProfile.findMany({
    where: withCursor(
      {
        ...archivedFilter(query),
        ...(query.customerId ? { customerId: query.customerId } : {}),
        ...(q
          ? {
              OR: [
                { taxId: { startsWith: normalizeTaxId(q) } },
                { registration: { startsWith: normalizeTaxId(q) } },
                { legalName: { contains: q, mode: 'insensitive' as const } },
                { tradeName: { contains: q, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      query,
    ),
    orderBy: { id: 'asc' },
    take: query.limit + 1,
    select,
  })
  return toPage(rows.map(out), query.limit)
}

export async function getTaxProfile(ctx: TenantContext, id: string) {
  const row = await ctx.db.customerTaxProfile.findUnique({ where: { id }, select })
  if (!row) throw notFound('Tax details')
  return out(row)
}

const profileOf = (p: {
  taxId: string
  registration?: string | null | undefined
  legalName: string
  tradeName?: string | null | undefined
  activityCode?: string | null | undefined
  activity?: string | null | undefined
  address?: Record<string, unknown> | undefined
  email?: string | null | undefined
  phone?: string | null | undefined
}) => ({
  taxId: p.taxId,
  registration: p.registration ?? null,
  legalName: p.legalName,
  tradeName: p.tradeName ?? null,
  activityCode: p.activityCode ?? null,
  activity: p.activity ?? null,
  address: p.address ?? {},
  email: p.email ?? null,
  phone: p.phone ?? null,
})

export async function createTaxProfile(ctx: TenantContext, input: CreateTaxProfile) {
  const data = {
    ...input,
    taxId: normalizeTaxId(input.taxId),
    registration: input.registration ? normalizeTaxId(input.registration) : null,
  }
  validateTaxProfile(ctx, profileOf(data))
  if (data.customerId) {
    const customer = await ctx.db.customer.findUnique({
      where: { id: data.customerId },
      select: { id: true },
    })
    if (!customer) throw notFound('Customer')
  }
  const row = await ctx.db.customerTaxProfile.create({
    data: {
      ...data,
      address: data.address as Prisma.InputJsonValue,
      id: uuidv7(),
      tenantId: ctx.tenantId,
    },
    select,
  })
  return out(row)
}

export async function updateTaxProfile(ctx: TenantContext, id: string, input: UpdateTaxProfile) {
  const current = await getTaxProfile(ctx, id)
  const merged = {
    ...current,
    ...input,
    ...(input.taxId ? { taxId: normalizeTaxId(input.taxId) } : {}),
    ...(input.registration ? { registration: normalizeTaxId(input.registration) } : {}),
  }
  validateTaxProfile(ctx, profileOf(merged))
  const row = await ctx.db.customerTaxProfile.update({
    where: { id },
    data: {
      ...{ ...input, address: undefined },
      ...(input.taxId ? { taxId: merged.taxId } : {}),
      ...(input.registration ? { registration: merged.registration } : {}),
      ...(input.address ? { address: input.address as Prisma.InputJsonValue } : {}),
    },
    select,
  })
  return out(row)
}

export async function setTaxProfileArchived(ctx: TenantContext, id: string, archived: boolean) {
  const row = await ctx.db.customerTaxProfile.update({
    where: { id },
    data: { archivedAt: archived ? new Date() : null },
    select,
  })
  return out(row)
}
