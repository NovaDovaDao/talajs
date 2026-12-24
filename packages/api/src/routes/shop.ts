import { createRoute } from '@hono/zod-openapi'
import {
  ListQuery,
  PayOnlineOrder,
  PlaceOnlineOrder,
  ShopApplyCode,
  ShopCheckout,
  ShopCustomer,
  type ShopLocalePack,
  ShopMenu,
  ShopOrder,
  ShopPastOrders,
  ShopRedeemPoints,
  ShopSession,
  ShopSignIn,
  ShopVerifySignIn,
  UpdateShopCustomer,
} from '@talajs/contracts'
import type { TalaDb } from '@talajs/db'
import { cors } from 'hono/cors'
import { z } from 'zod'
import { channelByKey, invalidShopKey } from '../domain/channels.js'
import { checkoutContext } from '../domain/checkout.js'
import {
  orderByToken,
  payOnlineOrder,
  placeOnlineOrder,
  shopApplyCode,
  shopMenu,
  shopRedeemPoints,
  shopRemoveDiscount,
  viewOnlineOrder,
} from '../domain/online.js'
import {
  getMe,
  myOrders,
  requestSignIn,
  sessionByToken,
  signOut,
  updateMe,
  verifySignIn,
} from '../domain/shop-customers.js'
import type { SignInEmailData } from '../email/online.js'
import type { RenderedEmail } from '../email/receipt.js'
import type { Mailer } from '../email/types.js'
import { HttpError, textError } from '../errors.js'
import type { EventQueue } from '../events/publish.js'
import { publishEvents } from '../events/publish.js'
import type { ImageOptions } from '../images.js'
import { toJson } from '../lib/json.js'
import { cachedMenu, menuChanged, menuEntry, notModified } from '../lib/menu-cache.js'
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
import { type Configurable, resolveConfig, type TalaContext } from '../types.js'

const tags = ['Shop']
const KEY_HEADER = 'x-tala-key'
/** `newPublishableKey()`: `pk_` and 32 base64url characters. */
const KEY_SHAPE = /^pk_[A-Za-z0-9_-]{32}$/
const CUSTOMER_HEADER = 'x-tala-customer'
const TokenParams = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{32}$/) })
const StoreParams = z.object({ store: z.string().min(1).max(100) })
const KeyQuery = z.object({ key: z.string().max(100).optional() })
const security = [{ shopKey: [] }]
const customerSecurity = [{ shopKey: [], shopCustomer: [] }]
const DiscountParams = TokenParams.extend({ discountId: z.uuid() })

/** Shop customers signing in with an emailed code (docs/design/online-ordering-2.md §6). */
export interface ShopAccountOptions<E> {
  /** Sends the sign-in codes. `null` turns customer accounts off. */
  mailer: Configurable<Mailer | null, E>
  /** Language packs (`@talajs/contracts/i18n`): the code goes in the language it was asked in. */
  locales?: readonly ShopLocalePack[]
  /** Replace the built-in email. `data.locale` is the customer's language. */
  render?(data: SignInEmailData): RenderedEmail
}

export interface ShopRouteOptions<E> {
  db: (env: E) => TalaDb
  queue: Configurable<EventQueue, E> | undefined
  services: PaymentServices<E>
  images: ImageOptions<E> | undefined
  checkout: CheckoutOptions<E> | undefined
  accounts: ShopAccountOptions<E> | undefined
  /** Serve `/v1/shop/openapi.json`, with this version. */
  openapi: { version: string } | false
}

