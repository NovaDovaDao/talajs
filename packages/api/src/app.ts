import { OpenAPIHono } from '@hono/zod-openapi'
import type { TalaDb } from '@talajs/db'
import { createMiddleware } from 'hono/factory'
import {
  type InvitationEmailData,
  type InvitationSettings,
  renderInvitation,
} from './domain/invitations.js'
import { type SelfServeTenants, selfServeLimit } from './domain/tenancy.js'
import type { Mailer } from './email/types.js'
import { errorResponse, HttpError, toHttpError } from './errors.js'
import { type EventQueue, publishEvents } from './events/publish.js'
import type { FiscalAdapter } from './fiscal.js'
import type { ImageOptions } from './images.js'
import { menuChanged } from './lib/menu-cache.js'
import {
  authenticate,
  type CheckoutOptions,
  type DocumentOptions,
  dbMiddleware,
  tenantMiddleware,
} from './middleware/index.js'
import type { PaymentAdapter } from './payments.js'
import { registerCatalogRoutes } from './routes/catalog.js'
import { registerCustomerRoutes } from './routes/customers.js'
import { registerDocumentRoutes } from './routes/documents.js'
import { registerFiscalRoutes } from './routes/fiscal.js'
import { registerFloorRoutes } from './routes/floor.js'
import { registerItemImageRoutes, registerPublicImageRoute } from './routes/images.js'
import { registerInventoryRoutes } from './routes/inventory.js'
import { registerKitchenRoutes } from './routes/kitchen.js'
import { registerLoyaltyRoutes } from './routes/loyalty.js'
import { registerOnlineRoutes } from './routes/online.js'
import { registerOrderRoutes } from './routes/orders.js'
import { registerCheckoutRoutes, registerPaymentRoutes } from './routes/payments.js'
import { registerPriceChangeRoutes } from './routes/price-changes.js'
import { registerPromotionRoutes } from './routes/promotions.js'
import { registerProposalRoutes } from './routes/proposals.js'
import { registerReportRoutes } from './routes/reports.js'
import { registerShopRoutes, type ShopAccountOptions } from './routes/shop.js'
import { registerStaffRoutes } from './routes/staff.js'
import { registerPairingRoute, registerSyncRoutes } from './routes/sync.js'
import {
  registerInvitationPreviewRoute,
  registerTenancyRoutes,
  type TeamSettings,
} from './routes/tenancy.js'
import { type AuthAdapter, type Configurable, resolveConfig, type TalaEnv } from './types.js'

export interface InvitationOptions<E> {
  /**
   * The link in the invitation email, where your admin shows the accept screen. With the
   * bundled admin at `/admin`: `` (token, env) => `${env.PUBLIC_ORIGIN}/admin/invite/${token}` ``.
   */
  acceptUrl: (token: string, env: E) => string
  /** Sends invitation emails. Without one, create and re-send return the link to share. */
  mailer?: Configurable<Mailer, E>
  /** Days until an invitation expires. Default 7. */
  expiresInDays?: number
  /** Brand the email. Defaults to a plain template. */
  render?: (data: InvitationEmailData) => { subject: string; html: string; text: string }
}

