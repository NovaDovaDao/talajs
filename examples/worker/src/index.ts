import { type AdminRuntimeConfig, serveAdmin, serveCheckout, serveShop } from '@talajs/admin'
import {
  createTalaApp,
  createTalaConsumer,
  type Mailer,
  redeliverEvents,
  sweepCheckouts,
  sweepFiscal,
  sweepOnlineOrders,
  sweepPriceChanges,
} from '@talajs/api'
import { cloudflareAccess } from '@talajs/api/auth/cloudflare-access'
import { oidc } from '@talajs/api/auth/oidc'
import { serviceToken } from '@talajs/api/auth/service-token'
import { resend } from '@talajs/api/email/resend'
import { cleanupOAuthClients, createTalaAuth } from '@talajs/auth'
import type { EventMessage } from '@talajs/contracts'
import { createDb } from '@talajs/db'
import { dteSv } from '@talajs/dte-sv'
import { createTalaMcp, talaWellKnown } from '@talajs/mcp'
import { usdcOnBase } from '@talajs/usdc'
import { wompi } from '@talajs/wompi'
import { Hono } from 'hono'
import { r2Images } from './images.js'

// Reference deployment: Tala mounted at /tala next to the consumer's own routes.
// `Env` is generated from wrangler.jsonc by `wrangler types` (worker-configuration.d.ts).
//
// Two kinds of people sign in:
// - Merchants (owners, managers, staff) on the public hostname, with built-in sign-in
//   (@talajs/auth): an emailed link, nothing to install or configure for them.
// - Platform operators on OPERATOR_HOST, a second hostname routed to this same Worker and
//   protected by a Cloudflare Access application. Access must not cover the public hostname's
//   /admin or /tala, or merchants could never reach the sign-in screen.

type AppEnv = Env & { RESEND_API_KEY?: string }

const db = (env: AppEnv) => createDb({ url: env.HYPERDRIVE.connectionString, driver: 'pg' })

/** Payment modules; each business sets the ones it wants up under Payments. */
const payments = (env: AppEnv) => [
  // USDC on Base, gas-free for customers.
  usdcOnBase({
    network: (env.USDC_NETWORK as string) === 'base' ? 'base' : 'base-sepolia',
    ...(env.BASE_RPC_URL ? { rpcUrl: env.BASE_RPC_URL } : {}),
  }),
  // Wompi (El Salvador): card payments on a Wompi payment link, from a QR code at the register.
  wompi({
    webhookUrl: `${env.PUBLIC_ORIGIN}/tala/v1/webhooks/wompi`,
    mock: (env.WOMPI_MOCK as string) === 'true',
  }),
]

/**
 * Electronic invoices for El Salvador's Ministerio de Hacienda (DTE): each business connects its
 * own account under Settings → Tax documents. `DTE_MOCK=true` stamps documents locally.
 */
const fiscal = (env: AppEnv) => dteSv({ mock: (env.DTE_MOCK as string) === 'true' })

/** Resend when configured; otherwise sign-in links go to the log (local development). */
const mailer = (env: AppEnv, from: string): Mailer =>
  env.RESEND_API_KEY
    ? resend({ apiKey: env.RESEND_API_KEY, from })
    : {
        async send(message) {
          console.log(`email to ${message.to}: ${message.subject}\n${message.text}`)
          return { id: 'logged' }
        },
      }

const auth = createTalaAuth<AppEnv>({
  db,
  // `wrangler secret put BETTER_AUTH_SECRET` (at least 32 random characters).
  secret: (env) => env.BETTER_AUTH_SECRET,
  baseURL: (env) => `${env.PUBLIC_ORIGIN}/tala/auth`,
  mailer: (env) => mailer(env, env.AUTH_FROM),
  appName: 'Tala',
  // Magic links work on Workers Free. Password sign-in needs Workers Paid for its hashing CPU.
  methods: { magicLink: true, password: false },
  // Only invited people can create an account.
  allowSelfServeTenants: false,
  // MCP clients (Claude custom connectors and others) sign in through Tala with OAuth 2.1.
  oauth: (env) => ({ resource: `${env.PUBLIC_ORIGIN}/tala/mcp`, adminPath: '/admin' }),
})

// Item pictures: originals in R2, resized on request (src/images.ts).
const images = { storage: (env: AppEnv) => r2Images(env.IMAGES_BUCKET, env.IMAGES) }

const tala = createTalaApp<AppEnv>({
  db,
  auth: [
    // Merchants: the session cookie set by /tala/auth.
    auth.adapter,
    // Automation / provisioning: `wrangler secret put TALA_SERVICE_TOKEN`.
    serviceToken({ token: (env) => env.TALA_SERVICE_TOKEN }),
    // Operators on OPERATOR_HOST, behind Cloudflare Access…
    cloudflareAccess({
      teamDomain: (env) => env.ACCESS_TEAM_DOMAIN,
      audience: (env) => env.ACCESS_AUD,
    }),
    // …or any OIDC provider for other clients.
    oidc({ issuer: (env) => env.OIDC_ISSUER, audience: (env) => env.OIDC_AUDIENCE }),
  ],
  invitations: {
    acceptUrl: (token, env) => `${env.PUBLIC_ORIGIN}/admin/invite/${token}`,
    mailer: (env) => mailer(env, env.AUTH_FROM),
  },
  allowSelfServeTenants: false,
  payments,
  fiscal,
  // Encrypts each business's payment and tax secrets (wallet keys, API secrets, certificates).
  encryptionKey: (env) => env.TALA_ENCRYPTION_KEY,
  // Domain events go to a queue; the `queue` handler below processes them.
  events: { queue: (env) => env.TALA_EVENTS },
  images,
  // Where customers download their tax documents. It's on printed receipts: keep this address for
  // good, and outside Cloudflare Access. Without it, a link read on OPERATOR_HOST would point there.
  documents: { url: (env) => `${env.PUBLIC_ORIGIN}/tala/v1/public/documents` },
  // Shop customers sign in with a code by email (logged to the console without Resend).
  shopAccounts: { mailer: (env) => mailer(env, env.RECEIPTS_FROM) },
})

