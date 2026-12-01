import { createRoute } from '@hono/zod-openapi'
import {
  CheckoutView,
  Order,
  PaymentModule,
  PaymentModuleAction,
  SetupPaymentModule,
  SubmitCheckout,
  TenantParams,
} from '@talajs/contracts'
import { z } from 'zod'
import { checkoutContext, findCheckout, submitCheckout, viewCheckout } from '../domain/checkout.js'
import { cancelPayment } from '../domain/orders.js'
import {
  disableModule,
  listModules,
  runModuleAction,
  setupModule,
} from '../domain/payment-modules.js'
import { HttpError } from '../errors.js'
import {
  errorResponses,
  json,
  jsonBody,
  send,
  type TalaApp,
  tenantOf,
  tenantPath,
} from '../lib/openapi.js'
import { clientIp, consumeRateLimit } from '../lib/rate-limit.js'
import { type PaymentServices, paymentServices, requireRole } from '../middleware/index.js'
import type { TalaContext } from '../types.js'

const TokenParams = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{32}$/) })
const ProviderParams = z.object({ tenantId: z.uuid(), provider: z.string().min(1).max(64) })

async function limited<E>(c: TalaContext<E>) {
  const limit = await consumeRateLimit(c.get('db'), `checkout:${clientIp(c.req.raw.headers)}`, {
    window: 60,
    max: 60,
  })
  if (!limit.allowed) {
    c.header('retry-after', String(limit.retryAfter))
    throw new HttpError(429, 'too_many_requests', 'Too many requests')
  }
}

/** The customer's checkout page, by token. Unauthenticated: registered before the auth middleware. */
export function registerCheckoutRoutes<E>(app: TalaApp<E>, services: PaymentServices<E>) {
  const context = async (c: TalaContext<E>, token: string) => {
    const db = c.get('db')
    const found = await findCheckout(db, token)
    const ctx = checkoutContext(db, found.tenantId, paymentServices(services, c.env))
    c.set('tenant', ctx) // so events from settling are queued
    return { ctx, found }
  }

  app.openapi(
    createRoute({
      method: 'get',
      path: '/v1/checkout/{token}',
      tags: ['Payments'],
      summary: 'A payment for the customer to complete',
      description:
        "The customer's checkout page (opened from the register's QR code or a link): amount, business, status, and what the provider needs to pay.",
      security: [],
      request: { params: TokenParams },
      responses: { 200: json(CheckoutView, 'The checkout'), ...errorResponses },
    }),
    async (c) => {
      await limited(c)
      const { ctx, found } = await context(c, c.req.valid('param').token)
      return send(c, CheckoutView, await viewCheckout(ctx, found))
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/checkout/{token}',
      tags: ['Payments'],
      summary: 'Complete a payment',
      description:
        "The customer's submission, e.g. a signed authorization. The payment settles once; a second submission is refused.",
      security: [],
      request: { params: TokenParams, ...jsonBody(SubmitCheckout) },
      responses: { 200: json(CheckoutView, 'The checkout'), ...errorResponses },
    }),
    async (c) => {
      await limited(c)
      const { ctx, found } = await context(c, c.req.valid('param').token)
      return send(c, CheckoutView, await submitCheckout(ctx, found, c.req.valid('json').data))
    },
  )
}

export function registerPaymentRoutes<E>(app: TalaApp<E>) {
  const tags = ['Payments']
  const Modules = z.object({ data: z.array(PaymentModule) })

  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/payment-modules'),
      tags,
      summary: 'Payment modules and whether each can take payments',
      description:
        'Every configured payment provider with its status in this business (not set up, ready, needs funds, disabled), what to do about it, and public details such as addresses and balances.',
      request: { params: TenantParams },
      responses: { 200: json(Modules, 'The modules'), ...errorResponses },
    }),
    async (c) => send(c, Modules, { data: await listModules(tenantOf(c)) }),
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: tenantPath('/payment-modules/{provider}'),
      tags,
      summary: 'Set up or update a payment module',
      description:
        "Owners. Settings are the provider's; any secret it creates is stored encrypted.",
      request: { params: ProviderParams, ...jsonBody(SetupPaymentModule) },
      responses: { 200: json(PaymentModule, 'The module'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'OWNER')
      const { provider } = c.req.valid('param')
      return send(
        c,
        PaymentModule,
        await setupModule(tenantOf(c), provider, c.req.valid('json').settings),
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: tenantPath('/payment-modules/{provider}'),
      tags,
      summary: 'Turn a payment module off',
      description:
        'Owners. No new payments; settings and secrets stay for refunds and withdrawals.',
      request: { params: ProviderParams },
      responses: { 200: json(PaymentModule, 'The module'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'OWNER')
      return send(c, PaymentModule, await disableModule(tenantOf(c), c.req.valid('param').provider))
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/payment-modules/{provider}/actions/{action}'),
      tags,
      summary: "Run a payment module's action, e.g. withdraw",
      request: {
        params: ProviderParams.extend({ action: z.string().min(1).max(64) }),
        ...jsonBody(PaymentModuleAction),
      },
      responses: {
        200: json(z.object({ result: z.unknown(), module: PaymentModule }), 'The outcome'),
        ...errorResponses,
      },
    }),
    async (c) => {
      requireRole(c, 'OWNER')
      const { provider, action } = c.req.valid('param')
      const out = await runModuleAction(tenantOf(c), provider, action, c.req.valid('json').input)
      return send(c, z.object({ result: z.unknown(), module: PaymentModule }), out)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/orders/{id}/payments/{paymentId}/cancel'),
      tags,
      summary: 'Cancel a payment waiting for the customer',
      request: { params: z.object({ tenantId: z.uuid(), id: z.uuid(), paymentId: z.uuid() }) },
      responses: { 200: json(Order, 'The order'), ...errorResponses },
    }),
    async (c) => {
      const { id, paymentId } = c.req.valid('param')
      return send(c, Order, await cancelPayment(tenantOf(c), id, paymentId))
    },
  )
}