export interface TalaAppOptions<E> {
  /** Create a database client for a request, e.g. `(env) => createDb({ url: env.HYPERDRIVE.connectionString })`. */
  db: (env: E) => TalaDb
  /** Tried in order; the first adapter that recognises the request wins. */
  auth: AuthAdapter<E> | AuthAdapter<E>[]
  /** Card, crypto or other processors. Cash is built in. */
  payments?: Configurable<readonly PaymentAdapter[], E>
  /**
   * Official tax documents for sales (electronic invoices), e.g. `dteSv()` from
   * `@talajs/dte-sv`. Each business connects its own account under Settings. Needs
   * `encryptionKey`. Also pass it to `createTalaConsumer` and `sweepFiscal`.
   */
  fiscal?: Configurable<FiscalAdapter, E>
  /**
   * Encrypts payment module secrets (e.g. a wallet key) at rest: 32 random bytes, base64
   * (`openssl rand -base64 32`), e.g. `(env) => env.TALA_ENCRYPTION_KEY`. Required by modules
   * that store a secret. Keep it safe: without it those secrets can't be read.
   */
  encryptionKey?: Configurable<string, E>
  /**
   * Queue for domain events (order completed, refunds, …), e.g. `(env) => env.TALA_EVENTS`.
   * Consume it with `createTalaConsumer`. Without a queue, events still land in the outbox.
   */
  events?: { queue: Configurable<EventQueue, E> }
  /** Invite people by email. Accepting works with any auth adapter that provides a verified email. */
  invitations?: InvitationOptions<E>
  /**
   * Let anyone signed in with a verified email create a business and become its owner. Off by
   * default: tenants are provisioned by a service credential. With @talajs/auth, pass the same
   * value to `createTalaAuth`, which otherwise only lets invited people sign up.
   */
  allowSelfServeTenants?: boolean | SelfServeTenants
  /**
   * Item pictures: where originals are stored and how they're resized, e.g. R2 with Cloudflare
   * Images. Without it, items have no pictures and uploads answer 501.
   */
  images?: ImageOptions<E>
  /**
   * The customer's checkout page, for payments finished on their phone (QR codes, links):
   * `url` is where `serveCheckout` from @talajs/admin is mounted, as a path on the API's host
   * (default `/pay`) or a full URL (`https://pay.example.com`). Payments carry `checkoutUrl`,
   * this plus the token.
   */
  checkout?: CheckoutOptions<E>
  /**
   * The public page where a customer downloads the tax document of a sale (`documentPage` on an
   * order): `url` is its address for customers, e.g.
   * `` (env) => `${env.PUBLIC_ORIGIN}/tala/v1/public/documents` ``. The default is this API's own
   * `/v1/public/documents` on the host of the request, so set it when the API answers on more than
   * one host. It's printed on receipts: keep it for good, on HTTPS, and outside Cloudflare Access.
   */
  documents?: DocumentOptions<E>
  /**
   * Let shop customers sign in with a code sent by email, to see their orders and spend their
   * points online (docs/design/online-ordering-2.md). The receipts mailer can be reused.
   */
  shopAccounts?: ShopAccountOptions<E>
  /**
   * Serve the OpenAPI documents at `/openapi.json` and, for partners, the shop API's alone at
   * `/v1/shop/openapi.json` (default true).
   */
  openapi?: boolean
}

export const API_VERSION = '0.0.0'

/**
 * Tala's HTTP API as a Hono app. Mount it in your Worker:
 *
 *     app.route('/tala', createTalaApp({ db, auth }))
 */
