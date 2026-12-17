import {
  type CreateStore,
  type ListQuery,
  type PutStoreItem,
  type UpdateStore,
  uuidv7,
} from '@talajs/contracts'
import type { Prisma } from '@talajs/db'
import { notFound } from '../errors.js'
import { recordChange } from '../lib/change-log.js'
import { toPage, withCursor } from '../lib/pagination.js'
import type { TenantContext } from '../types.js'
import { assertStoreAccess, storeFilter } from './access.js'
import { archivedFilter } from './archive.js'
import { audit } from './audit.js'
import { fiscalSettings } from './fiscal.js'

const storeSelect = {
  id: true,
  name: true,
  slug: true,
  currency: true,
  timezone: true,
  pricesIncludeTax: true,
  fiscal: true,
  dayCutoffMinutes: true,
  kitchenSince: true,
  onlineOrders: true,
  onlineHours: true,
  onlinePrepMinutes: true,
  onlineSlotMinutes: true,
  onlineDaysAhead: true,
  onlineTipPercents: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} as const

export async function listStores(ctx: TenantContext, query: ListQuery) {
  const rows = await ctx.db.store.findMany({
    where: withCursor({ ...archivedFilter(query), ...storeFilter(ctx, 'id') }, query),
    orderBy: { id: 'asc' },
    take: query.limit + 1,
    select: storeSelect,
  })
  return toPage(rows, query.limit)
}

export async function getStore(ctx: TenantContext, id: string) {
  assertStoreAccess(ctx, id)
  const store = await ctx.db.store.findUnique({ where: { id }, select: storeSelect })
  if (!store) throw notFound('Store')
  return store
}

export async function createStore(ctx: TenantContext, input: CreateStore) {
  const id = input.id ?? uuidv7()
  return ctx.db.$transaction(async (tx) => {
    const { kitchenScreen, ...fields } = input
    const store = await tx.store.create({
      data: {
        ...fields,
        kitchenSince: kitchenScreen ? new Date() : null,
        fiscal: fiscalSettings(ctx, 'store', input.fiscal ?? {}) as Prisma.InputJsonValue,
        id,
        tenantId: ctx.tenantId,
      },
      select: storeSelect,
    })
    await recordChange(tx, ctx.tenantId, 'store', id, 'upsert', id)
    return store
  })
}

export async function updateStore(ctx: TenantContext, id: string, input: UpdateStore) {
  assertStoreAccess(ctx, id)
  return ctx.db.$transaction(async (tx) => {
    const { kitchenScreen, ...fields } = input
    let kitchen: { kitchenSince?: Date | null } = {}
    if (kitchenScreen === false) kitchen = { kitchenSince: null }
    if (kitchenScreen === true) {
      // Turning it on while it's on keeps the time it was first turned on.
      const current = await tx.store.findUnique({ where: { id }, select: { kitchenSince: true } })
      if (!current?.kitchenSince) kitchen = { kitchenSince: new Date() }
    }
    const data = {
      ...{ ...fields, fiscal: undefined },
      ...kitchen,
      ...(input.fiscal
        ? { fiscal: fiscalSettings(ctx, 'store', input.fiscal) as Prisma.InputJsonValue }
        : {}),
    }
    const store = await tx.store.update({ where: { id }, data, select: storeSelect })
    await recordChange(tx, ctx.tenantId, 'store', id, 'upsert', id)
    return store
  })
}

export async function setStoreArchived(ctx: TenantContext, id: string, archived: boolean) {
  assertStoreAccess(ctx, id)
  return ctx.db.$transaction(async (tx) => {
    const store = await tx.store.update({
      where: { id },
      data: { archivedAt: archived ? new Date() : null },
      select: storeSelect,
    })
    await recordChange(tx, ctx.tenantId, 'store', id, archived ? 'archive' : 'restore', id)
    return store
  })
}

export async function listStoreItems(ctx: TenantContext, storeId: string) {
  assertStoreAccess(ctx, storeId)
  return ctx.db.storeItem.findMany({
    where: { storeId },
    orderBy: { itemId: 'asc' },
    select: {
      storeId: true,
      itemId: true,
      available: true,
      priceOverrideMinor: true,
      pinned: true,
    },
  })
}

/**
 * Mark an item sold out, or back on sale, at a store. Any staff member can: it's what happens
 * when the oat milk runs out. Its price override stays. Audit-logged.
 */
export async function setStoreItemAvailability(
  ctx: TenantContext,
  storeId: string,
  itemId: string,
  available: boolean,
) {
  assertStoreAccess(ctx, storeId)
  return ctx.db.$transaction(async (tx) => {
    const item = await tx.item.findUnique({ where: { id: itemId }, select: { name: true } })
    if (!item) throw notFound('Item')
    const row = await tx.storeItem.upsert({
      where: { tenantId_storeId_itemId: { tenantId: ctx.tenantId, storeId, itemId } },
      create: { tenantId: ctx.tenantId, storeId, itemId, available },
      update: { available },
      select: {
        storeId: true,
        itemId: true,
        available: true,
        priceOverrideMinor: true,
        pinned: true,
      },
    })
    await recordChange(tx, ctx.tenantId, 'store_item', itemId, 'upsert', storeId)
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'item.availability',
      subjectType: 'item',
      subjectId: itemId,
      details: {
        storeId,
        available,
        summary: `${item.name}: ${available ? 'back on sale' : 'sold out'}`,
      },
    })
    return row
  })
}

export async function putStoreItem(
  ctx: TenantContext,
  storeId: string,
  itemId: string,
  input: PutStoreItem,
) {
  assertStoreAccess(ctx, storeId)
  return ctx.db.$transaction(async (tx) => {
    const row = await tx.storeItem.upsert({
      where: { tenantId_storeId_itemId: { tenantId: ctx.tenantId, storeId, itemId } },
      create: { tenantId: ctx.tenantId, storeId, itemId, ...input },
      update: input,
      select: {
        storeId: true,
        itemId: true,
        available: true,
        priceOverrideMinor: true,
        pinned: true,
      },
    })
    await recordChange(tx, ctx.tenantId, 'store_item', itemId, 'upsert', storeId)
    return row
  })
}