/** Keep only the shop paths and the schemas they reach, for partners. */
function shopDocument(full: Record<string, unknown>) {
  const paths = Object.fromEntries(
    Object.entries((full.paths ?? {}) as Record<string, unknown>).filter(
      ([path]) => path.startsWith('/v1/shop/') && path !== '/v1/shop/openapi.json',
    ),
  )
  const components = (full.components ?? {}) as {
    schemas?: Record<string, unknown>
    securitySchemes?: Record<string, unknown>
  }
  const schemas = components.schemas ?? {}
  const keep = new Set<string>()
  const walk = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(walk)
    if (!value || typeof value !== 'object') return
    for (const [k, v] of Object.entries(value)) {
      if (k === '$ref' && typeof v === 'string' && v.startsWith('#/components/schemas/')) {
        const name = v.slice('#/components/schemas/'.length)
        if (!keep.has(name)) {
          keep.add(name)
          walk(schemas[name])
        }
      } else walk(v)
    }
  }
  walk(paths)
  const { shopKey, shopCustomer } = components.securitySchemes ?? {}
  return {
    openapi: '3.1.0',
    info: {
      title: 'Tala shop API',
      version: (full.info as { version?: string } | undefined)?.version ?? '0.0.0',
      description:
        "A channel's menu and online orders, for websites and partners. See docs/shop-api.md.",
      license: { name: 'Apache-2.0' },
    },
    paths,
    components: {
      schemas: Object.fromEntries([...keep].sort().map((name) => [name, schemas[name]])),
      securitySchemes: { shopKey, shopCustomer },
    },
  }
}

