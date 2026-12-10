import { createRoute } from '@hono/zod-openapi'
import {
  KitchenQuery,
  KitchenTicket,
  KitchenTickets,
  MarkPrepared,
  TenantParams,
} from '@talajs/contracts'
import { kitchenTickets, markPrepared } from '../domain/kitchen.js'
import {
  errorResponses,
  json,
  jsonBody,
  send,
  type TalaApp,
  tenantOf,
  tenantPath,
} from '../lib/openapi.js'
import { requireRole } from '../middleware/index.js'

export function registerKitchenRoutes<E>(app: TalaApp<E>) {
  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/kitchen'),
      tags: ['Kitchen'],
      summary: 'Tickets for the kitchen or bar screen',
      description:
        "A store's recent orders with lines still to make, the longest waiting first, and orders finished in the last 30 minutes.",
      request: { params: TenantParams, query: KitchenQuery },
      responses: { 200: json(KitchenTickets, 'The tickets'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'STAFF')
      return send(c, KitchenTickets, await kitchenTickets(tenantOf(c), c.req.valid('query')))
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/kitchen/prepared'),
      tags: ['Kitchen'],
      summary: 'Mark lines made',
      description:
        'Marks some or all lines of an order made, or back to be made with `prepared: false`. The order itself is unchanged.',
      request: { params: TenantParams, ...jsonBody(MarkPrepared) },
      responses: { 200: json(KitchenTicket, 'The ticket'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'STAFF')
      return send(c, KitchenTicket, await markPrepared(tenantOf(c), c.req.valid('json')))
    },
  )
}
