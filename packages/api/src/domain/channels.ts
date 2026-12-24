import {
  ChannelTheme,
  type CreateChannel,
  type ListQuery,
  type UpdateChannel,
  uuidv7,
} from '@talajs/contracts'
import type { Prisma, TalaDb } from '@talajs/db'
import { HttpError, notFound } from '../errors.js'
import { toPage, withCursor } from '../lib/pagination.js'
import type { TenantContext, TenantTx } from '../types.js'
import { archivedFilter } from './archive.js'
import { audit } from './audit.js'

/**
 * Channels (docs/design/online-ordering.md §2): where items are sold besides the register. Each
 * has a publishable key for the shop API and sells either every item or an allow list.
 */

const channelSelect = {
  id: true,
  name: true,
  publishableKey: true,
  allItems: true,
  displayName: true,
  theme: true,
  logoUrl: true,
  siteUrl: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
  items: { select: { itemId: true }, orderBy: { itemId: 'asc' } },
} satisfies Prisma.ChannelSelect
type ChannelRow = Prisma.ChannelGetPayload<{ select: typeof channelSelect }>

/** A stored theme, read leniently: anything that doesn't fit is dropped. */
export const themeOf = (value: unknown): ChannelTheme => {
  const parsed = ChannelTheme.safeParse(value)
  return parsed.success ? parsed.data : {}
}

const toChannel = ({ items, theme, ...row }: ChannelRow) => ({
  ...row,
  theme: themeOf(theme),
  itemIds: items.map((i) => i.itemId),
})

/** `pk_` and 32 random base64url characters. */
export function newPublishableKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  const b64 = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  return `pk_${b64}`
}

async function setItems(ctx: TenantContext, tx: TenantTx, channelId: string, itemIds: string[]) {
  const ids = [...new Set(itemIds)]
  if (ids.length > 0) {
    const found = await tx.item.count({ where: { id: { in: ids } } })
    if (found !== ids.length) {
      throw new HttpError(422, 'validation_error', 'Some of those items no longer exist', {
        path: ['itemIds'],
      })
    }
  }
  await tx.channelItem.deleteMany({ where: { channelId } })
  if (ids.length > 0) {
    await tx.channelItem.createMany({
      data: ids.map((itemId) => ({ tenantId: ctx.tenantId, channelId, itemId })),
    })
  }
}

export async function listChannels(ctx: TenantContext, query: ListQuery) {
  const rows = await ctx.db.channel.findMany({
    where: withCursor(archivedFilter(query), query),
    orderBy: { id: 'asc' },
    take: query.limit + 1,
    select: channelSelect,
  })
  return toPage(rows.map(toChannel), query.limit)
}

export async function getChannel(ctx: TenantContext, id: string) {
  const row = await ctx.db.channel.findUnique({ where: { id }, select: channelSelect })
  if (!row) throw notFound('Channel')
  return toChannel(row)
}

export async function createChannel(ctx: TenantContext, input: CreateChannel) {
  const id = input.id ?? uuidv7()
  return ctx.db.$transaction(async (tx) => {
    await tx.channel.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        name: input.name,
        allItems: input.allItems,
        displayName: input.displayName,
        theme: input.theme,
        logoUrl: input.logoUrl,
        siteUrl: input.siteUrl,
        publishableKey: newPublishableKey(),
      },
    })
    await setItems(ctx, tx, id, input.itemIds)
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'channel.created',
      subjectType: 'channel',
      subjectId: id,
      details: { name: input.name },
    })
    return toChannel(await tx.channel.findUniqueOrThrow({ where: { id }, select: channelSelect }))
  })
}

export async function updateChannel(ctx: TenantContext, id: string, input: UpdateChannel) {
  return ctx.db.$transaction(async (tx) => {
    const { itemIds, ...fields } = input
    const { count } = await tx.channel.updateMany({ where: { id }, data: fields })
    if (count === 0) throw notFound('Channel')
    if (itemIds) await setItems(ctx, tx, id, itemIds)
    return toChannel(await tx.channel.findUniqueOrThrow({ where: { id }, select: channelSelect }))
  })
}

export async function setChannelArchived(ctx: TenantContext, id: string, archived: boolean) {
  const { count } = await ctx.db.channel.updateMany({
    where: { id },
    data: { archivedAt: archived ? new Date() : null },
  })
  if (count === 0) throw notFound('Channel')
  return getChannel(ctx, id)
}

/** A new key; the old one stops working at once (embedded shops must be updated). */
export async function rotateChannelKey(ctx: TenantContext, id: string) {
  return ctx.db.$transaction(async (tx) => {
    const { count } = await tx.channel.updateMany({
      where: { id },
      data: { publishableKey: newPublishableKey() },
    })
    if (count === 0) throw notFound('Channel')
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'channel.key_rotated',
      subjectType: 'channel',
      subjectId: id,
      details: {},
    })
    return toChannel(await tx.channel.findUniqueOrThrow({ where: { id }, select: channelSelect }))
  })
}

/** The channel a publishable key belongs to, across tenants. Archived channels don't answer. */
export async function channelByKey(db: TalaDb, key: string) {
  const channel = await db.client.channel.findUnique({
    where: { publishableKey: key },
    select: { id: true, tenantId: true, allItems: true, archivedAt: true, siteUrl: true },
  })
  if (!channel || channel.archivedAt) throw invalidShopKey()
  return channel
}

export function invalidShopKey() {
  return new HttpError(
    401,
    'unauthenticated',
    'This shop key is not valid. Ask the business for a new one.',
  )
}
