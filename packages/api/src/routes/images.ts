import { createRoute } from '@hono/zod-openapi'
import {
  IMAGE_TYPES,
  ItemImage,
  ItemImageUploadQuery,
  imageWidth,
  MAX_IMAGE_BYTES,
  TenantResourceParams,
  UpdateItemImage,
} from '@talajs/contracts'
import { z } from 'zod'
import {
  addItemImage,
  deleteItemImage,
  pickFormat,
  servePicture,
  tooLarge,
  updateItemImage,
} from '../domain/item-images.js'
import { notFound } from '../errors.js'
import type { ImageOptions } from '../images.js'
import {
  errorResponses,
  json,
  jsonBody,
  NestedParams,
  send,
  type TalaApp,
  tenantOf,
  tenantPath,
  valid,
} from '../lib/openapi.js'
import { imageServices, requireRole } from '../middleware/index.js'

const ImageParams = NestedParams('imageId')
const picture = { schema: z.string().meta({ format: 'binary' }) }

export function registerItemImageRoutes<E>(app: TalaApp<E>) {
  const collection = tenantPath('/items/{id}/images')
  const member = `${collection}/{imageId}`

  app.openapi(
    createRoute({
      method: 'post',
      path: collection,
      tags: ['Items'],
      summary: 'Add a picture',
      description: `Send the picture itself as the body (${IMAGE_TYPES.join(', ')}; up to ${MAX_IMAGE_BYTES / 1024 / 1024} MB). The type is read from the file, not the header. Shrink large photos first: 2048px on the longest side is plenty.`,
      request: {
        params: TenantResourceParams,
        query: ItemImageUploadQuery,
        body: {
          required: true,
          content: Object.fromEntries(IMAGE_TYPES.map((t) => [t, picture])),
        },
      },
      responses: {
        201: json(ItemImage, 'The picture'),
        ...errorResponses,
        413: json(z.object({}), 'Too large'),
        415: json(z.object({}), 'Not a supported picture'),
        501: json(z.object({}), 'Pictures are not set up on this server'),
      },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      const length = Number(c.req.header('content-length') ?? 0)
      if (length > MAX_IMAGE_BYTES) throw tooLarge(length)
      const bytes = new Uint8Array(await c.req.arrayBuffer())
      const { id } = valid<{ id: string }>(c, 'param')
      const { alt } = valid<{ alt?: string }>(c, 'query')
      return send(c, ItemImage, await addItemImage(tenantOf(c), id, { bytes, alt }), 201)
    },
  )

  app.openapi(
    createRoute({
      method: 'patch',
      path: member,
      tags: ['Items'],
      summary: 'Change a picture’s description or order',
      request: { params: ImageParams, ...jsonBody(UpdateItemImage) },
      responses: { 200: json(ItemImage, 'The picture'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      const p = valid<{ id: string; imageId: string }>(c, 'param')
      const input = valid<UpdateItemImage>(c, 'json')
      return send(c, ItemImage, await updateItemImage(tenantOf(c), p.id, p.imageId, input))
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: member,
      tags: ['Items'],
      summary: 'Remove a picture',
      request: { params: ImageParams },
      responses: { 204: { description: 'Removed' }, ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      const p = valid<{ id: string; imageId: string }>(c, 'param')
      await deleteItemImage(tenantOf(c), p.id, p.imageId)
      return c.body(null, 204)
    },
  )
}

/** The edge cache, where the runtime has one (Workers). */
function edgeCache(): Cache | null {
  const store = (globalThis as { caches?: { default?: Cache } }).caches
  return store?.default ?? null
}

/**
 * `GET /v1/public/images/{tenantId}/{imageId}?w=`: a picture at a size, in the best format the
 * browser takes. No sign-in. Responses are immutable (a replaced picture has a new id) and kept in
 * the edge cache, so each size is made about once.
 */
export function registerPublicImageRoute<E>(app: TalaApp<E>, images: ImageOptions<E> | undefined) {
  app.openapi(
    createRoute({
      method: 'get',
      path: '/v1/public/images/{tenantId}/{imageId}',
      tags: ['Items'],
      summary: 'A picture (public)',
      security: [],
      request: {
        params: z.object({ tenantId: z.uuid(), imageId: z.uuid() }),
        query: z.object({ w: z.coerce.number().int().min(1).max(10_000).optional() }),
      },
      responses: {
        200: {
          description: 'The picture',
          content: Object.fromEntries(IMAGE_TYPES.map((t) => [t, picture])),
        },
        404: errorResponses[404],
      },
    }),
    async (c) => {
      const { tenantId, imageId } = valid<{ tenantId: string; imageId: string }>(c, 'param')
      const { w } = valid<{ w?: number }>(c, 'query')
      const services = imageServices(images, c.env, c.req.url)
      if (!services.imageStorage) throw notFound('Picture')

      // One cache entry per size and format; the request's other query parameters don't count.
      const accept = c.req.header('accept')
      const url = new URL(c.req.url)
      const cacheKey = new Request(
        `${url.origin}${url.pathname}?w=${imageWidth(w)}&f=${pickFormat(accept, '').slice(6)}`,
      )
      const cache = edgeCache()
      const hit = await cache?.match(cacheKey)
      if (hit) return hit

      const db = c.get('db').forTenant(tenantId)
      const found = await servePicture({ db, imageStorage: services.imageStorage }, imageId, {
        width: w,
        accept,
      })
      if (!found) throw notFound('Picture')
      const response = new Response(found.body, {
        headers: {
          'content-type': found.contentType,
          'cache-control': 'public, max-age=31536000, immutable',
          vary: 'Accept',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'",
        },
      })
      if (!cache) return response
      const [toClient, toCache] = [response, response.clone()]
      const put = cache.put(cacheKey, toCache)
      try {
        c.executionCtx.waitUntil(put)
      } catch {
        await put // no ExecutionContext (e.g. app.request in tests)
      }
      return toClient
    },
  )
}
