import { createRoute } from '@hono/zod-openapi'
import {
  PayOnlineOrder,
  PlaceOnlineOrder,
  ShopCheckout,
  ShopMenu,
  ShopOrder,
} from '@talajs/contracts'
import type { TalaDb } from '@talajs/db'
import { cors } from 'hono/cors'
import { z } from 'zod'
import { channelByKey } from '../domain/channels.js'
import { checkoutContext } from '../domain/checkout.js'
import {
  orderByToken,
  payOnlineOrder,
  placeOnlineOrder,
  shopMenu,
  viewOnlineOrder,
} from '../domain/online.js'
import { HttpError } from '../errors.js'
import type { EventQueue } from '../events/publish.js'
import { publishEvents } from '../events/publish.js'
import type { ImageOptions } from '../images.js'
import { errorResponses, json, jsonBody, send, type TalaApp } from '../lib/openapi.js'
import { clientIp, consumeRateLimit } from '../lib/rate-limit.js'
import {
  type CheckoutOptions,
  checkoutBase,
  dbMiddleware,
  imageServices,
  type PaymentServices,
  paymentServices,
} from '../middleware/index.js'
import type { Configurable, TalaContext } from '../types.js'

const tags = ['Shop']
const KEY_HEADER = 'x-tala-key'
const TokenParams = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{32}$/) })
const StoreParams = z.object({ store: z.string().min(1).max(100) })
const KeyQuery = z.object({ key: z.string().max(100).optional() })
const security = [{ shopKey: [] }]

export interface ShopRouteOptions<E> {
  db: (env: E) => TalaDb
  queue: Configurable<EventQueue, E> | undefined
  services: PaymentServices<E>
  images: ImageOptions<E> | undefined
  checkout: CheckoutOptions<E> | undefined
}

async function limited<E>(c: TalaContext<E>, bucket: string, max: number) {
  const limit = await consumeRateLimit(c.get('db'), `${bucket}:${clientIp(c.req.raw.headers)}`, {
    window: 60,
    max,
  })
  if (!limit.allowed) {
    c.header('retry-after', String(limit.retryAfter))
    throw new HttpError(429, 'too_many_requests', 'Too many requests. Wait a minute and try again.')
  }
}

/**
 * The public shop API (docs/design/online-ordering.md §3): a channel's menu and its online
 * orders, for a website calling from the browser. Authenticated by the channel's publishable key;
 * registered before the auth middleware.
 */
export function registerShopRoutes<E>(app: TalaApp<E>, options: ShopRouteOptions<E>) {
  app.use(
    '/v1/shop/*',
    cors({
      origin: '*',
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      allowHeaders: ['content-type', KEY_HEADER],
      maxAge: 86400,
    }),
    dbMiddleware(options.db),
    publishEvents(options.queue),
  )

  const context = (c: TalaContext<E>, tenantId: string) => {
    const ctx = {
      ...checkoutContext(c.get('db'), tenantId, paymentServices(options.services, c.env), 'shop'),
      ...imageServices(options.images, c.env, c.req.url),
      checkoutBase: checkoutBase(options.checkout, c.env, c.req.url),
    }
    c.set('tenant', ctx) // so events are queued
    return ctx
  }

  const withKey = async (c: TalaContext<E>) => {
    const key = c.req.header(KEY_HEADER) ?? c.req.query('key')
    if (!key) {
      throw new HttpError(401, 'unauthenticated', `Send the shop key in the ${KEY_HEADER} header.`)
    }
    const channel = await channelByKey(c.get('db'), key)
    return { channel, ctx: context(c, channel.tenantId) }
  }

  const byToken = async (c: TalaContext<E>, token: string) => {
    const order = await orderByToken(c.get('db'), token)
    return { id: order.id, ctx: context(c, order.tenantId) }
  }

  app.openapi(
    createRoute({
      method: 'get',
      path: '/v1/shop/stores/{store}/menu',
      tags,
      summary: "A store's menu on this channel",
      description:
        'The store (by id or slug), whether it takes orders now, the pickup times left today, the ways to pay, and the items this channel sells there.',
      security,
      request: { params: StoreParams, query: KeyQuery },
      responses: { 200: json(ShopMenu, 'The menu'), ...errorResponses },
    }),
    async (c) => {
      await limited(c, 'shop', 120)
      const { channel, ctx } = await withKey(c)
      return send(c, ShopMenu, await shopMenu(ctx, channel, c.req.valid('param').store))
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/shop/orders',
      tags,
      summary: 'Place an online order',
      description:
        'Prices are worked out by Tala. The order awaits payment until `paymentDueAt`, then is canceled. The customer is emailed the status link. Retrying with the same `id` answers the same order.',
      security,
      request: { query: KeyQuery, ...jsonBody(PlaceOnlineOrder) },
      responses: {
        200: json(ShopOrder, 'The order, placed earlier with this id'),
        201: json(ShopOrder, 'The order'),
        ...errorResponses,
      },
    }),
    async (c) => {
      await limited(c, 'shop-order', 20)
      const { channel, ctx } = await withKey(c)
      const { order, created } = await placeOnlineOrder(ctx, channel, c.req.valid('json'))
      return send(c, ShopOrder, order, created ? 201 : 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/v1/shop/orders/{token}',
      tags,
      summary: 'An online order, for its customer',
      description:
        'By the status token from the order and its emails. Needs no key: the status page uses it.',
      security: [],
      request: { params: TokenParams },
      responses: { 200: json(ShopOrder, 'The order'), ...errorResponses },
    }),
    async (c) => {
      await limited(c, 'shop', 120)
      const { id, ctx } = await byToken(c, c.req.valid('param').token)
      return send(c, ShopOrder, await viewOnlineOrder(ctx, id))
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/shop/orders/{token}/pay',
      tags,
      summary: 'Pay for an online order',
      description:
        "Starts a checkout for what's left to pay with the chosen payment module, canceling one under way, and answers where to pay.",
      security: [],
      request: { params: TokenParams, ...jsonBody(PayOnlineOrder) },
      responses: { 200: json(ShopCheckout, 'Where to pay'), ...errorResponses },
    }),
    async (c) => {
      await limited(c, 'shop-order', 20)
      const { id, ctx } = await byToken(c, c.req.valid('param').token)
      return send(c, ShopCheckout, await payOnlineOrder(ctx, id, c.req.valid('json').provider))
    },
  )
}