export function createTalaApp<E = unknown>(options: TalaAppOptions<E>) {
  const adapters = Array.isArray(options.auth) ? options.auth : [options.auth]
  if (adapters.length === 0) throw new Error('createTalaApp: at least one auth adapter is required')

  const app = new OpenAPIHono<TalaEnv<E>>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return errorResponse(
          c,
          new HttpError(400, 'validation_error', 'Invalid request', result.error.issues),
        )
      }
    },
  })

  app.onError((error, c) => {
    const httpError = toHttpError(error)
    if (httpError.status >= 500) console.error('tala: unhandled error', error)
    return errorResponse(c, httpError)
  })
  app.notFound((c) => errorResponse(c, new HttpError(404, 'not_found', 'Route not found')))

  // Unauthenticated routes, registered first so the auth middleware below never runs for them.
  app.use('/v1/terminal/pair', dbMiddleware(options.db))
  registerPairingRoute(app)
  const paymentOptions = {
    ...(options.payments ? { payments: options.payments } : {}),
    ...(options.encryptionKey ? { encryptionKey: options.encryptionKey } : {}),
    ...(options.fiscal ? { fiscal: options.fiscal } : {}),
  }
  app.use('/v1/checkout/*', dbMiddleware(options.db), publishEvents(options.events?.queue))
  app.use('/v1/webhooks/*', dbMiddleware(options.db), publishEvents(options.events?.queue))
  registerCheckoutRoutes(app, paymentOptions)
  // The shop API: a channel's publishable key, CORS open to any website.
  registerShopRoutes(app, {
    db: options.db,
    queue: options.events?.queue,
    services: paymentOptions,
    images: options.images,
    checkout: options.checkout,
    accounts: options.shopAccounts,
    openapi: (options.openapi ?? true) && { version: API_VERSION },
  })
  // Pictures are public: storefronts and chat clients have no sign-in.
  app.use('/v1/public/images/*', dbMiddleware(options.db))
  registerPublicImageRoute(app, options.images)
  // A customer's tax document, by the link on the receipt.
  registerDocumentRoutes(app, { db: options.db, fiscal: options.fiscal })
  if (options.invitations) {
    app.on('GET', '/v1/invitations/:token{tala_i_[A-Za-z0-9_-]+}', dbMiddleware(options.db))
    registerInvitationPreviewRoute(app)
  }

  const invitations = options.invitations
  const team: TeamSettings<E> = {
    selfServeTenants: selfServeLimit(options.allowSelfServeTenants),
    invitations: invitations
      ? (c): InvitationSettings => ({
          acceptUrl: (token) => invitations.acceptUrl(token, c.env),
          mailer: invitations.mailer ? resolveConfig(invitations.mailer, c.env) : null,
          ttlDays: invitations.expiresInDays ?? 7,
          render: invitations.render ?? renderInvitation,
        })
      : null,
  }

  app.use(
    '/v1/*',
    dbMiddleware(options.db),
    publishEvents(options.events?.queue),
    authenticate(adapters),
  )
  app.use(
    '/v1/tenants/:tenantId',
    tenantMiddleware<E>(paymentOptions, options.images, options.checkout, options.documents),
  )
  app.use(
    '/v1/tenants/:tenantId/*',
    tenantMiddleware<E>(paymentOptions, options.images, options.checkout, options.documents),
  )
  // Any change to a business may change its shop menu, which is cached for a few seconds.
  const menuChanges = createMiddleware<TalaEnv<E>>(async (c, next) => {
    await next()
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.res.status < 400) {
      menuChanged(c.get('tenant').tenantId)
    }
  })
  app.use('/v1/tenants/:tenantId', menuChanges)
  app.use('/v1/tenants/:tenantId/*', menuChanges)

  registerTenancyRoutes(app, team)
  registerCatalogRoutes(app)
  registerItemImageRoutes(app)
  registerInventoryRoutes(app)
  registerCustomerRoutes(app)
  registerFloorRoutes(app)
  registerOrderRoutes(app)
  registerSyncRoutes(app)
  registerReportRoutes(app)
  registerProposalRoutes(app)
  registerPaymentRoutes(app)
  registerPromotionRoutes(app)
  registerLoyaltyRoutes(app)
  registerOnlineRoutes(app)
  registerPriceChangeRoutes(app)
  registerKitchenRoutes(app)
  registerStaffRoutes(app)
  registerFiscalRoutes(app)

  if (options.openapi ?? true) {
    app.openAPIRegistry.registerComponent('securitySchemes', 'bearer', {
      type: 'http',
      scheme: 'bearer',
      description: 'OIDC access token, service token or terminal token',
    })
    app.openAPIRegistry.registerComponent('securitySchemes', 'cloudflareAccess', {
      type: 'apiKey',
      in: 'header',
      name: 'Cf-Access-Jwt-Assertion',
    })
    app.openAPIRegistry.registerComponent('securitySchemes', 'shopKey', {
      type: 'apiKey',
      in: 'header',
      name: 'x-tala-key',
      description: "A channel's publishable key, for the shop API",
    })
    app.openAPIRegistry.registerComponent('securitySchemes', 'shopCustomer', {
      type: 'apiKey',
      in: 'header',
      name: 'x-tala-customer',
      description: "A shop customer's session token, from signing in",
    })
    app.doc31('/openapi.json', {
      openapi: '3.1.0',
      info: { title: 'Tala API', version: API_VERSION, license: { name: 'Apache-2.0' } },
      security: [{ bearer: [] }, { cloudflareAccess: [] }],
    })
  }

  return app
}