async function limited<E>(
  c: TalaContext<E>,
  bucket: string,
  max: number,
  options: { window?: number; key?: string } = {},
) {
  const key = options.key ?? clientIp(c.req.raw.headers)
  const limit = await consumeRateLimit(c.get('db'), `${bucket}:${key}`, {
    window: options.window ?? 60,
    max,
  })
  if (!limit.allowed) {
    c.header('retry-after', String(limit.retryAfter))
    throw textError(429, 'too_many_requests', 'error.tooManyRequests')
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
      allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['content-type', KEY_HEADER, CUSTOMER_HEADER],
      maxAge: 86400,
    }),
    dbMiddleware(options.db),
    publishEvents(options.queue),
    async (c, next) => {
      await next()
      // An order placed or changed here moves stock: the menu is built again.
      const tenant = c.get('tenant') as { tenantId?: string } | undefined
      if (c.req.method !== 'GET' && c.res.status < 400 && tenant?.tenantId) {
        menuChanged(tenant.tenantId)
      }
    },
  )

  if (options.openapi) {
    const { version } = options.openapi
    app.get('/v1/shop/openapi.json', (c) =>
      c.json(
        shopDocument(
          app.getOpenAPI31Document({
            openapi: '3.1.0',
            info: { title: 'Tala API', version },
          }) as unknown as Record<string, unknown>,
        ),
      ),
    )
  }

  const context = (c: TalaContext<E>, tenantId: string) => {
    const ctx = {
      ...checkoutContext(c.get('db'), tenantId, paymentServices(options.services, c.env), 'shop'),
      ...imageServices(options.images, c.env, c.req.url),
      checkoutBase: checkoutBase(options.checkout, c.env, c.req.url),
    }
    c.set('tenant', ctx) // so events are queued
    return ctx
  }

  const keyOf = (c: TalaContext<E>) => {
    const key = c.req.header(KEY_HEADER) ?? c.req.query('key')
    if (!key) {
      throw new HttpError(401, 'unauthenticated', `Send the shop key in the ${KEY_HEADER} header.`)
    }
    // Not a key at all: no need to ask the database.
    if (!KEY_SHAPE.test(key)) throw invalidShopKey()
    return key
  }

  const withKey = async (c: TalaContext<E>) => {
    const channel = await channelByKey(c.get('db'), keyOf(c))
    return { channel, ctx: context(c, channel.tenantId) }
  }

  const byToken = async (c: TalaContext<E>, token: string) => {
    const order = await orderByToken(c.get('db'), token)
    return { id: order.id, ctx: context(c, order.tenantId) }
  }

  const mailerOf = (c: TalaContext<E>) => {
    const mailer = options.accounts ? resolveConfig(options.accounts.mailer, c.env) : null
    if (!mailer) {
      throw new HttpError(
        501,
        'not_configured',
        "Customer accounts aren't set up on this server. Pass `shopAccounts` to createTalaApp.",
      )
    }
    return mailer
  }

  /** The signed-in customer, in the tenant the request is for. */
  const customerOf = async (c: TalaContext<E>, tenantId: string) => {
    const token = c.req.header(CUSTOMER_HEADER)
    if (!token) {
      throw textError(401, 'unauthenticated', 'error.signInFirst')
    }
    const session = await sessionByToken(c.get('db'), token)
    if (session.tenantId !== tenantId) {
      throw textError(401, 'unauthenticated', 'error.signedOut')
    }
    return session
  }

  const accountsOn = (c: TalaContext<E>) =>
    options.accounts !== undefined && resolveConfig(options.accounts.mailer, c.env) !== null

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
      responses: {
        200: json(ShopMenu, 'The menu'),
        304: { description: 'Unchanged since the `ETag` sent in `If-None-Match`' },
        ...errorResponses,
      },
    }),
    async (c) => {
      // The same for every visitor: served from memory for a few seconds, without rate limiting
      // or the database, and as a 304 to a client that already has it.
      const accounts = accountsOn(c)
      const url = new URL(c.req.url)
      const cacheKey = `${url.origin}${url.pathname}\n${keyOf(c)}\n${accounts}`
      let entry = cachedMenu(cacheKey)
      if (!entry) {
        await limited(c, 'shop', 120)
        const { channel, ctx } = await withKey(c)
        const menu = await shopMenu(ctx, channel, c.req.valid('param').store, { accounts })
        // Only a menu taking orders is kept: a closed shop opens on the next request once it's
        // fixed (a payment module set up or funded, which may not go through this API).
        entry = await menuEntry(
          cacheKey,
          channel.tenantId,
          JSON.stringify(ShopMenu.parse(toJson(menu))),
          {
            keep: menu.accepting,
          },
        )
      }
      c.header('etag', entry.etag)
      c.header('cache-control', 'no-cache')
      if (notModified(c.req.header('if-none-match'), entry.etag)) return c.body(null, 304)
      return c.body(entry.body, 200, { 'content-type': 'application/json' })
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
        "Starts a checkout for what's left to pay with the chosen payment module, plus the tip, canceling one under way, and answers where to pay.",
      security: [],
      request: { params: TokenParams, ...jsonBody(PayOnlineOrder) },
      responses: { 200: json(ShopCheckout, 'Where to pay'), ...errorResponses },
    }),
    async (c) => {
      await limited(c, 'shop-order', 20)
      const { id, ctx } = await byToken(c, c.req.valid('param').token)
      return send(c, ShopCheckout, await payOnlineOrder(ctx, id, c.req.valid('json')))
    },
  )

  // ── codes and points ──────────────────────────────────────────────────────

  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/shop/orders/{token}/code',
      tags,
      summary: 'Add a promo code',
      description:
        'While the order waits for payment. A checkout under way is canceled, since the total changes.',
      security: [],
      request: { params: TokenParams, ...jsonBody(ShopApplyCode) },
      responses: { 200: json(ShopOrder, 'The order'), ...errorResponses },
    }),
    async (c) => {
      await limited(c, 'shop-order', 20)
      const { id, ctx } = await byToken(c, c.req.valid('param').token)
      return send(c, ShopOrder, await shopApplyCode(ctx, id, c.req.valid('json').code))
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/shop/orders/{token}/points',
      tags,
      summary: 'Spend loyalty points',
      description: `Signed in (\`${CUSTOMER_HEADER}\`) as the order's customer, while it waits for payment.`,
      security: [{ shopCustomer: [] }],
      request: { params: TokenParams, ...jsonBody(ShopRedeemPoints) },
      responses: { 200: json(ShopOrder, 'The order'), ...errorResponses },
    }),
    async (c) => {
      await limited(c, 'shop-order', 20)
      const { id, ctx } = await byToken(c, c.req.valid('param').token)
      const session = await customerOf(c, ctx.tenantId)
      const { amountMinor } = c.req.valid('json')
      return send(c, ShopOrder, await shopRedeemPoints(ctx, id, session.customerId, amountMinor))
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/v1/shop/orders/{token}/discounts/{discountId}',
      tags,
      summary: 'Remove a code or points',
      description: 'Points go back to the customer. Promotions that apply by themselves stay.',
      security: [],
      request: { params: DiscountParams },
      responses: { 200: json(ShopOrder, 'The order'), ...errorResponses },
    }),
    async (c) => {
      await limited(c, 'shop-order', 20)
      const { token, discountId } = c.req.valid('param')
      const { id, ctx } = await byToken(c, token)
      return send(c, ShopOrder, await shopRemoveDiscount(ctx, id, discountId))
    },
  )

  // ── customer accounts ─────────────────────────────────────────────────────

  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/shop/sign-in',
      tags,
      summary: 'Email a sign-in code',
      description:
        "Answers 202 whether or not the email has an account. A new code replaces the last one. At most 5 per 10 minutes, per email and per IP. 501 when the server doesn't send them.",
      security,
      request: { query: KeyQuery, ...jsonBody(ShopSignIn) },
      responses: { 202: { description: 'Sent' }, ...errorResponses },
    }),
    async (c) => {
      const { email, locale } = c.req.valid('json')
      await limited(c, 'shop-sign-in', 5, { window: 600 })
      await limited(c, 'shop-sign-in-email', 5, { window: 600, key: email.toLowerCase() })
      const { channel, ctx } = await withKey(c)
      const mailer = mailerOf(c)
      await requestSignIn(ctx, channel, email, locale ?? null, {
        mailer,
        render: options.accounts?.render?.bind(options.accounts),
        locales: options.accounts?.locales,
      })
      return c.body(null, 202)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/shop/sign-in/verify',
      tags,
      summary: 'Sign in with the code',
      description: `Answers a token to send as \`${CUSTOMER_HEADER}\`. Adds the customer if the email is new. A code works once, for 10 minutes, and 5 wrong tries end it.`,
      security,
      request: { query: KeyQuery, ...jsonBody(ShopVerifySignIn) },
      responses: { 200: json(ShopSession, 'Signed in'), ...errorResponses },
    }),
    async (c) => {
      await limited(c, 'shop-order', 20)
      const { channel, ctx } = await withKey(c)
      mailerOf(c)
      const { email, code } = c.req.valid('json')
      return send(c, ShopSession, await verifySignIn(ctx, channel.id, email, code))
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/v1/shop/me',
      tags,
      summary: 'The signed-in customer',
      description: 'Their details, and their points balance when the business has points on.',
      security: customerSecurity,
      request: { query: KeyQuery },
      responses: { 200: json(ShopCustomer, 'The customer'), ...errorResponses },
    }),
    async (c) => {
      await limited(c, 'shop', 120)
      const { channel, ctx } = await withKey(c)
      const session = await customerOf(c, channel.tenantId)
      return send(c, ShopCustomer, await getMe(ctx, session.customerId))
    },
  )

  app.openapi(
    createRoute({
      method: 'patch',
      path: '/v1/shop/me',
      tags,
      summary: 'Update saved details',
      security: customerSecurity,
      request: { query: KeyQuery, ...jsonBody(UpdateShopCustomer) },
      responses: { 200: json(ShopCustomer, 'The customer'), ...errorResponses },
    }),
    async (c) => {
      await limited(c, 'shop-order', 20)
      const { channel, ctx } = await withKey(c)
      const session = await customerOf(c, channel.tenantId)
      return send(c, ShopCustomer, await updateMe(ctx, session.customerId, c.req.valid('json')))
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/v1/shop/me/orders',
      tags,
      summary: "The signed-in customer's online orders",
      description:
        'Newest first, with the variant and choice ids to order the same again. Lines no longer offered are refused when ordering, as always.',
      security: customerSecurity,
      request: { query: KeyQuery.extend(ListQuery.pick({ cursor: true, limit: true }).shape) },
      responses: { 200: json(ShopPastOrders, 'Their orders'), ...errorResponses },
    }),
    async (c) => {
      await limited(c, 'shop', 120)
      const { channel, ctx } = await withKey(c)
      const session = await customerOf(c, channel.tenantId)
      const { cursor, limit } = c.req.valid('query')
      return send(c, ShopPastOrders, await myOrders(ctx, session.customerId, { cursor, limit }))
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/shop/me/sign-out',
      tags,
      summary: 'Sign out',
      description: 'The token stops working.',
      security: customerSecurity,
      request: { query: KeyQuery },
      responses: { 204: { description: 'Signed out' }, ...errorResponses },
    }),
    async (c) => {
      const { channel, ctx } = await withKey(c)
      const session = await customerOf(c, channel.tenantId)
      await signOut(ctx, session.id)
      return c.body(null, 204)
    },
  )
}
