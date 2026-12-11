import {
  IMAGE_TYPES,
  imageWidth,
  MAX_IMAGE_BYTES,
  MAX_ITEM_IMAGES,
  type UpdateItemImage,
  uuidv7,
} from '@talajs/contracts'
import { HttpError, notFound } from '../errors.js'
import type { ImageBody, ImageStorage } from '../images.js'
import { imageInfo } from '../lib/image-info.js'
import type { TenantContext } from '../types.js'
import { toItemImage, touchItem } from './items.js'

const imageSelect = { id: true, alt: true, width: true, height: true, position: true } as const

function storageOf(ctx: TenantContext): ImageStorage {
  if (!ctx.imageStorage) {
    throw new HttpError(
      501,
      'not_configured',
      "Pictures aren't set up on this server yet. Pass `images` to createTalaApp (see the @talajs/api README).",
    )
  }
  return ctx.imageStorage
}

/** Where an original is kept. The tenant prefix keeps businesses apart in the bucket. */
const keyOf = (tenantId: string, imageId: string) => `t/${tenantId}/i/${imageId}`

export const tooLarge = (bytes: number) =>
  new HttpError(
    413,
    'too_large',
    `That picture is ${(bytes / 1024 / 1024).toFixed(1)} MB. Use one under ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`,
  )

/** Add a picture to an item, after the others. The bytes are checked, not the declared type. */
export async function addItemImage(
  ctx: TenantContext,
  itemId: string,
  input: { bytes: Uint8Array; alt?: string | undefined },
) {
  const storage = storageOf(ctx)
  if (input.bytes.byteLength > MAX_IMAGE_BYTES) throw tooLarge(input.bytes.byteLength)
  const info = imageInfo(input.bytes)
  if (!info) {
    throw new HttpError(
      415,
      'unsupported_image',
      `That file isn't a picture Tala can use. Upload a ${IMAGE_TYPES.map((t) => t.slice(6).toUpperCase()).join(', ')} file.`,
    )
  }
  const item = await ctx.db.item.findUnique({
    where: { id: itemId },
    select: { id: true, _count: { select: { images: true } } },
  })
  if (!item) throw notFound('Item')
  if (item._count.images >= MAX_ITEM_IMAGES) {
    throw new HttpError(
      409,
      'conflict',
      `An item can have up to ${MAX_ITEM_IMAGES} pictures. Remove one first.`,
    )
  }

  const id = uuidv7()
  const key = keyOf(ctx.tenantId, id)
  // Stored first: a row never points at a missing object. If the insert fails, the object is
  // removed again (and an orphan left by a crash costs only storage).
  await storage.put(key, input.bytes, info.contentType)
  try {
    return await ctx.db.$transaction(async (tx) => {
      const last = await tx.itemImage.findFirst({
        where: { itemId },
        orderBy: { position: 'desc' },
        select: { position: true },
      })
      const row = await tx.itemImage.create({
        data: {
          id,
          tenantId: ctx.tenantId,
          itemId,
          position: last ? Math.min(last.position + 1, 1000) : 0,
          key,
          contentType: info.contentType,
          width: info.width,
          height: info.height,
          bytes: input.bytes.byteLength,
          alt: input.alt?.trim() || null,
        },
        select: imageSelect,
      })
      await touchItem(tx, ctx, itemId)
      return toItemImage(ctx, row)
    })
  } catch (error) {
    await storage.delete(key).catch(() => {})
    throw error
  }
}

/**
 * Change a picture's description, or move it: `position` is its place in the item's list (0 is
 * the main picture), and the others close up around it.
 */
export async function updateItemImage(
  ctx: TenantContext,
  itemId: string,
  imageId: string,
  input: UpdateItemImage,
) {
  return ctx.db.$transaction(async (tx) => {
    const all = await tx.itemImage.findMany({
      where: { itemId },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      select: { id: true, position: true },
    })
    if (!all.some((i) => i.id === imageId)) throw notFound('Picture')
    if (input.alt !== undefined) {
      await tx.itemImage.update({ where: { id: imageId }, data: { alt: input.alt || null } })
    }
    if (input.position !== undefined) {
      const order = all.filter((i) => i.id !== imageId)
      order.splice(Math.min(input.position, order.length), 0, { id: imageId, position: 0 })
      for (const [position, image] of order.entries()) {
        const current = all.find((i) => i.id === image.id)?.position
        if (current !== position) {
          await tx.itemImage.update({ where: { id: image.id }, data: { position } })
        }
      }
    }
    await touchItem(tx, ctx, itemId)
    const row = await tx.itemImage.findUniqueOrThrow({
      where: { id: imageId },
      select: imageSelect,
    })
    return toItemImage(ctx, row)
  })
}

/**
 * Remove a picture. The row goes first; the stored original is deleted after commit. That's
 * idempotent, and if it fails the only cost is an unreferenced object, which is never served
 * (only pictures with a row are).
 */
export async function deleteItemImage(ctx: TenantContext, itemId: string, imageId: string) {
  const key = await ctx.db.$transaction(async (tx) => {
    const found = await tx.itemImage.findFirst({
      where: { id: imageId, itemId },
      select: { id: true, key: true },
    })
    if (!found) throw notFound('Picture')
    await tx.itemImage.delete({ where: { id: imageId } })
    await touchItem(tx, ctx, itemId)
    return found.key
  })
  if (ctx.imageStorage) {
    await ctx.imageStorage.delete(key).catch((error: unknown) => {
      console.warn('tala: could not delete a stored picture', key, error)
    })
  }
}

type Format = 'image/avif' | 'image/webp' | 'image/jpeg' | 'image/png'

/**
 * The best format the client accepts: AVIF, then WebP, then JPEG (or PNG for a PNG original, which
 * may be transparent).
 */
export function pickFormat(accept: string | undefined, original: string): Format {
  if (accept?.includes('image/avif')) return 'image/avif'
  if (accept?.includes('image/webp')) return 'image/webp'
  return original === 'image/png' ? 'image/png' : 'image/jpeg'
}

/**
 * A picture at a size, for the public route. Only pictures with a row are served, so ids can't be
 * used to probe the bucket.
 */
export async function servePicture(
  ctx: Pick<TenantContext, 'db' | 'imageStorage'>,
  imageId: string,
  options: { width?: number | undefined; accept?: string | undefined },
): Promise<(ImageBody & { width: number }) | null> {
  const storage = ctx.imageStorage
  if (!storage) return null
  const row = await ctx.db.itemImage.findUnique({
    where: { id: imageId },
    select: { key: true, width: true, contentType: true },
  })
  if (!row) return null
  const original = await storage.get(row.key)
  if (!original) return null
  const width = Math.min(imageWidth(options.width), row.width)
  if (!storage.transform) return { ...original, width }
  const format = pickFormat(options.accept, row.contentType)
  const resized = await storage.transform(original, { width, format })
  if (resized) return { ...resized, width }
  // The transform may have read the original before giving up: fetch it again.
  const again = await storage.get(row.key)
  return again ? { ...again, width: row.width } : null
}