const app = new Hono<{ Bindings: AppEnv }>()

app.get('/health', async (c) => {
  const db = createDb({ url: c.env.HYPERDRIVE.connectionString, driver: 'pg' })
  try {
    const [row] = await db.client.$queryRaw<{ ok: number }[]>`SELECT 1 AS ok`
    return c.json({ ok: row?.ok === 1 })
  } finally {
    c.executionCtx.waitUntil(db.dispose())
  }
})

app.on(['GET', 'POST'], '/tala/auth/*', (c) => auth.handler(c.req.raw, c.env, c.executionCtx))

// MCP: add `https://<PUBLIC_ORIGIN>/tala/mcp` as a custom connector in Claude.
const mcp = createTalaMcp<AppEnv>({
  db,
  auth,
  events: { queue: (env) => env.TALA_EVENTS },
  images,
})
app.all('/tala/mcp', (c) => mcp(c.req.raw, c.env, c.executionCtx))
// OAuth discovery documents live at the origin root; this answers only Tala's.
const wellKnown = talaWellKnown<AppEnv>({ auth })
app.get('/.well-known/*', (c) => wellKnown(c.req.raw, c.env))

app.route('/tala', tala)

// The customer's checkout page, where payment QR codes and links open (/pay/<token>, the API's
// default `checkout.url`). Public, with no admin around it. Keep it outside Cloudflare Access too.
const checkout = serveCheckout<AppEnv>({ assets: (env) => env.ADMIN, apiBase: '/tala' })
app.get('/pay/*', (c) => checkout(c.req.raw, c.env))

// The <tala-shop> storefront widget, for websites to load (/shop/shop.js). Public, CORS open.
const shop = serveShop<AppEnv>({ assets: (env) => env.ADMIN })
app.on(['GET', 'HEAD', 'OPTIONS'], '/shop/*', (c) => shop(c.req.raw, c.env))

// The admin web app: built-in sign-in for merchants, Cloudflare Access on the operator host.
const adminFor = (auth: (env: AppEnv) => AdminRuntimeConfig['auth']) =>
  serveAdmin<AppEnv>({
    basePath: '/admin',
    assets: (env) => env.ADMIN,
    config: (env) => ({ apiBase: '/tala', auth: auth(env) }),
  })
const merchantAdmin = adminFor((env) =>
  (env.ADMIN_AUTH_MODE as string) === 'token'
    ? { mode: 'token' } // local development with a service token
    : { mode: 'better-auth', methods: { magicLink: true, password: false } },
)
const operatorAdmin = adminFor(() => ({ mode: 'access' }))
const admin = (request: Request, env: AppEnv) =>
  (new URL(request.url).hostname === env.OPERATOR_HOST ? operatorAdmin : merchantAdmin)(
    request,
    env,
  )
app.all('/admin', (c) => admin(c.req.raw, c.env))
app.all('/admin/*', (c) => admin(c.req.raw, c.env))

export default {
  fetch: app.fetch,

  queue: createTalaConsumer<AppEnv>({
    db,
    // Sends each sale's tax document before its emailed receipt.
    fiscal,
    encryptionKey: (env) => env.TALA_ENCRYPTION_KEY,
    receipts: {
      mailer: (env) =>
        env.RESEND_API_KEY ? resend({ apiKey: env.RESEND_API_KEY, from: env.RECEIPTS_FROM }) : null,
    },
    // Online orders: pay to confirm, a reminder, paid, ready, canceled.
    orders: {
      mailer: (env) =>
        env.RESEND_API_KEY ? resend({ apiKey: env.RESEND_API_KEY, from: env.RECEIPTS_FROM }) : null,
    },
    hooks: {
      async onEvent(event) {
        // Your integrations go here (at least once; key side effects on event.id).
        console.log('tala event', event.type, event.id)
      },
    },
  }),

  // Re-queue events whose queue send failed or that ran out of retries, and remove OAuth
  // clients that registered but were never used.
  async scheduled(_controller, env, ctx) {
    const client = db(env)
    // run(): the sweeps' transactions share the client's connection.
    ctx.waitUntil(
      client
        .run(() =>
          Promise.all([
            redeliverEvents({ db: client, queue: env.TALA_EVENTS }),
            cleanupOAuthClients(client),
            // Asks the providers first, and closes their payment pages.
            sweepCheckouts(client, {
              payments: payments(env),
              encryptionKey: env.TALA_ENCRYPTION_KEY,
            }),
            // Cancels online orders nobody paid for in time, putting their stock back.
            sweepOnlineOrders(client, {
              payments: payments(env),
              encryptionKey: env.TALA_ENCRYPTION_KEY,
            }),
            // Scheduled price changes whose time has come.
            sweepPriceChanges(client),
            // Retries tax documents, and works through contingencies once Hacienda answers.
            sweepFiscal(client, { fiscal: fiscal(env), encryptionKey: env.TALA_ENCRYPTION_KEY }),
          ]),
        )
        .finally(() => client.dispose()),
    )
  },
} satisfies ExportedHandler<AppEnv, EventMessage>
